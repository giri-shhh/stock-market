package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.BitcoinCandle;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import com.markews.data_ingestion.persistence.MarketSyncStateDocument;
import io.micrometer.core.instrument.MeterRegistry;

import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.concurrent.atomic.AtomicLong;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
public class CoinDcxHistoricalDataService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(CoinDcxHistoricalDataService.class);
    private final CoinDcxRestClient rest;
    private final CoinDcxMarketResolver resolver;
    private final MarketPersistenceService persistence;
    private final CoinDcxProperties p;
    private final MeterRegistry metrics;
    private record SyncKey(String pair, String interval) {}
    private final Map<SyncKey, ReentrantLock> locks = new ConcurrentHashMap<>();
    private final Map<SyncKey, AtomicLong> syncTimes = new ConcurrentHashMap<>();

    public CoinDcxHistoricalDataService(CoinDcxRestClient rest, CoinDcxMarketResolver resolver, MarketPersistenceService persistence, CoinDcxProperties p, MeterRegistry metrics) {
        this.rest = rest;
        this.resolver = resolver;
        this.persistence = persistence;
        this.p = p;
        this.metrics = metrics;
    }

    public void syncAll() {
        if (!p.history().enabled() || !p.history().persistenceEnabled()) return;
        var markets = resolver.catalog().fullHistory();
        for (String interval : p.history().intervals()) {
            for (var market : markets) {
                if (Thread.currentThread().isInterrupted()) return;
                sync(market, interval);
            }
        }
    }

    void sync(CoinDcxMarket market, String interval) {
        if (!p.history().enabled() || !p.history().persistenceEnabled() || !p.history().intervals().contains(interval))
            return;
        var key = new SyncKey(market.pair(), interval);
        ReentrantLock lock = locks.computeIfAbsent(key, k -> new ReentrantLock());
        if (!lock.tryLock()) return;
        Instant start = null, end = Instant.now();
        String pair = market.pair();
        MarketSyncStateDocument previous = null;
        try {
            previous = persistence.syncState(pair, interval);
            Instant checkpoint = previous == null ? null : previous.lastPersistedCandleTime();
            long intervalMs = intervalMillis(interval), overlap = intervalMs * p.history().overlapCandles();
            Instant windowStart = end.minusSeconds(p.history().lookbackDays(interval) * 86400);
            start = checkpoint == null || checkpoint.minusMillis(overlap).isBefore(windowStart)
                    ? windowStart : checkpoint.minusMillis(overlap);
            if (!start.isBefore(end)) return;
            var from = start;
            var result = telemetry.flow("market.history.sync")
                    .observe(() -> persistRange(market, interval, from, end, intervalMs));
            Instant persisted = result.latest() == null ? checkpoint : result.latest();
            Instant completedAt = Instant.now();
            persistence.syncState(new MarketSyncStateDocument(null, "COINDCX", "SPOT", market.symbol(), pair, interval, completedAt, persisted, start, end, result.complete() ? "COMPLETE" : "PARTIAL", null, completedAt));
            syncTimes.computeIfAbsent(key, k -> metrics.gauge("market_data_last_successful_sync_timestamp",
                    io.micrometer.core.instrument.Tags.of("pair", pair, "interval", interval), new AtomicLong(), AtomicLong::get))
                    .set(completedAt.toEpochMilli());
            metrics.counter("market_data_recovery_total", "pair", pair, "interval", interval).increment();
            log.info("CoinDCX candle synchronization completed: pair={}, interval={}, start={}, end={}", pair, interval, start, end);
        } catch (Exception ex) {
            metrics.counter("market_data_recovery_failure_total", "pair", pair, "interval", interval).increment();
            log.warn("CoinDCX candle synchronization failed for {} {}: {}", pair, interval, ex.getMessage());
            if (start != null) try {
                persistence.syncState(new MarketSyncStateDocument(null, "COINDCX", "SPOT", market.symbol(), pair, interval, previous == null ? null : previous.lastSuccessfulSyncAt(), previous == null ? null : previous.lastPersistedCandleTime(), start, end, "FAILED", ex.getMessage(), Instant.now()));
            } catch (Exception stateError) {
                log.warn("Could not store sync error: {}", stateError.getMessage());
            }
        } finally {
            lock.unlock();
        }
    }

    private record SyncResult(boolean complete, Instant latest) {}

    private SyncResult persistRange(CoinDcxMarket market, String interval, Instant from, Instant to, long intervalMs) {
        long chunk = Math.max(intervalMs, intervalMs * Math.max(1, p.history().requestLimit() - 1L));
        long cursor = from.toEpochMilli();
        long end = to.toEpochMilli();
        boolean complete = true;
        Instant latest = null;
        while (cursor < end) {
            long next = Math.min(end, cursor + chunk);
            var candles = fetch(market, interval, cursor, next).stream()
                    .filter(c -> c.completed() && c.openTime() != null && c.closeTime() != null
                            && !c.openTime().isBefore(from) && !c.closeTime().isAfter(to))
                    .collect(java.util.stream.Collectors.toMap(BitcoinCandle::openTime, c -> c, (a, b) -> a, TreeMap::new));
            if (candles.size() < (next - cursor) / intervalMs) {
                complete = false;
                telemetry.missing.increment((next - cursor) / intervalMs - candles.size());
            }
            var sorted = List.copyOf(candles.values());
            for (int i = 0; i < sorted.size(); i += 500) {
                var batch = sorted.subList(i, Math.min(i + 500, sorted.size()));
                persistence.persistCandles(batch);
                telemetry.backfilled.increment(batch.size());
                telemetry.backfillBatch.record(batch.size());
            }
            if (!candles.isEmpty() && (latest == null || candles.lastKey().isAfter(latest))) latest = candles.lastKey();
            cursor = next;
            try {
                Thread.sleep(p.history().requestDelayMs());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Candle synchronization interrupted", e);
            }
        }
        return new SyncResult(complete, latest);
    }

    private List<BitcoinCandle> fetch(CoinDcxMarket market, String interval, long from, long to) {
        RuntimeException last = null;
        for (int attempt = 0; attempt <= p.history().maxRetries(); attempt++)
            try {
                if (attempt > 0) telemetry.coinApi.retry();
                return rest.candles(market.symbol(), market.pair(), interval, from, to, p.history().requestLimit());
            } catch (RuntimeException e) {
                last = e;
                if (attempt < p.history().maxRetries()) try {
                    Thread.sleep(p.history().retryBaseDelayMs() * (1L << attempt));
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("Candle request retry interrupted", interrupted);
                }
            }
        throw last;
    }

    private static long intervalMillis(String i) {
        return switch (i) {
            case "1m" -> 60_000;
            case "15m" -> 900_000;
            case "1h" -> 3_600_000;
            case "1d" -> 86_400_000;
            default -> throw new IllegalArgumentException("Unsupported CoinDCX interval: " + i);
        };
    }
}
