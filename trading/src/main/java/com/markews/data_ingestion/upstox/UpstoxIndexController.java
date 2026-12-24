package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.dto.HttpError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.headers.Header;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.time.LocalDate;
import java.util.List;

import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Tag(name = "Upstox Indices", description = "Index directory, price history, constituents and index derivatives data.")
@RestController
@RequestMapping("/api/v1/market/upstox/indices")
class UpstoxIndexController {
    private final UpstoxIndices indices;

    UpstoxIndexController(UpstoxIndices indices) {
        this.indices = indices;
    }

    @Operation(summary = "List configured Upstox indices",
        description = "Returns Indian and global indices with display labels, exchange, available tabs, and a "
                + "sharedCandles flag for indices served by the shared intraday route.")
    @ApiResponse(responseCode = "200", description = "Directory of configured indices.")
    @GetMapping
    ResponseEntity<List<UpstoxIndices.Index>> directory() {
        return snapshot(indices.directory());
    }

    @Operation(summary = "Get an index session summary",
        description = "Returns the tracked index session date, open, high, low and 52-week bounds when available. The "
                + "timestamp is Unix epoch milliseconds. An unavailable summary can have an empty response body.")
    @ApiResponse(responseCode = "200", description = "Latest available index summary.")
    @ApiResponse(responseCode = "404", description = "The requested index ID is outside the configured directory.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/summary")
    ResponseEntity<UpstoxIndices.Summary> summary(
            @Parameter(description = "Index ID from the Upstox index directory.", example = "bank-nifty")
            @PathVariable String id) {
        return snapshot(indices.summary(id));
    }

    @Operation(summary = "Get daily index bars",
        description = "Returns daily OHLC bars in ascending order by start time (Unix epoch milliseconds). If no provider "
                + "or cached data is available, the result can be empty.")
    @ApiResponse(responseCode = "200", description = "Available daily bars.")
    @ApiResponse(responseCode = "404", description = "The requested index ID is outside the configured directory.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/daily")
    ResponseEntity<List<UpstoxMarketState.Bar>> daily(
            @Parameter(description = "Index ID from the Upstox index directory.", example = "bank-nifty")
            @PathVariable String id,
            @Parameter(description = "Exclusive IST date (YYYY-MM-DD) for an earlier page of daily candles.")
            @RequestParam(required = false) LocalDate before) {
        return snapshot(before == null ? indices.daily(id) : indices.historyBefore(id, before, true));
    }

    @Operation(summary = "Get intraday index bars",
        description = "Returns one-minute OHLC bars for the latest available session or the 28 calendar days before "
                + "the supplied IST date. Use the shared Upstox candle route for the latest sharedCandles session.")
    @ApiResponse(responseCode = "200", description = "Available intraday bars.")
    @ApiResponse(responseCode = "404", description = "Unknown index or an index served by the shared candles route.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/minute")
    ResponseEntity<List<UpstoxMarketState.Bar>> minute(
            @Parameter(description = "Index ID from the Upstox index directory.", example = "bank-nifty")
            @PathVariable String id,
            @Parameter(description = "Exclusive IST date (YYYY-MM-DD) for an earlier page of minute candles.")
            @RequestParam(required = false) LocalDate before) {
        return snapshot(before == null ? indices.minute(id) : indices.historyBefore(id, before, false));
    }

    @Operation(summary = "List index constituents",
        description = "Returns the constituent roster ordered by symbol, with sector and available quotes. A "
                + "constituent can have a null quote while its price is unavailable.")
    @ApiResponse(responseCode = "200", description = "Constituents and available quotes.")
    @ApiResponse(responseCode = "404", description = "The index does not support this resource.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/constituents")
    ResponseEntity<List<UpstoxIndices.Constituent>> constituents(
            @Parameter(description = "Configured index ID.", example = "nifty-50")
            @PathVariable String id) {
        return snapshot(indices.constituents(id));
    }

    @Operation(summary = "Get cached index daily constituent closes",
        description = "Returns NSE cash-market closing prices keyed by instrument, with a loading flag during archive refresh.")
    @ApiResponse(responseCode = "200", description = "Available daily constituent closes and archive loading status.")
    @ApiResponse(responseCode = "404", description = "The index does not support this resource.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/constituent-history")
    ResponseEntity<UpstoxIndices.ConstituentHistory> constituentHistory(
            @Parameter(description = "Configured index ID.", example = "nifty-50")
            @PathVariable String id) {
        return snapshot(indices.constituentHistory(id));
    }

    @Operation(summary = "Get cumulative index constituent returns between two completed NSE sessions",
            description = "Returns the percentage change from the session before start to the end session for "
                    + "current constituents with both closes. Missing prices or sessions yield omitted returns.")
    @ApiResponse(responseCode = "200", description = "Available returns keyed by instrument, and archive loading status.")
    @ApiResponse(responseCode = "400", description = "Dates are missing, malformed, or in reverse order.")
    @ApiResponse(responseCode = "404", description = "The index does not support this resource.")
    @GetMapping("/{id}/constituent-movement")
    ResponseEntity<UpstoxIndices.ConstituentMovement> constituentMovement(
            @Parameter(description = "Configured index ID.") @PathVariable String id,
            @Parameter(description = "First included NSE trading date (YYYY-MM-DD).") @RequestParam LocalDate start,
            @Parameter(description = "Last included NSE trading date (YYYY-MM-DD).") @RequestParam LocalDate end) {
        return snapshot(indices.constituentMovement(id, start, end));
    }

    @Operation(summary = "List index option expiries",
        description = "Returns listed option expiry dates in ascending order. An expiring contract is eligible until its "
                + "NSE derivatives session closes.")
    @ApiResponse(responseCode = "200", description = "Available expiry dates as YYYY-MM-DD strings.")
    @ApiResponse(responseCode = "404", description = "This endpoint is only available for a configured option underlying.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The Upstox contract catalog is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/expiries")
    ResponseEntity<List<LocalDate>> expiries(
            @Parameter(description = "Index ID. This endpoint supports Nifty 50 and Bank Nifty.", example = "nifty-50",
                       schema = @Schema(allowableValues = {"nifty-50", "bank-nifty"}))
            @PathVariable String id) {
        return snapshot(indices.expiries(id));
    }

    @Operation(summary = "Get an index option chain",
        description = "Returns a strike-ordered snapshot with call and put prices, open interest, implied volatility and "
                + "Greeks. It includes coverage, put-call ratio, trend and staleness metadata. Omit expiry to use the "
                + "nearest active expiry. asOf is the upstream timestamp when available, and fetchedAt is when this "
                + "service fetched the snapshot. Both are Unix epoch milliseconds. An empty active-expiry catalog "
                + "returns HTTP 204.")
    @ApiResponse(responseCode = "200", description = "Option chain for the selected expiry.")
    @ApiResponse(responseCode = "204", description = "The catalog contains no active expiries.", content = @Content)
    @ApiResponse(responseCode = "400", description = "The supplied expiry is not an ISO date.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The index is unsupported or the expiry has no active listed contracts.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The contract catalog or an initial chain snapshot is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/chain")
    ResponseEntity<UpstoxOptionChains.Chain> chain(
            @Parameter(description = "Index ID. This endpoint supports Nifty 50 and Bank Nifty.", example = "nifty-50",
                       schema = @Schema(allowableValues = {"nifty-50", "bank-nifty"}))
            @PathVariable String id,
            @Parameter(description = "Listed option expiry in YYYY-MM-DD format. Omit to select the nearest active expiry.", example = "2026-12-01")
            @RequestParam(required = false) LocalDate expiry) {
        var chain = indices.chain(id, expiry);
        return chain == null ? ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build() : snapshot(chain);
    }

    @GetMapping("/{id}/option-candles")
    @Operation(summary = "Get index option candles", description = "Returns one-minute candles for the requested "
            + "Upstox option contract and its exact expiry over an inclusive IST date range.")
    @ApiResponse(responseCode = "200", description = "Available option candles for the requested contract and date window.")
    ResponseEntity<UpstoxIndices.OptionHistory> optionCandles(
            @Parameter(description = "Index identifier from the index catalog.") @PathVariable String id,
            @Parameter(description = "Upstox option instrument key.") @RequestParam String contract,
            @Parameter(description = "The contract's expiry date.") @RequestParam LocalDate expiry,
            @Parameter(description = "First IST date in the requested window.") @RequestParam LocalDate from,
            @Parameter(description = "Last IST date in the requested window.") @RequestParam LocalDate through) {
        return snapshot(indices.optionHistory(id, contract, expiry, from, through));
    }

    @Operation(summary = "Stream index option prices",
        description = "Sends chain-prices events for a listed expiry. Each event gives the stream generation, status, "
                + "and contract prices with source timestamps and revisions.")
    @ApiResponse(responseCode = "200", description = "Named chain-prices events with JSON payloads.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")),
            headers = @Header(name = "X-Accel-Buffering", description = "Disables proxy buffering for the price stream.",
                    schema = @Schema(type = "string", example = "no")))
    @ApiResponse(responseCode = "404", description = "The index is unsupported or the expiry has no active listed contracts.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping(path = "/{id}/chain/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> chainStream(
            @Parameter(description = "Index ID. This endpoint supports Nifty 50 and Bank Nifty.", example = "nifty-50") @PathVariable String id,
            @Parameter(description = "Listed option expiry in YYYY-MM-DD format.", example = "2026-12-08")
            @RequestParam LocalDate expiry) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(indices.subscribeOptions(id, expiry));
    }

    @Operation(summary = "List index futures quotes",
        description = "Returns current listed futures with contract keys, expiries, last prices, changes, open interest "
                + "and timestamps when available. The contract key can be used in a depth request.")
    @ApiResponse(responseCode = "200", description = "Current futures and available quote fields.")
    @ApiResponse(responseCode = "404", description = "The index does not support this resource.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/futures")
    ResponseEntity<List<UpstoxIndices.FutureQuote>> futures(
            @Parameter(description = "Configured index ID.", example = "nifty-50")
            @PathVariable String id) {
        return snapshot(indices.futures(id));
    }

    @Operation(summary = "Get index derivative order-book depth",
        description = "Returns available bids and asks with prices and quantities for a listed contract. Omit expiry for a "
                + "futures key. Include the expiry for an option key. The response body can be empty when depth is "
                + "unavailable.")
    @ApiResponse(responseCode = "200", description = "Available order-book snapshot.")
    @ApiResponse(responseCode = "400", description = "The contract parameter is missing or the expiry date is malformed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "404", description = "The index or contract is unsupported, unknown or expired.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "503", description = "The Upstox option contract catalog is unavailable.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping("/{id}/depth")
    ResponseEntity<UpstoxIndices.Depth> depth(
            @Parameter(description = "Configured index ID.", example = "nifty-50")
            @PathVariable String id,
            @Parameter(description = "Exact Upstox instrument key from the chain or futures response. URL-encode the pipe as %7C.", example = "NSE_FO|12345")
            @RequestParam String contract,
            @Parameter(description = "Option expiry in YYYY-MM-DD format. Omit this parameter for a futures contract.", example = "2026-12-01")
            @RequestParam(required = false) LocalDate expiry) {
        return snapshot(indices.depth(id, contract, expiry));
    }

    @Operation(summary = "Stream index futures depth",
            description = "Sends a snapshot and subsequent depth events for one listed futures contract. Quantities "
                    + "are in Upstox instrument units. The stream can retain its last observed book when live data stops.")
    @ApiResponse(responseCode = "200", description = "Named snapshot and depth events with JSON payloads.",
            content = @Content(mediaType = "text/event-stream", schema = @Schema(type = "string")),
            headers = @Header(name = "X-Accel-Buffering", description = "Disables proxy buffering for the depth stream.",
                    schema = @Schema(type = "string", example = "no")))
    @ApiResponse(responseCode = "404", description = "The index or futures contract is unknown or expired.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @GetMapping(path = "/{id}/depth/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> futuresDepthStream(
            @Parameter(description = "The configured index ID.", example = "nifty-50") @PathVariable String id,
            @Parameter(description = "Exact Upstox key from the selected index futures catalog.", example = "NSE_FO|12345")
            @RequestParam String contract) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(indices.subscribeFuturesDepth(id, contract));
    }

    private static <T> ResponseEntity<T> snapshot(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(data);
    }
}
