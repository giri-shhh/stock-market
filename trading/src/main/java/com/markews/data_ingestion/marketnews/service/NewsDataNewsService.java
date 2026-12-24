package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.client.NewsDataClient;
import com.markews.data_ingestion.marketnews.config.NewsDataProperties;
import com.markews.data_ingestion.marketnews.dto.NewsDataArticleDto;
import com.markews.data_ingestion.marketnews.dto.NewsDataNewsResponse;
import com.markews.data_ingestion.marketnews.mapper.NewsDataNewsMapper;
import com.markews.data_ingestion.marketnews.model.MarketNews;
import com.markews.data_ingestion.marketnews.model.NewsDataProviderState;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.stereotype.Service;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.data.mongodb.core.MongoTemplate;

@Service
public class NewsDataNewsService {
    private record CachedResponse(Instant cachedAt, NewsDataNewsResponse response) {
    }

    private record FetchResult(NewsDataNewsResponse response, boolean apiCalled) {
    }

    @Schema(name = "NewsDataStatus", description = "Provider configuration, connection status and ingestion counters.")
    public record Status(boolean enabled, String connectionStatus, Instant lastSuccessfulFetch, Instant lastFailedFetch,
                         String lastError, long totalArticlesFetched, long totalArticlesInserted, long totalDuplicates,
                         boolean running) {
    }

    private final NewsDataClient client;
    private final NewsDataProperties properties;
    private final NewsDataNewsMapper mapper;
    private final MarketNewsDeduplicationService dedupe;
    private final NewsDataQuotaService quota;
    private final MongoTemplate mongo;
    private final AtomicBoolean running = new AtomicBoolean();
    private final Map<String, CachedResponse> responseCache = new ConcurrentHashMap<>();
    private volatile Instant lastSuccess, lastFailure;
    private volatile String lastError;
    private volatile long fetched, inserted, duplicates;
    private volatile int queryCursor;
    private volatile boolean halted;

    public NewsDataNewsService(NewsDataClient client, NewsDataProperties properties, NewsDataNewsMapper mapper,
                               MarketNewsDeduplicationService dedupe, NewsDataQuotaService quota, MongoTemplate mongo) {
        this.client = client;
        this.properties = properties;
        this.mapper = mapper;
        this.dedupe = dedupe;
        this.quota = quota;
        this.mongo = mongo;
        NewsDataProviderState state = mongo.findById("newsdata", NewsDataProviderState.class);
        if (state != null) {
            lastSuccess = state.lastSuccess();
            lastFailure = state.lastFailure();
            lastError = state.lastError();
            fetched = state.fetched();
            inserted = state.inserted();
            duplicates = state.duplicates();
            queryCursor = state.queryCursor();
            halted = state.halted();
        }
    }

    public Status ingest() {
        if (halted) return status();
        if (!running.compareAndSet(false, true)) return status();
        long cycleFetched = 0, cycleInserted = 0, cycleDuplicates = 0;
        boolean apiCallOccurred = false;
        try {
            if (!properties.enabled()) throw new IllegalStateException("NewsData.io provider is disabled");
            int max = Math.max(1, properties.maxQueriesPerCycle());
            List<String> qs = properties.queries() == null ? List.of() : properties.queries();
            for (int i = 0; i < Math.min(max, qs.size()); i++) {
                if (!quota.canCall()) break;
                String q = qs.get((queryCursor + i) % qs.size());
                String endpoint = isCrypto(q) ? "crypto" : "market";
                LinkedMultiValueMap<String, String> params = baseParams(endpoint);
                params.add("q", q);
                params.add("timeframe", Integer.toString(Math.max(1, Math.min(48, properties.news().lookbackHours()))));
                FetchResult fetchedResult = fetchCached(endpoint, params);
                NewsDataNewsResponse res = fetchedResult.response();
                if (fetchedResult.apiCalled()) {
                    quota.record(true, res.results().size());
                    apiCallOccurred = true;
                }
                for (NewsDataArticleDto article : res.results()) {
                    cycleFetched++;
                    MarketNews n = mapper.map(article, q);
                    if (n == null) continue;
                    if (dedupe.persist(n)) cycleInserted++;
                    else cycleDuplicates++;
                }
            }
            fetched += cycleFetched;
            inserted += cycleInserted;
            duplicates += cycleDuplicates;
            if (!qs.isEmpty()) queryCursor = (queryCursor + Math.min(max, qs.size())) % qs.size();
            if (apiCallOccurred) lastSuccess = Instant.now();
            lastError = null;
            persistState();
        } catch (Exception e) {
            lastFailure = Instant.now();
            lastError = safeError(e);
            String lower = lastError.toLowerCase(Locale.ROOT);
            if (lower.contains("401") || lower.contains("403") || lower.contains("402") || lower.contains("quota exhausted") || lower.contains("credit limit") || lower.contains("reported an api error"))
                halted = true;
            if (!lastError.contains("NEWSDATA_API_KEY")) quota.record(false, 0);
            persistState();
            throw e;
        } finally {
            running.set(false);
        }
        return status();
    }

    public NewsDataNewsResponse fetchLatest(Map<String, String> filters) {
        if (!properties.enabled()) throw new IllegalStateException("NewsData.io provider is disabled");
        if (!quota.canCall()) throw new IllegalStateException("NewsData.io daily credit budget exhausted");
        LinkedMultiValueMap<String, String> p = baseParams("latest");
        if (filters != null) filters.forEach((k, v) -> {
            if (v != null && !v.isBlank() && List.of("country", "language", "category", "q", "qInTitle", "domainurl", "timeframe", "size", "page", "excludecategory").contains(k))
                p.set(k, v);
        });
        String q = p.getFirst("q"), title = p.getFirst("qInTitle");
        if (q != null && title != null) throw new IllegalArgumentException("q and qInTitle cannot be used together");
        if (p.containsKey("category") && p.containsKey("excludecategory"))
            throw new IllegalArgumentException("category and excludecategory cannot be used together");
        if ((q != null && q.length() > 512) || (title != null && title.length() > 512))
            throw new IllegalArgumentException("Search query cannot exceed 512 characters");
        validateTimeframe(p.getFirst("timeframe"));
        validateSize(p);
        try {
            FetchResult result = fetchCached("latest", p);
            if (result.apiCalled()) quota.record(true, result.response().results().size());
            if (result.apiCalled()) {
                lastSuccess = Instant.now();
                persistState();
            }
            return result.response();
        } catch (RuntimeException e) {
            recordDirectFailure(e);
            throw e;
        }
    }

    public boolean test() {
        fetchLatest(Map.of("size", "1"));
        return true;
    }

    public NewsDataNewsResponse fetchMarket(Map<String, String> filters) {
        if (!properties.enabled()) throw new IllegalStateException("NewsData.io provider is disabled");
        if (!quota.canCall()) throw new IllegalStateException("NewsData.io daily credit budget exhausted");
        LinkedMultiValueMap<String, String> p = baseParams("market");
        if (filters != null) filters.forEach((k, v) -> {
            if (v != null && !v.isBlank() && List.of("country", "language", "q", "qInTitle", "timeframe", "from_date", "to_date", "size", "page", "sentiment", "symbol").contains(k))
                p.set(k, v);
        });
        if (p.containsKey("q") && p.containsKey("qInTitle"))
            throw new IllegalArgumentException("q and qInTitle cannot be used together");
        if (p.containsKey("q") && p.getFirst("q").length() > 512 || p.containsKey("qInTitle") && p.getFirst("qInTitle").length() > 512)
            throw new IllegalArgumentException("Search query cannot exceed 512 characters");
        validateTimeframe(p.getFirst("timeframe"));
        validateSize(p);
        try {
            FetchResult result = fetchCached("market", p);
            if (result.apiCalled()) quota.record(true, result.response().results().size());
            if (result.apiCalled()) {
                lastSuccess = Instant.now();
                persistState();
            }
            return result.response();
        } catch (RuntimeException e) {
            recordDirectFailure(e);
            throw e;
        }
    }

    public NewsDataNewsResponse fetchCrypto(Map<String, String> filters) {
        if (!properties.enabled()) throw new IllegalStateException("NewsData.io provider is disabled");
        if (!quota.canCall()) throw new IllegalStateException("NewsData.io daily credit budget exhausted");
        LinkedMultiValueMap<String, String> p = baseParams("crypto");
        if (filters != null) filters.forEach((k, v) -> {
            if (v != null && !v.isBlank() && List.of("language", "q", "qInTitle", "coin", "timeframe", "from_date", "to_date", "size", "page").contains(k))
                p.set(k, v);
        });
        if (p.containsKey("q") && p.containsKey("qInTitle"))
            throw new IllegalArgumentException("q and qInTitle cannot be used together");
        if (p.containsKey("q") && p.getFirst("q").length() > 512 || p.containsKey("qInTitle") && p.getFirst("qInTitle").length() > 512)
            throw new IllegalArgumentException("Search query cannot exceed 512 characters");
        validateTimeframe(p.getFirst("timeframe"));
        validateSize(p);
        try {
            FetchResult result = fetchCached("crypto", p);
            if (result.apiCalled()) quota.record(true, result.response().results().size());
            if (result.apiCalled()) {
                lastSuccess = Instant.now();
                persistState();
            }
            return result.response();
        } catch (RuntimeException e) {
            recordDirectFailure(e);
            throw e;
        }
    }

    private void validateSize(LinkedMultiValueMap<String, String> p) {
        String value = p.getFirst("size");
        if (value == null) return;
        try {
            int n = Integer.parseInt(value);
            if (n < 1 || n > Math.min(10, properties.news().size()))
                throw new IllegalArgumentException("size exceeds configured plan-safe maximum");
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("size must be an integer from 1 to configured maximum");
        }
    }

    private synchronized FetchResult fetchCached(String endpoint, LinkedMultiValueMap<String, String> params) {
        String key = endpoint + "|" + params.toSingleValueMap();
        Instant now = Instant.now();
        CachedResponse cached = responseCache.get(key);
        if (cached != null && cached.cachedAt().plusMillis(Math.max(0, properties.cacheTtlMs())).isAfter(now))
            return new FetchResult(cached.response(), false);
        NewsDataNewsResponse response = client.fetch(endpoint, params);
        responseCache.put(key, new CachedResponse(now, response));
        if (responseCache.size() > 128)
            responseCache.entrySet().removeIf(e -> e.getValue().cachedAt().plusMillis(Math.max(0, properties.cacheTtlMs())).isBefore(now));
        return new FetchResult(response, true);
    }

    private void validateTimeframe(String value) {
        if (value == null) return;
        try {
            String n = value.toLowerCase(Locale.ROOT);
            int amount = Integer.parseInt(n.endsWith("m") ? n.substring(0, n.length() - 1) : n);
            int max = n.endsWith("m") ? 2880 : 48;
            if (amount < 1 || amount > max)
                throw new IllegalArgumentException("timeframe must be 1-48 hours or 1m-2880m");
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("timeframe must be 1-48 hours or 1m-2880m");
        }
    }

    public Status status() {
        return new Status(properties.enabled(), lastSuccess != null ? "CONNECTED" : lastFailure != null ? "ERROR" : "UNKNOWN", lastSuccess, lastFailure, lastError, fetched, inserted, duplicates, running.get());
    }

    private void persistState() {
        mongo.save(new NewsDataProviderState("newsdata", lastSuccess, lastFailure, lastError, fetched, inserted, duplicates, queryCursor, halted));
    }

    private void recordDirectFailure(RuntimeException e) {
        if (properties.apiKey() != null && !properties.apiKey().isBlank()) quota.record(false, 0);
        lastFailure = Instant.now();
        lastError = safeError(e);
        String lower = lastError.toLowerCase(Locale.ROOT);
        if (lower.contains("401") || lower.contains("403") || lower.contains("402") || lower.contains("quota exhausted") || lower.contains("credit limit") || lower.contains("reported an api error"))
            halted = true;
        persistState();
    }

    private LinkedMultiValueMap<String, String> baseParams(String endpoint) {
        LinkedMultiValueMap<String, String> p = new LinkedMultiValueMap<>();
        p.add("language", properties.news().language());
        if (!"crypto".equals(endpoint)) p.add("country", properties.news().country());
        p.add("size", Integer.toString(Math.max(1, Math.min(10, properties.news().size()))));
        return p;
    }

    private boolean isCrypto(String q) {
        String s = q.toLowerCase(Locale.ROOT);
        return s.contains("bitcoin") || s.contains("ethereum") || s.contains("crypto");
    }

    private String safeError(Exception e) {
        String m = e.getMessage();
        return m == null ? e.getClass().getSimpleName() : m.replaceAll("(?i)(apikey=)[^&\\s]+", "$1[redacted]");
    }
}
