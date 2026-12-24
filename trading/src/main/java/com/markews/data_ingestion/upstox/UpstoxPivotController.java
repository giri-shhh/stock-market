package com.markews.data_ingestion.upstox;

import java.time.LocalDate;
import java.util.Locale;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@Tag(name = "Upstox Markets", description = "Watchlist quotes, intraday candles, stock chart history and the shared market stream.")
@RestController
class UpstoxPivotController {
    private final UpstoxPivotHistory history;

    UpstoxPivotController(UpstoxPivotHistory history) { this.history = history; }

    @Operation(summary = "Get completed source candles for chart pivots",
            description = "Returns ordered NSE pivot periods, completed native OHLC when available, and recent session bounds in epoch milliseconds.")
    @ApiResponse(responseCode = "200", description = "Pivot periods and recent NSE cash sessions.")
    @ApiResponse(responseCode = "400", description = "The pivot interval or chart session is invalid.")
    @ApiResponse(responseCode = "404", description = "The instrument is outside the Overview chart catalog.")
    @GetMapping("/api/v1/market/upstox/pivot-history")
    ResponseEntity<UpstoxPivotHistory.History> source(
            @Parameter(description = "Configured NSE index ID or NSE equity listing ID.", example = "nifty-50")
            @RequestParam String instrument,
            @Parameter(description = "Native pivot interval, daily, weekly, or monthly.", example = "daily")
            @RequestParam String interval,
            @Parameter(description = "Latest trading session displayed by the chart.", example = "2026-12-04")
            @RequestParam LocalDate session) {
        UpstoxPivotHistory.Periodicity periodicity;
        try { periodicity = UpstoxPivotHistory.Periodicity.valueOf(interval.toUpperCase(Locale.ROOT)); }
        catch (IllegalArgumentException invalid) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unknown pivot interval"); }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(history.load(instrument, periodicity, session));
    }
}
