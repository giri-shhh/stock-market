package com.markews.data_ingestion.twelvedata;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/market/forex")
@Tag(name = "Forex", description = "Spot currency pairs and historical prices from Twelve Data.")
class ForexController {
    private final TwelveDataMarkets markets;

    ForexController(TwelveDataMarkets markets) {
        this.markets = markets;
    }

    @GetMapping
    @Operation(summary = "List spot FX pairs and quotes", description = "Returns the configured currency pairs with cached "
            + "daily quote fields and freshness status. An empty list indicates that the provider is disabled.")
    @ApiResponse(responseCode = "200", description = "Spot FX pairs and their latest available quote data.")
    List<TwelveDataMarkets.FxRow> quotes() {
        return markets.forex();
    }

    @GetMapping("/{id}/candles")
    @Operation(summary = "Get a spot FX candle series", description = "Returns provider OHLC candles in time order, "
            + "with interval start and end instants, provider session dates, and volume when reported.")
    @ApiResponse(responseCode = "200", description = "Native candles for the requested spot FX instrument.")
    @ApiResponse(responseCode = "404", description = "The requested pair is outside the configured Forex catalog.")
    @ApiResponse(responseCode = "503", description = "The provider is disabled, rate-limited, or failed to return candles.")
    TwelveDataMarkets.FxHistory candles(
            @Parameter(description = "Canonical pair ID from the Forex catalog, such as usd-jpy.") @PathVariable String id,
            @Parameter(description = "Provider bar interval, such as M15 for 15 minutes or D1 for daily.")
            @RequestParam TwelveDataMarkets.FxInterval interval) {
        return markets.forexHistory(id, interval);
    }
}
