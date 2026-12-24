package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol;
import com.markews.data_ingestion.upstox.DeviceMarketService.Frame;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
class DeviceMarketStream {
    private static final Logger LOG = LoggerFactory.getLogger(DeviceMarketStream.class);
    private final Set<Client> clients = ConcurrentHashMap.newKeySet();
    private final DeviceMarketService service;
    private final PortfolioAccess access;
    private final int capacity;
    private final MeterRegistry metrics;
    private final java.util.concurrent.ExecutorService writers = Executors.newVirtualThreadPerTaskExecutor();

    DeviceMarketStream(DeviceMarketService service, PortfolioAccess access, DeviceMarketProperties properties,
                       MeterRegistry metrics) {
        this.service = service;
        this.access = access;
        this.capacity = properties.maxConnections();
        this.metrics = metrics;
        metrics.gaugeCollectionSize("device.market.connections.active", List.of(), clients);
    }

    SseEmitter subscribe(List<Symbol> symbols, String token) {
        return subscribe(symbols, token, new SseEmitter(3_600_000L));
    }

    synchronized SseEmitter subscribe(List<Symbol> symbols, String token, SseEmitter emitter) {
        if (clients.size() >= capacity) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS);
        var frame = service.snapshot();
        var client = new Client(symbols, token, emitter);
        clients.add(client);
        LOG.info("Device stream connected symbols={} active={}", symbols, clients.size());
        client.offer(frame);
        return client.emitter;
    }

    @Scheduled(fixedDelay = 1000)
    void publish() {
        if (clients.isEmpty()) return;
        try {
            var frame = service.snapshot();
            clients.forEach(client -> client.offer(frame));
        } catch (RuntimeException failure) {
            metrics.counter("device.market.stream.errors").increment();
            LOG.warn("Device snapshot failure reason={}", failure.getClass().getSimpleName());
        }
    }

    static String event(Frame previous, Frame next) {
        if (previous == null) return "SNAPSHOT";
        if (!previous.providerStatus().equals(next.providerStatus())) return "PROVIDER_STATUS";
        boolean status = false, data = false;
        for (int i = 0; i < next.instruments().size(); i++) {
            var a = previous.instruments().get(i);
            var b = next.instruments().get(i);
            if (!Objects.equals(a.contract(), b.contract())) return "CONTRACT_CHANGED";
            status |= a.marketStatus() != b.marketStatus();
            data |= a.dataStatus() != b.dataStatus();
        }
        if (status) return "MARKET_STATUS";
        if (data) return "DATA_STATUS";
        if (!previous.instruments().equals(next.instruments())) return "MARKET_UPDATE";
        return next.serverTime().isBefore(previous.serverTime().plusSeconds(10)) ? null : "HEARTBEAT";
    }

    private final class Client {
        private final List<Symbol> symbols;
        private final String token;
        private final SseEmitter emitter;
        private final AtomicBoolean busy = new AtomicBoolean();
        private Frame sent;

        Client(List<Symbol> symbols, String token, SseEmitter emitter) {
            this.emitter = emitter;
            this.symbols = symbols;
            this.token = token;
            emitter.onCompletion(this::release);
            emitter.onTimeout(this::release);
            emitter.onError(error -> release());
        }

        void release() {
            if (clients.remove(this)) LOG.info("Device stream disconnected active={}", clients.size());
        }

        // No per-client queue. A slow consumer skips frames, then gets the latest complete quote batch.
        void offer(Frame frame) {
            if (!busy.compareAndSet(false, true)) return;
            writers.execute(() -> {
                try {
                    if (!clients.contains(this) || sent != null && frame.sequence() <= sent.sequence()) return;
                    var selected = frame.only(symbols);
                    var type = event(sent, selected);
                    if (type == null) return;
                    access.authenticateOwner(token);
                    emitter.send(SseEmitter.event().name(type).id(frame.epoch() + ":" + frame.sequence()).data(selected));
                    sent = selected;
                    metrics.counter("device.market.messages.sent").increment();
                } catch (Exception failure) {
                    release();
                    metrics.counter("device.market.stream.errors").increment();
                    emitter.complete();
                } finally {
                    busy.set(false);
                }
            });
        }
    }

    @PreDestroy
    void shutdown() {
        clients.forEach(client -> {
            client.release();
            client.emitter.complete();
        });
        writers.shutdownNow();
    }
}
