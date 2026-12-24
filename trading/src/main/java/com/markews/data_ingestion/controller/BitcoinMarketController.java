package com.markews.data_ingestion.controller;

import com.markews.data_ingestion.domain.*;
import com.markews.data_ingestion.dto.*;
import com.markews.data_ingestion.persistence.MarketTradeDocument;
import com.markews.data_ingestion.service.*;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

import java.util.List;
import java.time.Instant;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "CoinDCX Bitcoin", description = "Bitcoin quotes, trades, candle history, storage diagnostics and live updates.")
@RestController
@Validated
@RequestMapping("/api/v1/market/btc")
public class BitcoinMarketController {
    private final BitcoinMarketService service;
    private final BitcoinMarketCache cache;
    private final BitcoinMarketStreamService stream;
    private final MarketStorageService storage;

    public BitcoinMarketController(BitcoinMarketService service, BitcoinMarketCache cache, BitcoinMarketStreamService stream, MarketStorageService storage) {
        this.service = service;
        this.cache = cache;
        this.stream = stream;
        this.storage = storage;
    }

    @Operation(summary = "Get the Bitcoin quote",
        description = "Returns the latest Bitcoin price, available 24-hour statistics and exchange timestamps. The service "
                + "can use a cached quote when the provider refresh fails.")
    @ApiResponse(responseCode = "200", description = "Latest available Bitcoin quote.")
    @ApiResponse(responseCode = "503", description = "CoinDCX data is temporarily unavailable and no fallback could satisfy the request.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/quote")
    public BitcoinQuote quote() {
        try {
            return service.quote();
        } catch (RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage(), e);
        }
    }

    @Operation(summary = "List recent Bitcoin trades",
        description = "Reads recent executed trades from storage first, with a live cache or CoinDCX REST fallback. Trades "
                + "include execution price, quantity and time.")
    @ApiResponse(responseCode = "200", description = "Recent Bitcoin trades.")
    @ApiResponse(responseCode = "400", description = "The limit must be an integer from 1 to 100.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @ApiResponse(responseCode = "503", description = "CoinDCX data is temporarily unavailable and no fallback could satisfy the request.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/trades")
    public List<BitcoinTrade> trades(
            @Parameter(description = "Maximum number of records to return.", example = "20",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "20", minimum = "1", maximum = "100"))
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int limit) {
        try {
            return service.trades(limit);
        } catch (RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage(), e);
        }
    }

    @Operation(summary = "List Bitcoin candles",
        description = "Returns open, high, low, close and volume for the configured Bitcoin market. Stored results are "
                + "newest first. If no stored candles are available, page 0 can fall back to the current cache or "
                + "CoinDCX REST. Higher pages return an empty list when storage has no match. Supply optional Unix "
                + "epoch millisecond bounds. The start must precede the end and the requested window can span up to "
                + "366 days.")
    @ApiResponse(responseCode = "200", description = "Candles for the requested page.")
    @ApiResponse(responseCode = "400", description = "Invalid interval, time range, limit, or page.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @ApiResponse(responseCode = "503", description = "CoinDCX data is temporarily unavailable and no fallback could satisfy the request.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/candles")
    public List<BitcoinCandle> candles(
            @Parameter(description = "Configured candle interval. The default service configuration supports 1m, 15m, 1h and 1d.", example = "15m")
            @RequestParam(defaultValue = "1m") String interval,
            @Parameter(description = "Maximum number of records to return.", example = "100",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "100", minimum = "1", maximum = "1000"))
            @RequestParam(defaultValue = "100") @Min(1) @Max(1000) int limit,
            @Parameter(description = "Inclusive lower bound in Unix epoch milliseconds.", example = "1795382400000")
            @RequestParam(required = false) Long startTime,
            @Parameter(description = "Inclusive upper bound in Unix epoch milliseconds.", example = "1795468800000")
            @RequestParam(required = false) Long endTime,
            @Parameter(description = "Zero-based page of results.", example = "0",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "0", minimum = "0", maximum = "10000"))
            @RequestParam(defaultValue = "0") @Min(0) int page) {
        try {
            return service.candles(interval, startTime == null ? null : Instant.ofEpochMilli(startTime), endTime == null ? null : Instant.ofEpochMilli(endTime), limit, page);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage(), e);
        }
    }

    @Operation(summary = "Get Bitcoin candle history",
        description = "Uses the same data and filters as the candles route, with a default page size of 500. Stored "
                + "results are newest first. If no stored candles are available, page 0 can fall back to the current "
                + "cache or CoinDCX REST. Higher pages return an empty list when storage has no match. Supply optional "
                + "Unix epoch millisecond bounds. The start must precede the end and the requested window can span up "
                + "to 366 days.")
    @ApiResponse(responseCode = "200", description = "Historical candles for the requested page.")
    @ApiResponse(responseCode = "400", description = "Invalid interval, time range, limit, or page.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @ApiResponse(responseCode = "503", description = "CoinDCX data is temporarily unavailable and no fallback could satisfy the request.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/history")
    public List<BitcoinCandle> history(
            @Parameter(description = "Configured candle interval. The default service configuration supports 1m, 15m, 1h and 1d.", example = "15m")
            @RequestParam(defaultValue = "1m") String interval,
            @Parameter(description = "Inclusive lower bound in Unix epoch milliseconds.", example = "1795382400000")
            @RequestParam(required = false) Long startTime,
            @Parameter(description = "Inclusive upper bound in Unix epoch milliseconds.", example = "1795468800000")
            @RequestParam(required = false) Long endTime,
            @Parameter(description = "Maximum number of records to return.", example = "500",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "500", minimum = "1", maximum = "1000"))
            @RequestParam(defaultValue = "500") @Min(1) @Max(1000) int limit,
            @Parameter(description = "Zero-based page of results.", example = "0",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "0", minimum = "0", maximum = "10000"))
            @RequestParam(defaultValue = "0") @Min(0) int page) {
        return candles(interval, limit, startTime, endTime, page);
    }

    @Operation(summary = "Get Bitcoin trade history",
        description = "Reads persisted trades newest first, within the storage retention window. Supply optional Unix "
                + "epoch millisecond bounds. The start must precede the end and the requested window can span up to "
                + "366 days.")
    @ApiResponse(responseCode = "200", description = "Persisted trades for the requested page.")
    @ApiResponse(responseCode = "400", description = "Invalid time range, limit, or page.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @ApiResponse(responseCode = "503", description = "Stored market data or its metadata could not be read.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/trades/history")
    public List<MarketTradeDocument> tradeHistory(
            @Parameter(description = "Inclusive lower bound in Unix epoch milliseconds.", example = "1795382400000")
            @RequestParam(required = false) Long startTime,
            @Parameter(description = "Inclusive upper bound in Unix epoch milliseconds.", example = "1795468800000")
            @RequestParam(required = false) Long endTime,
            @Parameter(description = "Maximum number of records to return.", example = "500",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "500", minimum = "1", maximum = "1000"))
            @RequestParam(defaultValue = "500") @Min(1) @Max(1000) int limit,
            @Parameter(description = "Zero-based page of results.", example = "0",
                       schema = @Schema(type = "integer", format = "int32", defaultValue = "0", minimum = "0", maximum = "10000"))
            @RequestParam(defaultValue = "0") @Min(0) int page) {
        try {
            return service.tradeHistory(startTime == null ? null : Instant.ofEpochMilli(startTime), endTime == null ? null : Instant.ofEpochMilli(endTime), limit, page);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Historical trade storage unavailable", e);
        }
    }

    @Operation(summary = "Get Bitcoin storage status",
        description = "Reports MongoDB availability, candle counts and sync state by interval, the latest persisted quote "
                + "time, and the stored trade count.")
    @ApiResponse(responseCode = "200", description = "Storage and sync status for Bitcoin.")
    @ApiResponse(responseCode = "503", description = "Stored market data or its metadata could not be read.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/storage/status")
    public MarketStorageStatus storageStatus() {
        try {
            return storage.status();
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Market storage status unavailable", e);
        }
    }

    @Operation(summary = "Get Bitcoin candle coverage",
        description = "Reports the earliest and latest persisted candle, candle count and coverage classification by "
                + "interval. Coverage is measured against the configured lookback and expected candle density.")
    @ApiResponse(responseCode = "200", description = "Coverage details by interval.")
    @ApiResponse(responseCode = "503", description = "Stored market data or its metadata could not be read.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/history/coverage")
    public MarketHistoryCoverage coverage() {
        try {
            return storage.coverage();
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Market history coverage unavailable", e);
        }
    }

    @Operation(summary = "Get the Bitcoin feed status",
        description = "Reports the CoinDCX connection state, configured symbol and pair, the latest connection and data "
                + "timestamps, and any recorded connection error.")
    @ApiResponse(responseCode = "200", description = "Current in-memory connection status.")
    @GetMapping("/status")
    public MarketConnectionStatus status() {
        return cache.status();
    }

    @Operation(summary = "Stream Bitcoin market events",
        description = "Opens a server-sent event connection. The initial burst includes connection-status, the latest "
                + "quote when available, and cached trades and candles. Subsequent events use connection-status, "
                + "quote, trade and candle with the same shapes as the corresponding REST responses.")
    @ApiResponse(responseCode = "200", description = "SSE connection with named events and JSON payloads.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "event: connection-status\ndata: {\"exchange\":\"CoinDCX\",\"symbol\":\"BTCINR\",\"pair\":\"I-BTC_INR\",\"connectionStatus\":\"DISCONNECTED\"}\n\n")))
    @GetMapping(value = "/stream", produces = "text/event-stream")
    public SseEmitter stream() {
        return stream.subscribe();
    }
}
