package com.markews.data_ingestion.service;

import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.*;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import com.markews.data_ingestion.persistence.MarketTradeDocument;

import java.time.Duration;
import java.time.Instant;

import java.util.List;

import org.springframework.stereotype.Service;

@Service
public class BitcoinMarketService {
    private static final Duration QUOTE_REFRESH_INTERVAL = Duration.ofSeconds(20);
    private final Object quoteRefreshLock = new Object();
    private volatile Instant nextQuoteRefresh = Instant.EPOCH;
    private final CoinDcxRestClient rest;
    private final CoinDcxMarketResolver resolver;
    private final BitcoinMarketCache cache;
    private final CoinDcxProperties p;
    private final MarketPersistenceService persistence;
    private final MarketDataPersistenceQueue persistenceQueue;

    public BitcoinMarketService(CoinDcxRestClient rest, CoinDcxMarketResolver resolver, BitcoinMarketCache cache, CoinDcxProperties p, MarketPersistenceService persistence, MarketDataPersistenceQueue persistenceQueue) {
        this.rest = rest;
        this.resolver = resolver;
        this.cache = cache;
        this.p = p;
        this.persistence = persistence;
        this.persistenceQueue = persistenceQueue;
    }

    public BitcoinQuote quote() {
        var current = cache.quote();
        if (isFresh(current)) return current;
        if (Instant.now().isBefore(nextQuoteRefresh)) return cachedQuote();
        synchronized (quoteRefreshLock) {
            current = cache.quote();
            if (isFresh(current)) return current;
            if (Instant.now().isBefore(nextQuoteRefresh)) return cachedQuote();
            try {
                var market = resolver.resolve();
                if (current == null) {
                    try {
                        cache.quote(persistence.latestQuote(market.pair()));
                    } catch (Exception ignored) {
                    }
                }
                current = cache.quote();
                if (isFresh(current)) return current;
                return refreshQuote(market.pair());
            } catch (RuntimeException error) {
                current = cache.quote();
                if (current == null) throw error;
                return current;
            } finally {
                nextQuoteRefresh = Instant.now().plus(QUOTE_REFRESH_INTERVAL);
            }
        }
    }

    private static boolean isFresh(BitcoinQuote quote) {
        return quote != null && BitcoinMarketCache.quoteTimestamp(quote)
                .isAfter(Instant.now().minus(QUOTE_REFRESH_INTERVAL));
    }

    private BitcoinQuote cachedQuote() {
        var current = cache.quote();
        if (current == null) throw new IllegalStateException("Bitcoin quote unavailable.");
        return current;
    }

    public BitcoinQuote refreshQuote() {
        return refreshQuote(resolver.resolve().pair());
    }

    private BitcoinQuote refreshQuote(String pair) {
        var latest = rest.ticker(p.symbol(), pair);
        if (cache.quote(latest)) persistenceQueue.quote(latest);
        return cachedQuote();
    }

    public List<BitcoinTrade> trades(int limit) {
        return trades(resolver.resolve(), limit);
    }

    public List<BitcoinTrade> trades(CoinDcxMarket m, int limit) {
        try {
            var stored = persistence.trades(m.pair(), null, null, limit, 0).stream().map(BitcoinMarketService::toTrade).toList();
            if (!stored.isEmpty()) return stored;
        } catch (Exception ignored) {
        }
        if (cache.trades(m.pair(), limit).isEmpty()) {
            var fetched = rest.trades(m.symbol(), m.pair(), Math.min(limit, p.tradeLimit()));
            cache.seedTrades(m.pair(), fetched);
            fetched.forEach(t -> {
                persistenceQueue.trade(t, m.pair());
            });
        }
        return cache.trades(m.pair(), limit);
    }

    public List<BitcoinCandle> candles(String interval, int limit) {
        return candles(resolver.resolve(), interval, limit);
    }

    public List<String> candleIntervals() {
        return p.history().intervals().stream().filter(CoinDcxRestClient.SPOT_CANDLE_INTERVALS::contains).toList();
    }

    public List<BitcoinCandle> candles(CoinDcxMarket m, String interval, int limit) {
        if (!p.history().intervals().contains(interval))
            throw new IllegalArgumentException("Unsupported candle interval: " + interval);
        try {
            var stored = persistence.candles(m.pair(), interval, null, null, limit, 0);
            if (!stored.isEmpty()) return stored;
        } catch (Exception ignored) {
        }
        if (cache.candles(m.pair(), interval, limit).isEmpty()) {
            long end = System.currentTimeMillis(), start = end - intervalMillis(interval) * Math.min(limit, p.history().initialLimit());
            rest.candles(m.symbol(), m.pair(), interval, start, end, Math.min(limit, p.history().initialLimit())).forEach(cache::candle);
        }
        return cache.candles(m.pair(), interval, limit);
    }

    public List<BitcoinCandle> candles(String interval, Instant start, Instant end, int limit, int page) {
        return candles(resolver.resolve(), interval, start, end, limit, page);
    }

    public List<BitcoinCandle> candles(CoinDcxMarket m, String interval, Instant start, Instant end, int limit, int page) {
        validateRange(start, end, limit, page);
        if (!p.history().intervals().contains(interval))
            throw new IllegalArgumentException("Unsupported candle interval: " + interval);
        try {
            var stored = persistence.candles(m.pair(), interval, start, end, limit, page);
            if (!stored.isEmpty()) return stored;
        } catch (Exception ignored) {
        }
        if (page > 0) return List.of();
        long to = end == null ? System.currentTimeMillis() : end.toEpochMilli();
        long from = start == null ? to - intervalMillis(interval) * limit : start.toEpochMilli();
        if (start == null && end == null) {
            var recent = cache.candles(m.pair(), interval, limit);
            if (!recent.isEmpty()) return recent;
        }
        return rest.candles(m.symbol(), m.pair(), interval, from, to, Math.min(limit, p.history().requestLimit()));
    }

    public List<MarketTradeDocument> tradeHistory(Instant start, Instant end, int limit, int page) {
        return tradeHistory(resolver.resolve(), start, end, limit, page);
    }

    public List<MarketTradeDocument> tradeHistory(CoinDcxMarket market, Instant start, Instant end, int limit, int page) {
        validateRange(start, end, limit, page);
        return persistence.trades(market.pair(), start, end, limit, page);
    }

    public static void validateRange(Instant start, Instant end, int limit, int page) {
        if (limit < 1 || limit > 1000) throw new IllegalArgumentException("limit must be between 1 and 1000");
        if (page < 0 || page > 10000) throw new IllegalArgumentException("page must be between 0 and 10000");
        Instant to = end == null ? Instant.now() : end;
        Instant from = start == null ? to.minusSeconds(366L * 86400) : start;
        if (!from.isBefore(to)) throw new IllegalArgumentException("startTime must be before endTime");
        if (Duration.between(from, to).compareTo(Duration.ofDays(366)) > 0)
            throw new IllegalArgumentException("Historical range cannot exceed 366 days");
    }

    static BitcoinTrade toTrade(MarketTradeDocument t) {
        return new BitcoinTrade(t.tradePrice(), t.quantity(), t.tradeTimestamp(), t.maker(), t.symbol(), t.receivedAt(), t.tradeId());
    }

    private long intervalMillis(String i) {
        return switch (i) {
            case "1m" -> 60_000;
            case "15m" -> 900_000;
            case "1h" -> 3_600_000;
            case "1d" -> 86_400_000;
            default -> 60_000;
        };
    }
}
