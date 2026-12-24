package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.domain.*;

import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

import org.springframework.stereotype.Component;
import io.micrometer.core.instrument.MeterRegistry;

import java.util.concurrent.atomic.AtomicInteger;

@Component
public class BitcoinMarketCache {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private final AtomicReference<BitcoinQuote> quote = new AtomicReference<>();
    private final AtomicReference<MarketConnectionStatus> status = new AtomicReference<>(new MarketConnectionStatus("CoinDCX", "BTCINR", null, "STARTING", null, null, null, null));
    private record CandleKey(String interval, Instant openTime) {}

    private static class History {
        final Deque<BitcoinTrade> trades = new ArrayDeque<>();
        final Map<CandleKey, BitcoinCandle> candles = new HashMap<>();
    }

    private final Map<String, History> histories = new ConcurrentHashMap<>();
    private volatile int tradeCapacity = 100, candleCapacity = 500;
    private final io.micrometer.core.instrument.Counter priceMessages, marketMessages;
    private final AtomicInteger connectionGauge = new AtomicInteger();

    public BitcoinMarketCache(MeterRegistry metrics) {
        priceMessages = metrics.counter("market_data_messages_received_total", "feed", "price");
        marketMessages = metrics.counter("market_data_messages_received_total", "feed", "market");
        metrics.gauge("coin_dcx_connection_status", connectionGauge, AtomicInteger::get);
    }

    public void configure(int tradeCapacity, int candleCapacity) {
        this.tradeCapacity = tradeCapacity;
        this.candleCapacity = candleCapacity;
    }

    public BitcoinQuote quote() {
        var current = quote.get();
        (current == null ? telemetry.misses : telemetry.hits).increment();
        return current;
    }

    public boolean quote(BitcoinQuote value) {
        if (value == null || value.lastPrice() == null || value.lastPrice().signum() <= 0
                || quoteTimestamp(value) == null) return false;
        return quote.updateAndGet(previous -> previous == null || !quoteTimestamp(value).isBefore(quoteTimestamp(previous))
                ? value : previous) == value;
    }

    public static Instant quoteTimestamp(BitcoinQuote quote) {
        return quote.exchangeTimestamp() != null ? quote.exchangeTimestamp() : quote.receivedAt();
    }

    public void trade(String pair, BitcoinTrade value) {
        var history = histories.computeIfAbsent(pair, key -> new History());
        synchronized (history) {
            history.trades.addFirst(value);
            telemetry.entries.incrementAndGet();
            while (history.trades.size() > tradeCapacity) {
                history.trades.removeLast();
                telemetry.entries.decrementAndGet();
                telemetry.evictions.increment();
            }
        }
    }

    public List<BitcoinTrade> trades(String pair, int limit) {
        var history = pair == null ? null : histories.get(pair);
        (history == null ? telemetry.misses : telemetry.hits).increment();
        if (history == null) return List.of();
        synchronized (history) {
            return history.trades.stream().limit(limit).toList();
        }
    }

    public void seedTrades(String pair, List<BitcoinTrade> values) {
        var history = histories.computeIfAbsent(pair, key -> new History());
        synchronized (history) {
            if (history.trades.isEmpty()) {
                values.stream().limit(tradeCapacity).forEach(history.trades::addLast);
                telemetry.entries.addAndGet(history.trades.size());
            }
        }
    }

    public void candle(BitcoinCandle value) {
        var history = histories.computeIfAbsent(value.pair(), key -> new History());
        synchronized (history) {
            long started = System.nanoTime();
            int size = history.candles.size();
            var key = new CandleKey(value.interval(), value.openTime());
            history.candles.merge(key, value, (old, next) -> old.completed() && !next.completed() ? old : next);
            boolean created = history.candles.size() > size;
            if (created) telemetry.entries.incrementAndGet();
            telemetry.candle(started, created, value.interval());
            if (history.candles.size() > candleCapacity) {
                telemetry.entries.decrementAndGet();
                telemetry.evictions.increment();
                history.candles.keySet().stream().min(Comparator.comparing(CandleKey::openTime))
                        .ifPresent(history.candles::remove);
            }
        }
    }

    public List<BitcoinCandle> candles(String pair, String interval, int limit) {
        var history = pair == null ? null : histories.get(pair);
        (history == null ? telemetry.misses : telemetry.hits).increment();
        if (history == null) return List.of();
        synchronized (history) {
            return history.candles.values().stream().filter(c -> interval == null || c.interval().equals(interval))
                    .sorted(Comparator.comparing(BitcoinCandle::openTime).reversed()).limit(limit).toList();
        }
    }

    public MarketConnectionStatus status() {
        return status.get();
    }

    public void connection(String state, String pair, String error) {
        MarketConnectionStatus old = status.get();
        Instant now = Instant.now();
        status.set(new MarketConnectionStatus("CoinDCX", "BTCINR", pair, state, "CONNECTED".equals(state) ? now : old.connectedAt(), old.lastMessageAt(), old.lastPriceUpdateAt(), error));
        connectionGauge.set("CONNECTED".equals(state) ? 1 : 0);
    }

    public void message(boolean price) {
        (price ? priceMessages : marketMessages).increment();
        MarketConnectionStatus old = status.get();
        Instant now = Instant.now();
        status.set(new MarketConnectionStatus(old.exchange(), old.symbol(), old.pair(), old.connectionStatus(), old.connectedAt(), now, price ? now : old.lastPriceUpdateAt(), old.lastError()));
    }
}
