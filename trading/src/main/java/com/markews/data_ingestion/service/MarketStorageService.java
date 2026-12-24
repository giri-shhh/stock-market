package com.markews.data_ingestion.service;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.dto.*;
import com.markews.data_ingestion.persistence.MarketPersistenceService;

import java.time.Instant;
import java.util.*;

import org.springframework.stereotype.Service;

@Service
public class MarketStorageService {
    private final MarketPersistenceService persistence;
    private final CoinDcxMarketResolver resolver;
    private final CoinDcxProperties p;

    public MarketStorageService(MarketPersistenceService persistence, CoinDcxMarketResolver resolver, CoinDcxProperties p) {
        this.persistence = persistence;
        this.resolver = resolver;
        this.p = p;
    }

    public MarketStorageStatus status() {
        return status(resolver.resolve());
    }

    public MarketStorageStatus status(CoinDcxMarket market) {
        String pair = market.pair();
        boolean available = persistence.ping();
        Map<String, MarketStorageStatus.IntervalStatus> intervals = new LinkedHashMap<>();
        for (String i : p.history().intervals())
            try {
                var s = persistence.syncState(pair, i);
                intervals.put(i, new MarketStorageStatus.IntervalStatus(persistence.candleCount(pair, i), persistence.earliest(pair, i), persistence.latest(pair, i), s == null ? "PENDING" : s.syncStatus(), s == null ? null : s.lastSuccessfulSyncAt(), s == null ? null : s.lastPersistedCandleTime(), s == null ? null : s.lastError()));
            } catch (Exception e) {
                intervals.put(i, new MarketStorageStatus.IntervalStatus(0, null, null, "UNAVAILABLE", null, null, e.getMessage()));
            }
        Instant quoteAt = null;
        long trades = 0;
        try {
            quoteAt = persistence.latestQuoteUpdatedAt(pair);
            trades = persistence.tradeCount(pair);
        } catch (Exception ignored) {
        }
        return new MarketStorageStatus(available, "COINDCX", market.symbol(), pair, intervals, quoteAt, trades);
    }

    public MarketHistoryCoverage coverage() {
        return coverage(resolver.resolve());
    }

    public MarketHistoryCoverage coverage(CoinDcxMarket market) {
        var s = status(market);
        Map<String, MarketHistoryCoverage.IntervalCoverage> out = new LinkedHashMap<>();
        for (String i : p.history().intervals()) {
            var a = s.intervals().get(i);
            String coverage = "EMPTY";
            if (a.totalCandles() > 0) {
                long duration = intervalMillis(i);
                long expectedStart = Instant.now().minusSeconds(p.history().lookbackDays(i) * 86400).toEpochMilli();
                long expected = Math.max(1, (Instant.now().toEpochMilli() - expectedStart) / duration);
                var sync = persistence.syncState(s.pair(), i);
                boolean reachesWindow = a.earliest() != null && a.earliest().toEpochMilli() <= expectedStart + duration * 3;
                boolean recent = a.latest() != null && a.latest().toEpochMilli() >= Instant.now().toEpochMilli() - duration * 2;
                boolean density = a.totalCandles() >= expected * 0.95;
                coverage = sync != null && "COMPLETE".equals(sync.syncStatus()) && reachesWindow && recent && density ? "COMPLETE" : "PARTIAL";
            }
            out.put(i, new MarketHistoryCoverage.IntervalCoverage(a.earliest(), a.latest(), a.totalCandles(), coverage));
        }
        return new MarketHistoryCoverage(market.symbol(), "COINDCX", out);
    }

    private static long intervalMillis(String i) {
        return switch (i) {
            case "1m" -> 60000;
            case "15m" -> 900000;
            case "1h" -> 3600000;
            case "1d" -> 86400000;
            default -> 60000;
        };
    }
}
