package com.markews.data_ingestion.delta;

import static com.markews.data_ingestion.delta.DeltaMarketData.*;

import java.time.Instant;
import java.util.Locale;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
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

@RestController
@RequestMapping("/api/v1/market/delta/{underlying}")
@Tag(name = "Delta India", description = "Public cryptocurrency option chains, futures quotes and futures charts.")
class DeltaController {
    private final DeltaCatalog catalog;
    private final DeltaStream stream;

    DeltaController(DeltaCatalog catalog, DeltaStream stream) {
        this.catalog = catalog;
        this.stream = stream;
    }

    @Operation(summary = "Discover active Delta derivatives", description = "Returns exact option settlement timestamps and futures availability for the selected underlying. The stale flag identifies a cached catalog after a provider failure.")
    @ApiResponse(responseCode = "200", description = "Active derivative availability, including an empty catalog for an unsupported underlying.")
    @ApiResponse(responseCode = "503", description = "Delta catalog is unavailable without a cached response.")
    @GetMapping("/catalog")
    ResponseEntity<Catalog> catalog(@Parameter(description = "Delta underlying asset symbol.", example = "BTC")
                                    @PathVariable("underlying") String underlying) {
        var asset = asset(underlying);
        try {
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(catalog.listing(asset, Instant.now()).catalog());
        } catch (IllegalStateException unavailable) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Delta product catalog unavailable");
        }
    }

    @Operation(summary = "Stream a Delta option chain", description = "Starts with the listed contracts and available REST quotes. Named snapshot events carry updates for the requested settlement instant, including a status and update time.")
    @ApiResponse(responseCode = "200", description = "Option chain snapshots and heartbeat events.",
        content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")))
    @GetMapping(value = "/options/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> options(@Parameter(description = "Delta underlying asset symbol.", example = "BTC")
                                       @PathVariable("underlying") String underlying,
                                       @Parameter(description = "Exact ISO-8601 settlement timestamp from the catalog.")
                                       @RequestParam("expiry") Instant expiry) {
        return subscribe(new Selection(VENUE, asset(underlying), "options", expiry, null, null));
    }

    @Operation(summary = "Stream Delta futures quotes", description = "Starts with perpetuals followed by dated futures in expiry order. Named snapshot events include contract metadata, available quotes, funding and freshness.")
    @ApiResponse(responseCode = "200", description = "Futures quote snapshots and heartbeat events.",
        content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")))
    @GetMapping(value = "/futures/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> futures(@Parameter(description = "Delta underlying asset symbol.", example = "ETH")
                                       @PathVariable("underlying") String underlying) {
        return subscribe(new Selection(VENUE, asset(underlying), "futures", null, null, null));
    }

    @Operation(summary = "Stream traded-price candles for a Delta futures contract", description = "Named snapshot events carry ordered historical candles for the specified product ID and resolution. Named candle events update individual bars. Candle times use Unix milliseconds and exchange update times use Unix microseconds.")
    @ApiResponse(responseCode = "200", description = "Candle snapshots, candle updates and heartbeat events.",
        content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")))
    @GetMapping(value = "/futures/{id}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> chart(@Parameter(description = "Delta underlying asset symbol.", example = "BTC")
                                     @PathVariable("underlying") String underlying,
                                     @Parameter(description = "Exchange product ID from the futures feed.", example = "27")
                                     @PathVariable("id") long id,
                                     @Parameter(description = "Candle resolution. Use 1m, 5m, 15m, 30m or 1d.", example = "5m")
                                     @RequestParam("resolution") String resolution) {
        if (id <= 0 || !DeltaClient.SECONDS.containsKey(resolution)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Delta contract or resolution");
        }
        return subscribe(new Selection(VENUE, asset(underlying), "chart", null, id, resolution));
    }

    private ResponseEntity<SseEmitter> subscribe(Selection selection) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
            .body(stream.subscribe(selection));
    }

    private static String asset(String underlying) {
        if (!underlying.matches("[A-Za-z0-9_-]{1,24}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Delta underlying");
        }
        return underlying.toUpperCase(Locale.ROOT);
    }
}
