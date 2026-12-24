package com.markews.data_ingestion.marketnews.controller;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.marketnews.config.NewsDataProperties;
import com.markews.data_ingestion.marketnews.dto.NewsDataNewsResponse;
import com.markews.data_ingestion.marketnews.service.NewsDataNewsService;
import com.markews.data_ingestion.marketnews.service.NewsDataQuotaService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Instant;
import java.util.Map;
import java.util.LinkedHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "NewsData.io Provider", description = "Direct NewsData.io queries, manual ingestion, quota, and connectivity diagnostics.")
@RestController
@RequestMapping("/api/market-news/providers/newsdata")
public class NewsDataController {
    private final NewsDataNewsService service;
    private final NewsDataQuotaService quota;
    private final NewsDataProperties properties;
    public NewsDataController(NewsDataNewsService service, NewsDataQuotaService quota, NewsDataProperties properties) { this.service = service; this.quota = quota; this.properties = properties; }
    @Operation(summary = "Get NewsData.io ingestion status",
        description = "Reports configuration, connection state, last success or failure, article counters and whether "
                + "ingestion is running.")
    @ApiResponse(responseCode = "200", description = "Current provider status and cumulative ingestion counters.")
    @GetMapping("/status")
    public NewsDataNewsService.Status status() { return service.status(); }
    @Operation(summary = "Run NewsData.io ingestion",
        description = "Runs the configured rotating market and crypto searches within the daily budget, normalizes "
                + "results, and writes deduplicated articles to storage. If ingestion is already running or has "
                + "halted, returns the current status.")
    @ApiResponse(responseCode = "200", description = "Provider status after the ingestion request.")
    @ApiResponse(responseCode = "503", description = "The ingestion cycle failed or the provider is disabled.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @PostMapping("/ingest")
    public NewsDataNewsService.Status ingest() { try { return service.ingest(); } catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "NewsData.io ingestion failed", e); } }
    @Operation(summary = "Get NewsData.io quota usage",
        description = "Returns tracked API calls, estimated credits used, the configured daily budget, and the reset time. "
                + "remainingCredits can be the string unknown.")
    @ApiResponse(responseCode = "200", description = "Usage and credit budget for the current quota window.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = QuotaResponse.class)))
    @GetMapping("/quota")
    public Object quota() { var q = quota.current(); return Map.of("dailyApiCalls", q.calls(), "successfulApiCalls", q.successfulCalls(), "failedApiCalls", q.failedCalls(), "estimatedCreditsConsumed", q.estimatedCredits(), "remainingCredits", q.remainingCredits() == null ? "unknown" : q.remainingCredits(), "configuredDailyBudget", quota.budget(), "quotaResetTime", q.resetAt()); }
    @Operation(summary = "Check NewsData.io connectivity",
        description = "Performs a size-one latest-news request. A cache miss can consume provider credits. A successful "
                + "request returns connected=true.")
    @ApiResponse(responseCode = "200", description = "Connectivity check succeeded.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = ConnectivityResponse.class),
                    examples = @ExampleObject(value = "{\"connected\":true}")))
    @ApiResponse(responseCode = "503", description = "The provider is disabled, the daily budget is exhausted, or the provider request failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/test")
    public Object test() { try { return Map.of("connected", service.test()); } catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "NewsData.io connectivity test failed", e); } }
    @Operation(summary = "Fetch latest news from NewsData.io",
        description = "Queries provider latest news with optional country, language, search, category and domain filters. "
                + "These results are returned directly. Matching requests can use a short-lived cache. The request can "
                + "consume provider credits.")
    @ApiResponse(responseCode = "200", description = "Provider result status, article list, totalResults and nextPage cursor when available.")
    @ApiResponse(responseCode = "400", description = "Query filters conflict or exceed their allowed length, timeframe or page size.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The provider is disabled, the daily budget is exhausted, or the provider request failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/latest")
    public NewsDataNewsResponse latest(
            @Parameter(description = "NewsData.io country code filter. Defaults to the configured country (in by default).", example = "in")
            @RequestParam(required = false) String country,
            @Parameter(description = "NewsData.io language code filter. Defaults to the configured language (en by default).", example = "en")
            @RequestParam(required = false) String language,
            @Parameter(description = "Category filter. Use either category or excludecategory.", example = "business")
            @RequestParam(required = false) String category,
            @Parameter(description = "Search query, up to 512 characters. Use either q or qInTitle.", example = "interest rates",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String q,
            @Parameter(description = "Title-only search query, up to 512 characters. Use either qInTitle or q.",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String qInTitle,
            @Parameter(description = "Filter by source domain. The value is forwarded as domainurl.", example = "example.com")
            @RequestParam(required = false) String domain,
            @Parameter(description = "Lookback in hours (1 to 48), or minutes with an m suffix (1m to 2880m).", example = "30m")
            @RequestParam(required = false) String timeframe,
            @Parameter(description = "Page size expressed as an integer from 1 to the configured maximum, capped at 10.", example = "\"5\"")
            @RequestParam(required = false) String size,
            @Parameter(description = "Opaque pagination token. Pass the nextPage value from the previous response.")
            @RequestParam(required = false) String page,
            @Parameter(description = "Categories to exclude. Use either excludecategory or category.")
            @RequestParam(required = false) String excludecategory) {
        Map<String,String> f = new LinkedHashMap<>(); put(f,"country",country); put(f,"language",language); put(f,"category",category); put(f,"q",q); put(f,"qInTitle",qInTitle); put(f,"domainurl",domain); put(f,"timeframe",timeframe); put(f,"size",size); put(f,"page",page); put(f,"excludecategory",excludecategory);
        try { return service.fetchLatest(f); } catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); } catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "NewsData.io latest request failed", e); }
    }
    @Operation(summary = "Fetch market news from NewsData.io",
        description = "Queries the provider market feed with optional symbol, sentiment, date and text filters. Filter "
                + "availability can depend on the provider plan. Matching requests can use a short-lived cache. The "
                + "request can consume provider credits.")
    @ApiResponse(responseCode = "200", description = "Provider result status, article list, totalResults and nextPage cursor when available.")
    @ApiResponse(responseCode = "400", description = "Query filters conflict or exceed their allowed length, timeframe or page size.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The provider is disabled, the daily budget is exhausted, or the provider request failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/market")
    public NewsDataNewsResponse market(
            @Parameter(description = "NewsData.io country code filter. Defaults to the configured country (in by default).", example = "in")
            @RequestParam(required = false) String country,
            @Parameter(description = "NewsData.io language code filter. Defaults to the configured language (en by default).", example = "en")
            @RequestParam(required = false) String language,
            @Parameter(description = "Search query, up to 512 characters. Use either q or qInTitle.", example = "interest rates",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String q,
            @Parameter(description = "Title-only search query, up to 512 characters. Use either qInTitle or q.",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String qInTitle,
            @Parameter(description = "Lookback in hours (1 to 48), or minutes with an m suffix (1m to 2880m).", example = "30m")
            @RequestParam(required = false) String timeframe,
            @Parameter(description = "Provider start date in YYYY-MM-DD format. Availability depends on the provider plan.")
            @RequestParam(required = false) String from_date,
            @Parameter(description = "Provider end date in YYYY-MM-DD format. Availability depends on the provider plan.")
            @RequestParam(required = false) String to_date,
            @Parameter(description = "Page size expressed as an integer from 1 to the configured maximum, capped at 10.", example = "\"5\"")
            @RequestParam(required = false) String size,
            @Parameter(description = "Opaque pagination token. Pass the nextPage value from the previous response.")
            @RequestParam(required = false) String page,
            @Parameter(description = "Provider sentiment filter.", example = "positive")
            @RequestParam(required = false) String sentiment,
            @Parameter(description = "Provider market symbol filter.", example = "AAPL")
            @RequestParam(required = false) String symbol) {
        Map<String,String> f = new LinkedHashMap<>(); put(f,"country",country); put(f,"language",language); put(f,"q",q); put(f,"qInTitle",qInTitle); put(f,"timeframe",timeframe); put(f,"from_date",from_date); put(f,"to_date",to_date); put(f,"size",size); put(f,"page",page); put(f,"sentiment",sentiment); put(f,"symbol",symbol);
        try { return service.fetchMarket(f); } catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); } catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "NewsData.io market request failed", e); }
    }
    @Operation(summary = "Fetch crypto news from NewsData.io",
        description = "Queries the provider crypto feed with optional coin, date and text filters. Filter availability can "
                + "depend on the provider plan. Matching requests can use a short-lived cache. The request can consume "
                + "provider credits.")
    @ApiResponse(responseCode = "200", description = "Provider result status, article list, totalResults and nextPage cursor when available.")
    @ApiResponse(responseCode = "400", description = "Query filters conflict or exceed their allowed length, timeframe or page size.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The provider is disabled, the daily budget is exhausted, or the provider request failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/crypto")
    public NewsDataNewsResponse crypto(
            @Parameter(description = "NewsData.io language code filter. Defaults to the configured language (en by default).", example = "en")
            @RequestParam(required = false) String language,
            @Parameter(description = "Search query, up to 512 characters. Use either q or qInTitle.", example = "interest rates",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String q,
            @Parameter(description = "Title-only search query, up to 512 characters. Use either qInTitle or q.",
                       schema = @Schema(maxLength = 512))
            @RequestParam(required = false) String qInTitle,
            @Parameter(description = "Provider cryptocurrency filter.", example = "btc")
            @RequestParam(required = false) String coin,
            @Parameter(description = "Lookback in hours (1 to 48), or minutes with an m suffix (1m to 2880m).", example = "30m")
            @RequestParam(required = false) String timeframe,
            @Parameter(description = "Provider start date in YYYY-MM-DD format. Availability depends on the provider plan.")
            @RequestParam(required = false) String from_date,
            @Parameter(description = "Provider end date in YYYY-MM-DD format. Availability depends on the provider plan.")
            @RequestParam(required = false) String to_date,
            @Parameter(description = "Page size expressed as an integer from 1 to the configured maximum, capped at 10.", example = "\"5\"")
            @RequestParam(required = false) String size,
            @Parameter(description = "Opaque pagination token. Pass the nextPage value from the previous response.")
            @RequestParam(required = false) String page) {
        Map<String,String> f = new LinkedHashMap<>(); put(f,"language",language); put(f,"q",q); put(f,"qInTitle",qInTitle); put(f,"coin",coin); put(f,"timeframe",timeframe); put(f,"from_date",from_date); put(f,"to_date",to_date); put(f,"size",size); put(f,"page",page);
        try { return service.fetchCrypto(f); } catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); } catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "NewsData.io crypto request failed", e); }
    }
    // OpenAPI shapes for the map-based responses.
    private record QuotaResponse(long dailyApiCalls, long successfulApiCalls, long failedApiCalls,
                                 long estimatedCreditsConsumed,
                                 @Schema(oneOf = {Long.class, String.class}, description = "Remaining credit count, or the string unknown.")
                                 Object remainingCredits, long configuredDailyBudget, Instant quotaResetTime) {}

    private record ConnectivityResponse(boolean connected) {}

    private void put(Map<String,String> map, String key, String value) { if (value != null && !value.isBlank()) map.put(key, value); }
}
