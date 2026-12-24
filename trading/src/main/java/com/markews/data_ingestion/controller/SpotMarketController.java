package com.markews.data_ingestion.controller;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.domain.SpotMarketSnapshot;
import com.markews.data_ingestion.domain.BitcoinCandle;
import com.markews.data_ingestion.domain.BitcoinTrade;
import com.markews.data_ingestion.dto.MarketHistoryCoverage;
import com.markews.data_ingestion.dto.MarketStorageStatus;
import com.markews.data_ingestion.exception.MarketDataException;
import com.markews.data_ingestion.persistence.MarketTradeDocument;
import com.markews.data_ingestion.service.BitcoinMarketService;
import com.markews.data_ingestion.service.CoinDcxMarketResolver;
import com.markews.data_ingestion.service.MarketStorageService;
import com.markews.data_ingestion.service.SpotMarketService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Stream;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "CoinDCX Spot Markets", description = "Spot market discovery, quote streaming and history for configured pairs.")
@RestController
@RequestMapping("/api/v1/market/spot")
public class SpotMarketController {
    @Schema(name = "CoinDcxSpotMarket", description = "CoinDCX catalog entry and its streaming and history capabilities.")
    public record Market(String symbol, String pair, String asset, String quoteCurrency,
                         boolean tracked, boolean history, boolean primary, Integer pricePrecision,
                         List<String> candleIntervals) {
    }

    private final CoinDcxMarketResolver resolver;
    private final SpotMarketService service;
    private final BitcoinMarketService history;
    private final MarketStorageService storage;

    public SpotMarketController(CoinDcxMarketResolver resolver, SpotMarketService service,
                                BitcoinMarketService history, MarketStorageService storage) {
        this.resolver = resolver;
        this.service = service;
        this.history = history;
        this.storage = storage;
    }

    @Operation(summary = "List CoinDCX spot markets",
        description = "Returns the active spot catalog with tracked markets first. Each entry includes the exchange "
                + "symbol, pair, base and quote currencies, and flags for live tracking, history support and the "
                + "primary Bitcoin market.")
    @ApiResponse(responseCode = "200", description = "Active CoinDCX markets and their capabilities.")
    @ApiResponse(responseCode = "503", description = "The CoinDCX spot catalog could not be resolved.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping
    public List<Market> markets() {
        var catalog = catalog();
        var tracked = Set.copyOf(catalog.tracked());
        var full = Set.copyOf(catalog.fullHistory());
        var intervals = history.candleIntervals();
        var untracked = catalog.markets().stream().filter(market -> !tracked.contains(market));
        return Stream.concat(catalog.tracked().stream(), untracked).map(market -> new Market(market.symbol(), market.pair(),
                market.asset(), market.quoteCurrency(), tracked.contains(market), full.contains(market),
                market.equals(catalog.bitcoin()), market.pricePrecision(),
                tracked.contains(market) ? intervals : List.of())).toList();
    }

    @Operation(summary = "Get a tracked spot quote",
        description = "Returns the current in-memory quote snapshot for the tracked market, with connection state, "
                + "freshness threshold in milliseconds and revision. The quote field can be null before data arrives.")
    @ApiResponse(responseCode = "200", description = "Current snapshot for the requested spot market.")
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a tracked spot market.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The CoinDCX spot catalog could not be resolved.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{identifier}/quote")
    public SpotMarketSnapshot quote(
            @Parameter(description = "Case-insensitive CoinDCX exchange symbol or pair ID. Discover tracked pairs in the spot catalog.", example = "ETHINR")
            @PathVariable String identifier) {
        return service.snapshot(requireTracked(identifier));
    }

    @Operation(summary = "Stream events for one spot market",
        description = "Starts with a quote snapshot and sends quote updates for the requested market. Markets with full "
                + "history enabled can also emit trade and candle events. Each event carries a JSON payload.")
    @ApiResponse(responseCode = "200", description = "SSE connection. Each event has a named event field and a JSON data payload.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "event: quote\ndata: {\"symbol\":\"ETHINR\",\"pair\":\"I-ETH_INR\",\"quoteCurrency\":\"INR\",\"quote\":null,\"connected\":false,\"freshnessMs\":90000,\"revision\":0}\n\n")))
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a tracked spot market.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The CoinDCX spot catalog could not be resolved.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping(value = "/{identifier}/stream", produces = "text/event-stream")
    public SseEmitter stream(
            @Parameter(description = "Case-insensitive CoinDCX exchange symbol or pair ID. Discover tracked pairs in the spot catalog.", example = "ETHINR")
            @PathVariable String identifier) {
        return service.subscribe(requireTracked(identifier));
    }

    @Operation(summary = "Stream quotes for all tracked spot markets",
        description = "Starts with one quote snapshot per tracked market, then sends quote updates as individual events. "
                + "Use the pair or symbol in each payload to identify the market.")
    @ApiResponse(responseCode = "200", description = "SSE connection. Each event has a named event field and a JSON data payload.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "event: quote\ndata: {\"symbol\":\"ETHINR\",\"pair\":\"I-ETH_INR\",\"quoteCurrency\":\"INR\",\"quote\":null,\"connected\":false,\"freshnessMs\":90000,\"revision\":0}\n\n")))
    @ApiResponse(responseCode = "503", description = "The CoinDCX spot catalog could not be resolved.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping(value = "/stream", produces = "text/event-stream")
    public SseEmitter streamTracked() {
        catalog();
        return service.subscribeTracked();
    }

    @Operation(summary = "Get candle history for a spot market",
        description = "Returns open, high, low, close and volume for a tracked market. The candles and history routes "
                + "are aliases. Stored results are newest first. If no stored candles are available, page 0 can fall "
                + "back to the current cache or CoinDCX REST. Higher pages return an empty list when storage has no "
                + "match. Supply optional Unix epoch millisecond bounds. The start must precede the end and the "
                + "requested window can span up to 366 days.")
    @ApiResponse(responseCode = "200", description = "Candles for the requested page.")
    @ApiResponse(responseCode = "400", description = "Invalid interval, time range, limit, or page.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a tracked market.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The spot catalog or historical data is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping({"/{identifier}/history", "/{identifier}/candles"})
    public List<BitcoinCandle> candles(
            @Parameter(description = "Case-insensitive CoinDCX symbol or pair ID. Check the tracked market's candleIntervals in the catalog.", example = "ETHINR")
            @PathVariable String identifier,
            @Parameter(description = "Configured candle interval. The default service configuration supports 1m, 15m, 1h and 1d.", example = "15m")
            @RequestParam(defaultValue = "1m") String interval,
            @Parameter(description = "Inclusive lower bound in Unix epoch milliseconds.", example = "1795382400000")
            @RequestParam(required = false) Long startTime,
            @Parameter(description = "Inclusive upper bound in Unix epoch milliseconds.", example = "1795468800000")
            @RequestParam(required = false) Long endTime,
            @Parameter(description = "Maximum number of records to return.", example = "500",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "500", minimum = "1", maximum = "1000"))
            @RequestParam(defaultValue = "500") int limit,
            @Parameter(description = "Zero-based page of results.", example = "0",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "0", minimum = "0", maximum = "10000"))
            @RequestParam(defaultValue = "0") int page) {
        var market = requireTracked(identifier);
        return historyRead(() -> history.candles(market, interval, instant(startTime), instant(endTime), limit, page));
    }

    @Operation(summary = "List recent trades for a spot market",
        description = "Reads recent executed trades from storage first, with a live cache or CoinDCX REST fallback. Trades "
                + "include execution price, quantity and time.")
    @ApiResponse(responseCode = "200", description = "Recent trades for the requested market.")
    @ApiResponse(responseCode = "400", description = "The limit must be an integer from 1 to 100.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a market with history enabled.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The spot catalog or historical data is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{identifier}/trades")
    public List<BitcoinTrade> trades(
            @Parameter(description = "Case-insensitive CoinDCX symbol or pair ID with history enabled. Check the catalog entry for history=true.", example = "ETHINR")
            @PathVariable String identifier,
            @Parameter(description = "Maximum number of records to return.", example = "20",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "20", minimum = "1", maximum = "100"))
            @RequestParam(defaultValue = "20") int limit) {
        var market = requireFullHistory(identifier);
        return historyRead(() -> {
            if (limit < 1 || limit > 100) throw new IllegalArgumentException("limit must be between 1 and 100");
            return history.trades(market, limit);
        });
    }

    @Operation(summary = "Get trade history for a spot market",
        description = "Reads persisted trades newest first, within the storage retention window. Supply optional Unix "
                + "epoch millisecond bounds. The start must precede the end and the requested window can span up to "
                + "366 days.")
    @ApiResponse(responseCode = "200", description = "Persisted trades for the requested page.")
    @ApiResponse(responseCode = "400", description = "Invalid time range, limit, or page.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a market with history enabled.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The spot catalog or historical data is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{identifier}/trades/history")
    public List<MarketTradeDocument> tradeHistory(
            @Parameter(description = "Case-insensitive CoinDCX symbol or pair ID with history enabled. Check the catalog entry for history=true.", example = "ETHINR")
            @PathVariable String identifier,
            @Parameter(description = "Inclusive lower bound in Unix epoch milliseconds.", example = "1795382400000")
            @RequestParam(required = false) Long startTime,
            @Parameter(description = "Inclusive upper bound in Unix epoch milliseconds.", example = "1795468800000")
            @RequestParam(required = false) Long endTime,
            @Parameter(description = "Maximum number of records to return.", example = "500",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "500", minimum = "1", maximum = "1000"))
            @RequestParam(defaultValue = "500") int limit,
            @Parameter(description = "Zero-based page of results.", example = "0",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "0", minimum = "0", maximum = "10000"))
            @RequestParam(defaultValue = "0") int page) {
        var market = requireFullHistory(identifier);
        return historyRead(() -> history.tradeHistory(market, instant(startTime), instant(endTime), limit, page));
    }

    @Operation(summary = "Get candle coverage for a spot market",
        description = "Reports the earliest and latest persisted candle, candle count and coverage classification by "
                + "interval. Coverage is measured against the configured lookback and expected candle density.")
    @ApiResponse(responseCode = "200", description = "Coverage details by interval.")
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a market with history enabled.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The spot catalog or historical data is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{identifier}/history/coverage")
    public MarketHistoryCoverage coverage(
            @Parameter(description = "Case-insensitive CoinDCX symbol or pair ID with history enabled. Check the catalog entry for history=true.", example = "ETHINR")
            @PathVariable String identifier) {
        var market = requireFullHistory(identifier);
        return historyRead(() -> storage.coverage(market));
    }

    @Operation(summary = "Get storage status for a spot market",
        description = "Reports MongoDB availability, candle counts and sync state by interval, the latest persisted quote "
                + "time, and the stored trade count.")
    @ApiResponse(responseCode = "200", description = "Storage and sync status for the requested market.")
    @ApiResponse(responseCode = "404", description = "The symbol or pair does not identify a market with history enabled.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The spot catalog or historical data is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{identifier}/storage/status")
    public MarketStorageStatus status(
            @Parameter(description = "Case-insensitive CoinDCX symbol or pair ID with history enabled. Check the catalog entry for history=true.", example = "ETHINR")
            @PathVariable String identifier) {
        var market = requireFullHistory(identifier);
        return historyRead(() -> storage.status(market));
    }

    private CoinDcxMarket requireFullHistory(String identifier) {
        var catalog = catalog();
        var market = catalog.findTracked(identifier);
        if (market == null || !catalog.fullHistory().contains(market)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Spot market history is not enabled");
        }
        return market;
    }

    private static Instant instant(Long millis) {
        return millis == null ? null : Instant.ofEpochMilli(millis);
    }

    private static <T> T historyRead(Supplier<T> read) {
        try {
            return read.get();
        } catch (IllegalArgumentException error) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, error.getMessage(), error);
        } catch (RuntimeException error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Spot market history unavailable", error);
        }
    }

    private CoinDcxMarket requireTracked(String identifier) {
        var market = catalog().findTracked(identifier);
        if (market == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Spot market is not tracked");
        return market;
    }

    private CoinDcxMarketResolver.Catalog catalog() {
        try {
            return resolver.catalog();
        } catch (MarketDataException error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Spot market catalog unavailable", error);
        }
    }
}
