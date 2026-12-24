package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.dto.HttpError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.headers.Header;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;

import com.markews.data_ingestion.upstox.UpstoxClient.StockPoint;
import com.markews.data_ingestion.upstox.UpstoxClient.StockRange;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "Upstox Markets", description = "Watchlist quotes, intraday candles, stock chart history and the shared market stream.")
@RestController
@RequestMapping("/api/v1/market/upstox")
class UpstoxMarketController {
    private static final Logger LOG = LoggerFactory.getLogger(UpstoxMarketController.class);
    private final UpstoxMarkets market;

    UpstoxMarketController(UpstoxMarkets market) {
        this.market = market;
    }

    @Operation(summary = "Get the Upstox watchlist snapshot",
        description = "Returns a revisioned snapshot for configured indices, FX, equities and commodities. Rows expose "
                + "their price units, delivery and freshness state. Values can be null while a quote is unavailable.")
    @ApiResponse(responseCode = "200", description = "Current quote snapshot.")
    @GetMapping
    ResponseEntity<UpstoxMarketState.QuoteSnapshot> quotes() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(market.quotes());
    }

    @Operation(summary = "Get Nifty 50, USD/INR or WTI intraday candles",
        description = "Returns available one-minute bars for the chart session with start times in Unix epoch "
                + "milliseconds. Bars are ascending and can be provisional until confirmed by provider history. "
                + "For Nifty 50, warmup=true also returns available bars from the preceding 28 calendar days.")
    @ApiResponse(responseCode = "200", description = "Candle snapshot for the requested instrument.")
    @ApiResponse(responseCode = "404", description = "Only the nifty-50, usd-inr and wti candle routes exist.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id:nifty-50|usd-inr|wti}/candles")
    ResponseEntity<UpstoxMarketState.CandleSnapshot> candles(
            @Parameter(description = "Upstox instrument ID for the shared intraday candle cache.", example = "nifty-50",
                       schema = @Schema(allowableValues = {"nifty-50", "usd-inr", "wti"}))
            @PathVariable("id") String id,
            @Parameter(description = "Include earlier Nifty 50 minute bars for indicator warm-up.")
            @RequestParam(defaultValue = "false") boolean warmup) {
        var snapshot = market.candles(id, warmup);
        LOG.debug("Upstox candle API {}: session={}, count={}", id, snapshot.session(), snapshot.candles().size());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(snapshot);
    }

    @Operation(summary = "Get Indian equity chart history",
        description = "Returns timestamped close values for a configured NSE equity. The range selects both lookback and "
                + "granularity. A provider outage can yield cached points or an empty list.")
    @ApiResponse(responseCode = "200", description = "Available chart points ordered by timestamp.")
    @ApiResponse(responseCode = "400", description = "Unsupported stock history range.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The ID does not identify a configured NSE equity.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/stocks/{id}/history")
    ResponseEntity<List<StockPoint>> stockHistory(
            @Parameter(description = "Configured Upstox NSE equity ID from the quote snapshot.", example = "reliance")
            @PathVariable("id") String id,
            @Parameter(description = "Lookback and candle granularity. 1D uses 1-minute, 1W 30-minute, 1M and 3M daily, 1Y weekly, and ALL monthly bars.", example = "1M",
                       schema = @Schema(defaultValue = "1D", allowableValues = {"1D", "1W", "1M", "3M", "1Y", "ALL"}))
            @RequestParam(name = "range", defaultValue = "1D") String range) {
        StockRange selected;
        try {
            selected = StockRange.parse(range);
        } catch (IllegalArgumentException invalid) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, invalid.getMessage());
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(market.stockHistory(id, selected));
    }

    @Operation(summary = "Stream Upstox market updates",
        description = "Starts with a quotes snapshot and configured commodity market-quote-status events. Updates use "
                + "quotes for full snapshots, quote-update for changed quote rows, candles for candle snapshots, and "
                + "MARKET_QUOTE_UPDATED or market-quote-status for commodity quote payloads.")
    @ApiResponse(responseCode = "200", description = "SSE connection with named events and JSON payloads.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "event: quotes\ndata: {\"revision\":0,\"connection\":\"LOADING\",\"freshnessMs\":30000,\"quotes\":[]}\n\n")),
            headers = @Header(name = "X-Accel-Buffering", description = "Disables proxy buffering for this stream.",
                    schema = @Schema(type = "string", example = "no")))
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(market.subscribe());
    }
}
