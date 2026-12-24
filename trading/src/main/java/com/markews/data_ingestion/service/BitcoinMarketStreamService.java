package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.SpotMarketSnapshot;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Supplier;

import jakarta.annotation.PreDestroy;
import io.micrometer.core.instrument.MeterRegistry;

import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
public class BitcoinMarketStreamService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private final Set<SseEmitter> clients = ConcurrentHashMap.newKeySet();
    private final Set<SseEmitter> ethereumClients = ConcurrentHashMap.newKeySet();
    private final Set<SseEmitter> allSpotClients = ConcurrentHashMap.newKeySet();
    private final Set<SseEmitter> upstoxClients = ConcurrentHashMap.newKeySet();
    private final Map<String, Set<SseEmitter>> spotClients = new ConcurrentHashMap<>();
    private final BitcoinMarketCache cache;
    private final long timeout;
    private final ExecutorService sender;
    private final MeterRegistry metrics;

    public BitcoinMarketStreamService(BitcoinMarketCache cache, CoinDcxProperties p, MeterRegistry metrics) {
        this.cache = cache;
        this.timeout = p.cache().sseTimeoutMs();
        this.metrics = metrics;
        cache.configure(p.cache().trades(), p.cache().candles());
        sender = new ThreadPoolExecutor(4, 4, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(p.cache().sseQueueCapacity()), r -> {
            Thread t = new Thread(r, "market-sse");
            t.setDaemon(true);
            return t;
        }, new ThreadPoolExecutor.AbortPolicy());
    }

    public SseEmitter subscribe() {
        SseEmitter e = register(clients);
        submit(() -> {
            send(clients, e, "connection-status", cache.status());
            if (cache.quote() != null) send(clients, e, "quote", cache.quote());
            String pair = cache.status().pair();
            cache.trades(pair, 100).forEach(t -> send(clients, e, "trade", t));
            cache.candles(pair, null, 500).forEach(c -> send(clients, e, "candle", c));
        });
        return e;
    }

    public void publish(String event, Object data) {
        for (SseEmitter e : clients) submit(() -> send(clients, e, event, data));
    }

    public SseEmitter subscribeEthereum(Supplier<SpotMarketSnapshot> snapshot) {
        SseEmitter emitter = register(ethereumClients);
        submit(() -> send(ethereumClients, emitter, "quote", snapshot.get()));
        return emitter;
    }

    public void publishEthereum(SpotMarketSnapshot snapshot) {
        for (SseEmitter e : ethereumClients) submit(() -> send(ethereumClients, e, "quote", snapshot));
    }

    public SseEmitter subscribeSpotMarket(String pair, Supplier<List<SpotMarketSnapshot>> snapshots) {
        var subscribers = pair == null ? allSpotClients
                : spotClients.computeIfAbsent(pair, key -> ConcurrentHashMap.newKeySet());
        var emitter = register(subscribers);
        submit(() -> snapshots.get().forEach(value -> send(subscribers, emitter, "quote", value)));
        return emitter;
    }

    public void publishSpotMarket(SpotMarketSnapshot snapshot) {
        publishSpotEvent(snapshot.pair(), "quote", snapshot);
        for (SseEmitter e : allSpotClients) submit(() -> send(allSpotClients, e, "quote", snapshot));
    }

    public void publishSpotEvent(String pair, String event, Object data) {
        var subscribers = spotClients.getOrDefault(pair, Set.of());
        for (SseEmitter e : subscribers) submit(() -> send(subscribers, e, event, data));
    }

    public SseEmitter subscribeUpstox(Supplier<?> snapshot) {
        var emitter = register(upstoxClients);
        submit(() -> send(upstoxClients, emitter, "quotes", snapshot.get()));
        return emitter;
    }

    public SseEmitter subscribeUpstox(Supplier<?> snapshot, String event, Supplier<? extends Iterable<?>> initial) {
        var emitter = register(upstoxClients);
        submit(() -> {
            send(upstoxClients, emitter, "quotes", snapshot.get());
            initial.get().forEach(value -> send(upstoxClients, emitter, event, value));
        });
        return emitter;
    }

    public void publishUpstox(String event, Object data) {
        for (SseEmitter emitter : upstoxClients) submit(() -> send(upstoxClients, emitter, event, data));
    }

    private final java.util.Map<String, Set<SseEmitter>> stockClients = new ConcurrentHashMap<>();
    private final java.util.Map<SseEmitter, Runnable> stockReleases = new ConcurrentHashMap<>();

    public SseEmitter subscribeUpstoxStock(String id, Supplier<?> snapshot, Runnable release) {
        return subscribeScopedUpstox(id, "quotes", snapshot, release);
    }

    public SseEmitter subscribeUpstoxOptions(String expiry, Supplier<?> snapshot, Runnable release) {
        return subscribeScopedUpstox("options:" + expiry, "chain-prices", snapshot, release);
    }

    private SseEmitter subscribeScopedUpstox(String id, String event, Supplier<?> snapshot, Runnable release) {
        var subscribers = stockClients.computeIfAbsent(id, ignored -> ConcurrentHashMap.newKeySet());
        var emitter = register(subscribers);
        stockReleases.put(emitter, release);
        emitter.onCompletion(() -> releaseStock(emitter));
        emitter.onTimeout(() -> releaseStock(emitter));
        emitter.onError(error -> releaseStock(emitter));
        submit(() -> send(subscribers, emitter, event, snapshot.get()));
        return emitter;
    }

    public void publishUpstoxStock(String id, String event, Object data) {
        var subscribers = stockClients.getOrDefault(id, Set.of());
        for (SseEmitter emitter : subscribers) submit(() -> send(subscribers, emitter, event, data));
    }

    public void publishUpstoxOptions(String expiry, Object data) {
        publishUpstoxStock("options:" + expiry, "chain-prices", data);
    }

    private void releaseStock(SseEmitter emitter) {
        var release = stockReleases.remove(emitter);
        if (release != null) release.run();
    }

    public OrderedChannel orderedChannel() {
        return new OrderedChannel();
    }

    /** Call subscribe and publish under the same state lock to take an ordered snapshot. */
    public final class OrderedChannel {
        private final Set<SseEmitter> subscribers = ConcurrentHashMap.newKeySet();
        private final Map<SseEmitter, DeliveryQueue> queues = new ConcurrentHashMap<>();

        public SseEmitter subscribe(Object snapshot) {
            var emitter = register(subscribers);
            var queue = new DeliveryQueue(emitter);
            queues.put(emitter, queue);
            emitter.onCompletion(() -> queues.remove(emitter));
            emitter.onTimeout(() -> queues.remove(emitter));
            emitter.onError(error -> queues.remove(emitter));
            queue.offer(new Message("snapshot", snapshot));
            return emitter;
        }

        public boolean hasSubscribers() { return !queues.isEmpty(); }

        public void publish(String event, Object data) {
            var message = new Message(event, data);
            queues.values().forEach(queue -> queue.offer(message));
        }

        private final class DeliveryQueue {
            private final SseEmitter emitter;
            private final ArrayDeque<Message> pending = new ArrayDeque<>();
            private boolean draining;

            private DeliveryQueue(SseEmitter emitter) { this.emitter = emitter; }

            synchronized void offer(Message message) {
                if (!subscribers.contains(emitter)) return;
                if (pending.size() >= 16) {
                    disconnect();
                    return;
                }
                pending.addLast(message);
                telemetry.pending.incrementAndGet();
                if (draining) return;
                draining = true;
                try {
                    TraceTasks.execute(sender, this::drain);
                } catch (RejectedExecutionException overloaded) {
                    disconnect();
                }
            }

            private void drain() {
                while (true) {
                    Message message;
                    synchronized (this) {
                        message = pending.pollFirst();
                        if (message != null) telemetry.pending.decrementAndGet();
                        if (message == null) {
                            draining = false;
                            return;
                        }
                    }
                    send(subscribers, emitter, message.event(), message.data());
                    if (!subscribers.contains(emitter)) {
                        synchronized (this) {
                            telemetry.pending.addAndGet(-pending.size());
                            pending.clear();
                        }
                        queues.remove(emitter);
                        return;
                    }
                }
            }

            private void disconnect() {
                telemetry.pending.addAndGet(-pending.size());
                pending.clear();
                queues.remove(emitter);
                if (subscribers.remove(emitter)) telemetry.clients.decrementAndGet();
                metrics.counter("market_data_sse_events_dropped_total").increment();
                emitter.complete();
            }
        }
    }

    private record Message(String event, Object data) {}

    private SseEmitter register(Set<SseEmitter> subscribers) {
        SseEmitter e = new SseEmitter(timeout <= 0 ? 0L : timeout);
        subscribers.add(e);
        telemetry.clients.incrementAndGet();
        Runnable remove = () -> {
            if (subscribers.remove(e)) telemetry.clients.decrementAndGet();
        };
        e.onCompletion(remove);
        e.onTimeout(() -> {
            remove.run();
            e.complete();
        });
        e.onError(x -> remove.run());
        return e;
    }

    private void submit(Runnable task) {
        try {
            if (telemetry == MarketMetrics.OFF) {
                sender.execute(task);
                return;
            }
            telemetry.pending.incrementAndGet();
            TraceTasks.execute(sender, () -> {
                telemetry.pending.decrementAndGet();
                task.run();
            });
        } catch (RejectedExecutionException ex) {
            if (telemetry != MarketMetrics.OFF) telemetry.pending.decrementAndGet();
            metrics.counter("market_data_sse_events_dropped_total").increment();
        }
    }

    private void send(Set<SseEmitter> subscribers, SseEmitter e, String event, Object data) {
        if (!subscribers.contains(e)) return;
        long started = System.nanoTime();
        try {
            e.send(SseEmitter.event().name(event).data(data));
        } catch (IOException | IllegalStateException ex) {
            // A failed write can already have triggered servlet async error handling.
            if (subscribers.remove(e)) telemetry.clients.decrementAndGet();
            releaseStock(e);
        } finally {
            telemetry.broadcast.record(System.nanoTime() - started, TimeUnit.NANOSECONDS);
        }
    }

    @PreDestroy
    public void shutdown() {
        sender.shutdownNow();
    }
}
