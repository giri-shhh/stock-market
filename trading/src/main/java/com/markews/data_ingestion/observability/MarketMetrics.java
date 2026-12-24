package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.DistributionSummary;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.composite.CompositeMeterRegistry;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import io.micrometer.observation.contextpropagation.ObservationThreadLocalAccessor;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import java.util.function.DoubleSupplier;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

/** All hot-path handles are resolved at startup. The empty composite has no exporters. */
public final class MarketMetrics {
    public static final MarketMetrics OFF = new MarketMetrics(new CompositeMeterRegistry(), ObservationRegistry.NOOP, Set.of());
    private final ObservationRegistry observations;
    private final Map<String, AtomicLong> benchmarks = new HashMap<>();
    private final AtomicLong lastCandle = new AtomicLong();
    private final MeterRegistry registry;
    private final Timer indicator;
    private final Map<String, Candle> candles = new HashMap<>();
    private record Candle(Counter generated, Counter updated, Timer generation) {}
    private final Counter calculations, indicatorErrors;
    public final FeedMetrics coin, upstox, alpaca, delta;
    public final ProviderMetrics coinApi, upstoxApi, alpacaApi, deltaApi, groww, indmoney, nav, marketaux,
            newsdata, nse, twelveData, fred, eia, bls, whatsapp, prospectus;
    public final OptionChainMetrics upstoxOptions, deltaOptions;
    public final Timer batchWrite, broadcast, pcr, greeks, newsIngestion, ipoRefresh, rhpProcessing;
    public final Counter missing, backfilled, hits, misses, evictions, newsReceived,
            newsDuplicates, downloads, downloadFailures, processingErrors;
    public final AtomicInteger clients, pending, entries;
    public final DistributionSummary backfillBatch;

    MarketMetrics(MeterRegistry registry, ObservationRegistry observations, Set<String> allowed) {
        this.registry = registry;
        this.observations = observations;
        coin = new FeedMetrics(registry, observations, "coindcx");
        upstox = new FeedMetrics(registry, observations, "upstox");
        alpaca = new FeedMetrics(registry, observations, "alpaca");
        delta = new FeedMetrics(registry, observations, "delta");
        coinApi = new ProviderMetrics(registry, observations, "coindcx");
        upstoxApi = new ProviderMetrics(registry, observations, "upstox");
        alpacaApi = new ProviderMetrics(registry, observations, "alpaca");
        deltaApi = new ProviderMetrics(registry, observations, "delta");
        groww = new ProviderMetrics(registry, observations, "groww");
        indmoney = new ProviderMetrics(registry, observations, "indmoney");
        nav = new ProviderMetrics(registry, observations, "mfnav");
        marketaux = new ProviderMetrics(registry, observations, "marketaux");
        newsdata = new ProviderMetrics(registry, observations, "newsdata");
        twelveData = new ProviderMetrics(registry, observations, "twelvedata");
        fred = new ProviderMetrics(registry, observations, "fred");
        eia = new ProviderMetrics(registry, observations, "eia");
        nse = new ProviderMetrics(registry, observations, "nse");
        bls = new ProviderMetrics(registry, observations, "bls");
        whatsapp = new ProviderMetrics(registry, observations, "whatsapp");
        prospectus = new ProviderMetrics(registry, observations, "ipo_documents");
        upstoxOptions = new OptionChainMetrics(registry, "upstox");
        deltaOptions = new OptionChainMetrics(registry, "delta");

        Map.of("NIFTY50", "nifty-50", "BANKNIFTY", "bank-nifty", "SENSEX", "sensex").forEach((name, id) -> {
            if (allowed.contains(name)) {
                var value = new AtomicLong();
                benchmarks.put(id, value);
                Gauge.builder("market.benchmark.age.seconds", value, FeedMetrics::age)
                        .tag("benchmark", name).register(registry);
            }
        });
        Gauge.builder("market.websocket.active.clients", this, metrics -> metrics.coin.activeClients()
                + metrics.upstox.activeClients() + metrics.delta.activeClients() + metrics.alpaca.activeClients())
                .tag("operation", "upstream").register(registry);
        clients = registry.gauge("market.sse.active.connections", new AtomicInteger());
        pending = registry.gauge("market.pending.messages", new AtomicInteger());
        batchWrite = registry.timer("market.batch.write");
        broadcast = registry.timer("market.broadcast.duration");
        for (String interval : Set.of("1m", "5m", "15m", "30m", "1h", "1d", "other")) {
            candles.put(interval, new Candle(registry.counter("market.candles.generated", "interval", interval),
                    registry.counter("market.candles.updated", "interval", interval),
                    registry.timer("market.candle.generation", "interval", interval)));
        }
        registry.counter("market_data_sse_events_dropped_total");
        missing = registry.counter("market.candles.missing");
        backfilled = registry.counter("market.candles.backfilled");
        backfillBatch = registry.summary("market.backfill.batch.size");
        Gauge.builder("market.candle.last.update.timestamp.seconds", lastCandle, t -> t.get() / 1000d).register(registry);
        pcr = registry.timer("market.pcr.calculation");
        greeks = registry.timer("market.greeks.calculation", "operation", "decode");
        indicator = registry.timer("market.indicator.calculation", "indicator", "technicals");
        calculations = registry.counter("market.indicator.calculations", "indicator", "technicals");
        indicatorErrors = registry.counter("market.indicator.errors", "indicator", "technicals");
        hits = registry.counter("market.cache.hits");
        misses = registry.counter("market.cache.misses");
        evictions = registry.counter("market.cache.evictions");
        entries = registry.gauge("market.cache.entries", new AtomicInteger());
        newsReceived = registry.counter("market.news.received");
        newsDuplicates = registry.counter("market.news.duplicates");
        newsIngestion = registry.timer("market.news.ingestion");
        ipoRefresh = registry.timer("market.ipo.refresh");
        downloads = registry.counter("market.rhp.download", "status", "success");
        downloadFailures = registry.counter("market.rhp.download", "status", "error");
        rhpProcessing = registry.timer("market.rhp.processing");
        processingErrors = registry.counter("market.rhp.processing.errors");
    }

    public RestClient observe(RestClient client, ProviderMetrics provider) {
        return client.mutate().observationRegistry(observations).requestInterceptor(provider.interceptor()).build();
    }

    public WebClient.Builder webClient(WebClient client) {
        return client.mutate().observationRegistry(observations);
    }

    public WebClient observe(WebClient client, ProviderMetrics provider) {
        return webClient(client).filter(provider.filter()).build();
    }

    public Observation flow(String operation) {
        return Observation.createNotStarted("market.flow", observations)
                .contextualName(operation).lowCardinalityKeyValue("operation", operation);
    }

    public <T> Mono<T> trace(String operation, Mono<T> source) {
        if (this == OFF) return source;
        return Mono.deferContextual(context -> {
            var parent = context.getOrDefault(ObservationThreadLocalAccessor.KEY, observations.getCurrentObservation());
            var span = flow(operation).parentObservation(parent).start();
            return source.doOnError(span::error).doFinally(signal -> {
                if (signal == reactor.core.publisher.SignalType.CANCEL) span.lowCardinalityKeyValue("status", "cancelled");
                span.stop();
            }).contextWrite(ctx -> ctx.put(ObservationThreadLocalAccessor.KEY, span));
        });
    }

    public <T> Mono<T> batch(Mono<T> source) {
        if (this == OFF) return source;
        return Mono.defer(() -> {
            long started = System.nanoTime();
            return trace("market.ingestion.batch", source)
                    .doFinally(signal -> batchWrite.record(System.nanoTime() - started, TimeUnit.NANOSECONDS));
        });
    }

    public void benchmark(String id) {
        var timestamp = benchmarks.get(id);
        if (timestamp != null) timestamp.set(System.currentTimeMillis());
    }

    public enum Session {
        NSE("equity"), BSE("equity"), US("equity");
        final String assetClass;
        Session(String assetClass) { this.assetClass = assetClass; }
    }

    public void session(Session exchange, DoubleSupplier open) {
        if (this == OFF) return;
        Gauge.builder("market.session.open", open, DoubleSupplier::getAsDouble)
                .tags("exchange", exchange.name(), "asset_class", exchange.assetClass)
                .strongReference(true).register(registry);
    }

    public void candle(long start, boolean isNew, String interval) {
        if (this == OFF) return;
        var candle = candles.getOrDefault(interval, candles.get("other"));
        (isNew ? candle.generated : candle.updated).increment();
        lastCandle.set(System.currentTimeMillis());
        candle.generation.record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
    }

    public <T> T technicals(Supplier<T> compute) {
        if (this == OFF) return compute.get();
        long started = System.nanoTime();
        calculations.increment();
        try {
            return flow("market.indicator.calculate").observe(compute);
        } catch (RuntimeException failure) {
            indicatorErrors.increment();
            throw failure;
        } finally {
            indicator.record(System.nanoTime() - started, TimeUnit.NANOSECONDS);
        }
    }
}
