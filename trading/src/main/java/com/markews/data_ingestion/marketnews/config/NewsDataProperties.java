package com.markews.data_ingestion.marketnews.config;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "newsdata")
public record NewsDataProperties(boolean enabled, String baseUrl, String apiKey, Polling polling,
                                 News news, Quota quota, List<String> queries, int maxQueriesPerCycle, long cacheTtlMs) {
    public record Polling(boolean enabled, long intervalMs, long initialDelayMs) {}
    public record News(String language, String country, int size, int lookbackHours) {}
    public record Quota(long dailyCreditBudget) {}
}
