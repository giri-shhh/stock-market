package com.markews.data_ingestion.marketnews.client;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.marketnews.config.NewsDataProperties;
import com.markews.data_ingestion.marketnews.dto.NewsDataNewsResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

@Component
public class NewsDataClientImpl implements NewsDataClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        telemetry = metrics;
        client = metrics.observe(client, metrics.newsdata);
    }
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(NewsDataClientImpl.class);
    private RestClient client;
    private final NewsDataProperties properties;

    public NewsDataClientImpl(RestClient newsDataRestClient, NewsDataProperties properties) {
        this.client = newsDataRestClient;
        this.properties = properties;
    }

    @Override
    public NewsDataNewsResponse fetch(String endpoint, MultiValueMap<String, String> params) {
        if (properties.apiKey() == null || properties.apiKey().isBlank()) throw new IllegalStateException("NEWSDATA_API_KEY is not configured");
        int attempts = 3;
        for (int attempt = 1; ; attempt++) {
            if (attempt > 1) telemetry.newsdata.retry();
            try {
                var response = client.get().uri(b -> {
                    var uri = b.path("/" + endpoint).queryParam("apikey", properties.apiKey());
                    params.forEach((k, values) -> values.forEach(v -> uri.queryParam(k, v)));
                    return uri.build();
                }).retrieve().toEntity(NewsDataNewsResponse.class);
                NewsDataNewsResponse body = response.getBody();
                if (body == null) throw new IllegalStateException("Malformed NewsData.io response");
                if ("error".equalsIgnoreCase(body.status())) throw new IllegalStateException("NewsData.io reported an API error");
                if (body.results() == null) throw new IllegalStateException("Malformed NewsData.io response");
                return body;
            } catch (RestClientResponseException ex) {
                int code = ex.getStatusCode().value();
                String detail = ex.getResponseBodyAsString().toLowerCase(java.util.Locale.ROOT);
                if (detail.contains("quota") || detail.contains("credit limit") || detail.contains("credits exhausted"))
                    throw new IllegalStateException("NewsData.io quota exhausted");
                if (code == 401 || code == 403 || code == 402 || code == 400)
                    throw new IllegalStateException("NewsData.io request rejected with HTTP " + code);
                if ((code != 429 && code < 500) || attempt >= attempts) throw new IllegalStateException("NewsData.io API returned HTTP " + code);
                long delay = retryAfter(ex, attempt);
                log.warn("NewsData.io transient HTTP failure status={} attempt={} delayMs={}", code, attempt, delay);
                pause(delay);
            } catch (ResourceAccessException ex) {
                if (attempt >= attempts) throw new IllegalStateException("NewsData.io network request failed after retries");
                pause(500L << (attempt - 1));
            }
        }
    }

    private long retryAfter(RestClientResponseException ex, int attempt) {
        String retry = ex.getResponseHeaders() == null ? null : ex.getResponseHeaders().getFirst("Retry-After");
        if (retry != null) try { return Math.min(30_000, Math.max(0, Long.parseLong(retry) * 1000)); } catch (NumberFormatException ignored) {}
        return Math.min(8_000, 500L << (attempt - 1));
    }
    private void pause(long ms) { try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException("Interrupted during NewsData.io retry", e); } }
}
