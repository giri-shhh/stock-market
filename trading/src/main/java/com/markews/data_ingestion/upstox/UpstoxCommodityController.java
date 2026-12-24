package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.History;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Interval;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Metrics;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Quote;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Range;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Status;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "Upstox Commodities", description = "Brent and other configured commodity prices, history and ingestion diagnostics.")
@RestController
@RequestMapping("/api/v1/market/commodities/{id}")
class UpstoxCommodityController {
    private final UpstoxCommodities commodities;

    UpstoxCommodityController(UpstoxCommodities commodities) {
        this.commodities = commodities;
    }

    @Operation(summary = "Get a commodity quote",
        description = "Returns price, currency, unit, session and freshness state, and source and receipt timestamps. "
                + "Brent is quoted in USD per barrel. A configured commodity can have a null price if data is "
                + "unavailable.")
    @ApiResponse(responseCode = "200", description = "Current commodity quote and freshness.")
    @ApiResponse(responseCode = "404", description = "No commodity is configured for this ID.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping
    ResponseEntity<Quote> quote(
            @Parameter(description = "Configured Upstox commodity ID. The default configuration provides brent.", example = "brent")
            @PathVariable String id) {
        return noStore(commodities.quote(id));
    }

    @Operation(summary = "Get commodity ingestion status",
        description = "Returns the quote alongside provider health, the active ingestion transport, WebSocket "
                + "connectivity, session schedule and storage availability.")
    @ApiResponse(responseCode = "200", description = "Current ingestion status and quote.")
    @ApiResponse(responseCode = "404", description = "No commodity is configured for this ID.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/status")
    ResponseEntity<Status> status(
            @Parameter(description = "Configured Upstox commodity ID. The default configuration provides brent.", example = "brent")
            @PathVariable String id) {
        return noStore(commodities.status(id));
    }

    @Operation(summary = "Get commodity price metrics",
        description = "Returns percentage changes for the session and available one-hour, one-day and seven-day "
                + "comparisons, distances from the session high and low, price direction and calculation time. Metrics "
                + "can be null when input prices are missing.")
    @ApiResponse(responseCode = "200", description = "Available price metrics for the commodity.")
    @ApiResponse(responseCode = "404", description = "No commodity is configured for this ID.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/metrics")
    ResponseEntity<Metrics> metrics(
            @Parameter(description = "Configured Upstox commodity ID. The default configuration provides brent.", example = "brent")
            @PathVariable String id) {
        return noStore(commodities.metrics(id));
    }

    @Operation(summary = "Get commodity candle history",
        description = "Returns candles for the requested interval and lookback window. The window is calculated in "
                + "Asia/Kolkata. Use pending and partial to detect incomplete history while available bars are "
                + "returned.")
    @ApiResponse(responseCode = "200", description = "Available commodity candles and history coverage flags.")
    @ApiResponse(responseCode = "400", description = "Unsupported candle interval or lookback range.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "No commodity is configured for this ID.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/candles")
    ResponseEntity<History> candles(
            @Parameter(description = "Configured Upstox commodity ID. The default configuration provides brent.", example = "brent")
            @PathVariable String id,
            @Parameter(description = "Time bucket for each OHLC candle.", example = "5m",
                       schema = @Schema(defaultValue = "5m", allowableValues = {"1m", "5m", "15m", "30m", "1h", "1d", "1w", "1mo"}))
            @RequestParam(defaultValue = "5m") String interval,
            @Parameter(description = "History window ending on the current IST date. Weekly and monthly bars align to calendar boundaries.", example = "5D",
                       schema = @Schema(defaultValue = "1D", allowableValues = {"1D", "5D", "1M", "3M", "6M", "1Y"}))
            @RequestParam(defaultValue = "1D") String range) {
        Interval selectedInterval;
        Range selectedRange;
        try {
            selectedInterval = Interval.parse(interval);
            selectedRange = Range.parse(range);
        } catch (IllegalArgumentException invalid) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, invalid.getMessage());
        }
        return noStore(commodities.history(id, selectedInterval, selectedRange));
    }

    private static <T> ResponseEntity<T> noStore(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(data);
    }
}
