package com.markews.data_ingestion.upstox;

import java.time.LocalDate;
import java.util.List;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/v1/market/upstox/mcx")
@Tag(name = "MCX Futures", description = "Upstox contract discovery, quotes, candle history and live market data.")
class UpstoxMcxController {
    private final UpstoxMarkets markets;

    UpstoxMcxController(UpstoxMarkets markets) {
        this.markets = markets;
    }

    @GetMapping("/contracts")
    @Operation(summary = "List MCX futures contracts", description = "Lists eligible standard contracts and marks the "
            + "front month under the configured MCX roll rule. Instrument key and expiry identify a contract.")
    @ApiResponse(responseCode = "200", description = "Eligible contracts with INR quote units and tick increments.")
    ResponseEntity<List<UpstoxMcxFutures.Contract>> contracts() {
        return noStore(markets.mcxContracts());
    }

    @GetMapping("/quotes")
    @Operation(summary = "Get MCX futures quotes", description = "Returns available exact-contract quote snapshots "
            + "with previous close, daily change, provider volume, open interest and timestamps.")
    @ApiResponse(responseCode = "200", description = "Available contract quotes and current MCX market state.")
    ResponseEntity<UpstoxMcxFutures.Quotes> quotes() {
        return noStore(markets.mcxQuotes());
    }

    @GetMapping("/history")
    @Operation(summary = "Get MCX futures candles", description = "Returns historical OHLC and volume for one listed "
            + "contract, including available MCX session windows. Partial indicates that intraday recovery failed.")
    @ApiResponse(responseCode = "200", description = "Exact-contract history with Unix millisecond timestamps.")
    ResponseEntity<UpstoxMcxFutures.History> history(
            @Parameter(description = "Upstox instrument key from the catalog.") @RequestParam String instrumentKey,
            @Parameter(description = "Exact expiry date from the catalog.") @RequestParam
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate expiry,
            @Parameter(description = "Use minute for recent minute bars, daily for daily bars, or week for seven calendar days of daily bars.")
            @RequestParam String range) {
        if (!List.of("minute", "daily", "week").contains(range)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported MCX history range.");
        }
        return noStore(markets.mcxHistory(instrumentKey, expiry, range));
    }

    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @Operation(summary = "Stream an MCX futures contract", description = "Sends a quotes event with initial status, "
            + "then mcx-update events with quote, minute and daily candle updates and market status.")
    @ApiResponse(responseCode = "200", description = "Named MCX futures events with JSON payloads.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")))
    ResponseEntity<SseEmitter> stream(
            @Parameter(description = "Upstox instrument key from the catalog.") @RequestParam String instrumentKey,
            @Parameter(description = "Exact expiry date from the catalog.") @RequestParam
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate expiry) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header("X-Accel-Buffering", "no").body(markets.subscribeMcx(instrumentKey, expiry));
    }

    private static <T> ResponseEntity<T> noStore(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(data);
    }
}
