package com.markews.data_ingestion.marketnews.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "marketaux")
public record MarketauxProperties(boolean enabled, String baseUrl, String apiToken, Polling polling,
                                  News news, Http http, Retry retry, Sentiment sentiment) {
    public record Polling(boolean enabled, long intervalMs, long initialDelayMs) {}
    public record News(int defaultLimit, int maxLimit, String language, int lookbackHours) {}
    public record Http(int connectTimeoutMs, int readTimeoutMs) {}
    public record Retry(int maxAttempts, long baseDelayMs) {}
    public record Sentiment(double bullishThreshold, double bearishThreshold) {}
}
