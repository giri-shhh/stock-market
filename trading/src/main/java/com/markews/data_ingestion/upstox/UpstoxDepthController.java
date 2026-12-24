package com.markews.data_ingestion.upstox;

import java.time.LocalDate;
import java.util.List;

import com.markews.data_ingestion.upstox.UpstoxIndices.Contract;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springdoc.core.annotations.ParameterObject;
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

@Tag(name = "Upstox Markets")
@RestController
@RequestMapping("/api/v1/market/upstox/order-book")
class UpstoxDepthController {
    private final UpstoxMarkets market;
    private final UpstoxStocks stocks;
    private final UpstoxIndices indices;
    private final UpstoxDepthStore store;

    UpstoxDepthController(UpstoxMarkets market, UpstoxStocks stocks, UpstoxIndices indices, UpstoxDepthStore store) {
        this.market = market;
        this.stocks = stocks;
        this.indices = indices;
        this.store = store;
    }

    record Selection(
            @Parameter(description = "Exchange-qualified cash stock ID or stock derivative underlying.") String stock,
            @Parameter(description = "Index underlying for a listed derivative.") String index,
            @Parameter(description = "Listed option or futures instrument key. Omit the underlying for MCX.") String contract,
            @Parameter(description = "Expiry date for options and MCX futures.") LocalDate expiry) {}

    private Contract resolve(Selection request) {
        var key = request.contract();
        var expiry = request.expiry();
        if (request.stock() != null && request.index() == null) {
            if (key != null) return indices.depthContract(stocks.derivative(request.stock()), key, expiry);
            if (expiry == null) {
                var instrument = stocks.instrument(request.stock());
                return new Contract(instrument.instrumentKey(), request.stock(), "EQ", null, null);
            }
        } else if (request.stock() == null && key != null) {
            if (request.index() != null) return indices.depthContract(request.index(), key, expiry);
            if (expiry != null && key.startsWith("MCX_FO|")) {
                var instrument = market.mcxContract(key, expiry);
                return new Contract(key, instrument.id(), "FUT", expiry, null);
            }
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
    }

    @Operation(summary = "Stream order book depth", description = "Select one equity or listed derivative. "
            + "Sends an initial snapshot and ordered depth events with source timestamps and connection state.")
    @ApiResponse(responseCode = "200", description = "Snapshot and depth server-sent events.")
    @GetMapping(path = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream(@ParameterObject Selection request) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(market.subscribeDepth(resolve(request)));
    }

    @Operation(summary = "Read recorded order book snapshots", description = "Returns up to 6000 observed buckets "
            + "in chronological order using the last resting quantities in each interval.")
    @ApiResponse(responseCode = "200", description = "Timestamped bid and ask levels for one instrument.")
    @GetMapping("/history")
    ResponseEntity<List<UpstoxDepthStore.Sample>> history(
            @ParameterObject Selection request,
            @Parameter(description = "Inclusive start in epoch milliseconds.") @RequestParam long from,
            @Parameter(description = "Inclusive end in epoch milliseconds.") @RequestParam long through,
            @Parameter(description = "Sample interval in seconds.") @RequestParam int seconds) {
        if (from < 0 || through < from || seconds < 1 || seconds > 86400) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        var contract = resolve(request);
        var identity = UpstoxDepthStore.identity(contract.key(), contract.expiry());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(store.history(identity, from, through, seconds));
    }
}
