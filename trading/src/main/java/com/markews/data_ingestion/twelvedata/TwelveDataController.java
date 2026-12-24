package com.markews.data_ingestion.twelvedata;

import com.markews.data_ingestion.dto.HttpError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@Tag(name = "Twelve Data Watchlist", description = "Cached watchlist quotes and range-based charts from Twelve Data.")
@RestController
@RequestMapping("/api/v1/market/watchlist")
public class TwelveDataController {
    private final TwelveDataMarkets markets;

    TwelveDataController(TwelveDataMarkets markets) {
        this.markets = markets;
    }

    @Operation(summary = "Get the Twelve Data watchlist",
        description = "Returns cached quotes with per-row status and pricing units. The response reports enabled=false "
                + "with an empty row list when the integration is disabled. Enabled rows can have a null quote.")
    @ApiResponse(responseCode = "200", description = "Watchlist availability and latest cached quote rows.")
    @GetMapping
    TwelveDataMarkets.Snapshot snapshot() {
        return markets.snapshot();
    }

    @Operation(summary = "Get Twelve Data watchlist history",
        description = "Returns time-ordered close values for the selected instrument and range. Requests use a local cache "
                + "and share the configured provider credit budgets.")
    @ApiResponse(responseCode = "200", description = "Timestamped close values.")
    @ApiResponse(responseCode = "400", description = "The range parameter is missing or invalid.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The ID does not have a configured Twelve Data symbol.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "No history is available because the provider is disabled, the credit budget is exhausted, or the request failed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/history")
    List<TwelveDataMarkets.Point> history(
            @Parameter(description = "Instrument ID from the watchlist snapshot.", example = "aapl")
            @PathVariable String id,
            @Parameter(description = "Range and candle granularity. DAY uses five-minute bars. WEEK, MONTH and QUARTER use daily bars. YEAR uses weekly bars and ALL uses monthly bars.", example = "DAY")
            @RequestParam TwelveDataMarkets.Range range) {
        return markets.history(id, range);
    }
}
