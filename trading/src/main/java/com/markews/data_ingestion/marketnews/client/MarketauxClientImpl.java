package com.markews.data_ingestion.marketnews.client;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.marketnews.config.MarketauxProperties;
import com.markews.data_ingestion.marketnews.dto.MarketauxNewsResponse;
import com.markews.data_ingestion.marketnews.dto.MarketauxEntityDto;
import com.markews.data_ingestion.marketnews.dto.MarketauxEntitySearchResponse;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

@Component
public class MarketauxClientImpl implements MarketauxClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        telemetry = metrics;
        client = metrics.observe(client, metrics.marketaux);
    }
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(MarketauxClientImpl.class);
    private static final DateTimeFormatter API_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss").withZone(ZoneOffset.UTC);
    private RestClient client;
    private final MarketauxProperties p;

    public MarketauxClientImpl(RestClient marketauxRestClient, MarketauxProperties p) {
        this.client = marketauxRestClient;
        this.p = p;
    }

    @Override
    public MarketauxNewsResponse fetchNews(int page, int limit, List<String> symbols, Instant after, Instant before) {
        if (p.apiToken() == null || p.apiToken().isBlank())
            throw new IllegalStateException("MARKETAUX_API_TOKEN is not configured");
        int attempts = Math.max(1, p.retry().maxAttempts());
        for (int attempt = 1; ; attempt++) {
            if (attempt > 1) telemetry.marketaux.retry();
            try {
                log.info("Marketaux news request page={} limit={} symbolsCount={}", page, limit, symbols == null ? 0 : symbols.size());
                MarketauxNewsResponse response = client.get().uri(b -> {
                    var u = b.path("/v1/news/all").queryParam("api_token", p.apiToken()).queryParam("language", p.news().language())
                            .queryParam("limit", limit).queryParam("page", page).queryParam("filter_entities", "false");
                    if (symbols != null && !symbols.isEmpty()) u.queryParam("symbols", String.join(",", symbols));
                    if (after != null) u.queryParam("published_after", API_TIME.format(after));
                    if (before != null) u.queryParam("published_before", API_TIME.format(before));
                    return u.build();
                }).retrieve().body(MarketauxNewsResponse.class);
                if (response == null || response.data() == null)
                    throw new IllegalStateException("Malformed Marketaux response");
                return response;
            } catch (RestClientResponseException ex) {
                int status = ex.getStatusCode().value();
                boolean transientFailure = status == 429 || status >= 500;
                if (!transientFailure || attempt >= attempts)
                    throw new IllegalStateException("Marketaux API returned HTTP status " + status);
                long delay = retryDelay(ex, attempt);
                log.warn("Marketaux transient HTTP failure status={} attempt={} retryDelayMs={}", status, attempt, delay);
                pause(delay);
            } catch (org.springframework.web.client.ResourceAccessException ex) {
                if (attempt >= attempts)
                    throw new IllegalStateException("Marketaux network request failed after retries");
                long delay = backoff(attempt);
                log.warn("Marketaux network failure attempt={} retryDelayMs={}", attempt, delay);
                pause(delay);
            }
        }
    }

    @Override
    public List<MarketauxEntityDto> searchEntities(String search, int page) {
        if (p.apiToken() == null || p.apiToken().isBlank())
            throw new IllegalStateException("MARKETAUX_API_TOKEN is not configured");
        try {
            var response = client.get().uri(b -> {
                var u = b.path("/v1/entity/search").queryParam("api_token", p.apiToken()).queryParam("page", page);
                if (search != null && !search.isBlank()) u.queryParam("search", search);
                return u.build();
            }).retrieve().body(MarketauxEntitySearchResponse.class);
            if (response == null || response.data() == null)
                throw new IllegalStateException("Malformed Marketaux entity search response");
            return response.data();
        } catch (RestClientResponseException e) {
            throw new IllegalStateException("Marketaux entity search returned HTTP status " + e.getStatusCode().value());
        } catch (org.springframework.web.client.ResourceAccessException e) {
            throw new IllegalStateException("Marketaux entity search network request failed");
        }
    }

    private long retryDelay(RestClientResponseException ex, int attempt) {
        String retry = ex.getResponseHeaders() == null ? null : ex.getResponseHeaders().getFirst("Retry-After");
        if (retry != null) try {
            return Math.max(0, Math.min(60_000, Long.parseLong(retry) * 1000));
        } catch (NumberFormatException ignored) {
        }
        return backoff(attempt);
    }

    private long backoff(int attempt) {
        return Math.min(30_000, p.retry().baseDelayMs() * (1L << Math.min(attempt - 1, 10)));
    }

    private void pause(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted during Marketaux retry", e);
        }
    }
}
