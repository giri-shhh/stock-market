package com.markews.data_ingestion.marketnews.controller;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.dto.WhatsAppResponses;
import com.markews.data_ingestion.marketnews.model.*;
import com.markews.data_ingestion.marketnews.config.MarketauxProperties;
import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;
import com.markews.data_ingestion.marketnews.service.*;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.ArraySchema;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.springframework.http.HttpStatus;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "Market News", description = "Stored articles, search, provider availability, and manual Marketaux ingestion.")
@RestController
@Validated
@RequestMapping("/api/market-news")
public class MarketNewsController {
    private final MarketNewsQueryService query;
    private final MarketNewsRepository repo;
    private final MarketNewsIngestionService ingestion;
    private final com.markews.data_ingestion.marketnews.service.NewsDataNewsService newsData;
    private final MarketauxProperties marketauxProperties;

    public MarketNewsController(MarketNewsQueryService query, MarketNewsRepository repo, MarketNewsIngestionService ingestion, com.markews.data_ingestion.marketnews.service.NewsDataNewsService newsData, MarketauxProperties marketauxProperties) {
        this.query = query;
        this.repo = repo;
        this.ingestion = ingestion;
        this.newsData = newsData;
        this.marketauxProperties = marketauxProperties;
    }

    @Operation(summary = "List market news providers",
        description = "Lists the supported providers, MARKETAUX and NEWSDATA, and whether each is enabled in the service "
                + "configuration.")
    @ApiResponse(responseCode = "200", description = "Provider configuration flags.",
            content = @Content(mediaType = "application/json", array = @ArraySchema(schema = @Schema(implementation = Provider.class))))
    @GetMapping("/providers")
    public Object providers() { return List.of(java.util.Map.of("provider", "MARKETAUX", "enabled", marketauxProperties.enabled()), java.util.Map.of("provider", "NEWSDATA", "enabled", newsData.status().enabled())); }

    @Operation(summary = "List latest stored market news",
        description = "Reads stored articles across providers, newest publication first. Optional filters combine with "
                + "AND. Time bounds are inclusive and apply to publication time.")
    @ApiResponse(responseCode = "200", description = "Page of stored articles.")
    @ApiResponse(responseCode = "400", description = "Invalid pagination, filter or timestamp, or from is after to.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @GetMapping("/latest")
    public List<MarketNews> latest(
            @Parameter(description = "Zero-based result page.", example = "0")
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @Parameter(description = "Maximum number of articles per page.", example = "5")
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size,
            @Parameter(description = "Exact linked entity symbol, matched after uppercasing.", example = "AAPL")
            @RequestParam(required = false) String symbol,
            @Parameter(description = "Filter by normalized article sentiment.", example = "BULLISH")
            @RequestParam(required = false) NewsSentiment sentiment,
            @Parameter(description = "Filter by normalized news category.")
            @RequestParam(required = false) NewsCategory category,
            @Parameter(description = "Inclusive publication start in ISO 8601 format.", example = "2026-11-24T00:00:00Z")
            @RequestParam(required = false) Instant from,
            @Parameter(description = "Inclusive publication end in ISO 8601 format. Must be on or after from.", example = "2026-11-25T00:00:00Z")
            @RequestParam(required = false) Instant to) {
        validateRange(from, to);
        return query.latest(page, size, symbol, sentiment, category, from, to);
    }

    @Operation(summary = "Get a stored news article",
        description = "Reads a single normalized article by the id field returned by the stored news list and search "
                + "routes. It includes source, provider identifiers and any linked market entities.")
    @ApiResponse(responseCode = "200", description = "Matching stored article.")
    @ApiResponse(responseCode = "404", description = "No article has the supplied ID.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}")
    public MarketNews byId(
            @Parameter(description = "Internal article ID from a stored news response.")
            @PathVariable String id) {
        return repo.byId(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Article not found"));
    }

    @Operation(summary = "List news for a market symbol",
        description = "Returns stored articles whose linked entities contain the exact uppercased market symbol. Results "
                + "are ordered newest publication first.")
    @ApiResponse(responseCode = "200", description = "Page of articles linked to the symbol.")
    @ApiResponse(responseCode = "400", description = "The page must be non-negative and size must be from 1 to 100.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @GetMapping("/symbol/{symbol}")
    public List<MarketNews> bySymbol(
            @Parameter(description = "Exact linked entity symbol, matched after uppercasing.", example = "AAPL")
            @PathVariable String symbol,
            @Parameter(description = "Zero-based result page.", example = "0")
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @Parameter(description = "Maximum number of articles per page.", example = "5")
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size) {
        return repo.bySymbol(symbol, page, size);
    }

    @Operation(summary = "Search stored market news",
        description = "Performs a case-insensitive literal substring search across article titles, descriptions and "
                + "snippets, ordered newest publication first.")
    @ApiResponse(responseCode = "200", description = "Page of matching articles.")
    @ApiResponse(responseCode = "400", description = "Invalid pagination or a missing, blank or overlong keyword.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @GetMapping("/search")
    public List<MarketNews> search(
            @Parameter(description = "Literal text to find in the article, from 1 to 200 characters.", example = "inflation",
                       schema = @Schema(minLength = 1, maxLength = 200))
            @RequestParam String keyword,
            @Parameter(description = "Zero-based result page.", example = "0")
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @Parameter(description = "Maximum number of articles per page.", example = "5")
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size) {
        if (keyword.isBlank() || keyword.length() > 200)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "keyword must contain 1 to 200 characters");
        return repo.search(keyword, page, size);
    }

    @Operation(summary = "Run Marketaux news ingestion",
        description = "Runs a Marketaux ingestion cycle that fetches, normalizes and deduplicates articles into storage. "
                + "If a run is already in progress, returns the latest recorded statistics. Inspect status and "
                + "counters for partial failures.")
    @ApiResponse(responseCode = "200", description = "Marketaux ingestion counters and timestamps.")
    @ApiResponse(responseCode = "503", description = "The Marketaux ingestion cycle failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @PostMapping("/ingest")
    public MarketNewsIngestionService.IngestionStats ingest() {
        try {
            return ingestion.ingestNews();
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "News ingestion failed", e);
        }
    }

    @Operation(summary = "Get stored news statistics",
        description = "Returns article totals and counts by sentiment and category. Today's fetched count uses UTC "
                + "midnight. Ingestion status and timestamps describe the latest Marketaux run.")
    @ApiResponse(responseCode = "200", description = "Storage totals and Marketaux ingestion statistics.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = NewsStats.class)))
    @GetMapping("/stats")
    public Object stats() {
        return query.stats();
    }

    // OpenAPI shapes for the map-based responses.
    private record Provider(String provider, boolean enabled) {}

    private record NewsStats(long totalArticles, long articlesFetchedToday,
                             Map<String, Long> articlesBySentiment, Map<String, Long> articlesByCategory,
                             Instant latestIngestionTimestamp, String latestIngestionStatus,
                             MarketNewsIngestionService.IngestionStats latestIngestion) {}

    private void validateRange(Instant from, Instant to) {
        if (from != null && to != null && from.isAfter(to))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "from must be before or equal to to");
    }
}
