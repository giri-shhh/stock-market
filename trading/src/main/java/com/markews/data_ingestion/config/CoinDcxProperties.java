package com.markews.data_ingestion.config;

import java.util.List;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "coindcx")
public record CoinDcxProperties(String restUrl, String socketUrl, String symbol,
                                String candleInterval, List<String> historicalIntervals, int historyLimit,
                                int tradeLimit, Socket socket, Http http, Cache cache,
                                History history, Ethereum ethereum, Spot spot) {
    public record Spot(List<String> additionalMarkets, List<String> fullHistoryMarkets, long freshnessMs) {
    }

    public record Ethereum(String symbol) {
    }
    public record Socket(long reconnectDelayMs, long reconnectMaxDelayMs, double reconnectMultiplier) {
    }

    public record Http(int connectTimeoutMs, int readTimeoutMs) {
    }

    public record Cache(int trades, int candles, long sseTimeoutMs, int sseQueueCapacity) {
    }

    public record History(List<String> intervals, int initialLimit, int requestLimit,
                          long lookback1mDays, long lookback15mDays, long lookback1hDays,
                          long lookback1dDays, long overlapCandles, long reconcileDelayMs,
                          long quoteWriteIntervalMs, int asyncQueueCapacity, long tradeRetentionDays,
                          boolean enabled, boolean persistenceEnabled, int maxRetries, long retryBaseDelayMs,
                          long requestDelayMs) {
        public long lookbackDays(String interval) {
            return switch (interval) {
                case "1m" -> lookback1mDays;
                case "15m" -> lookback15mDays;
                case "1h" -> lookback1hDays;
                case "1d" -> lookback1dDays;
                default -> 7;
            };
        }
    }
}
