package com.markews.data_ingestion.upstox;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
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
@Tag(name = "Equity terminal")
@RequestMapping("/api/v1/market/upstox/stocks")
class UpstoxStocksController {
    private final UpstoxStocks stocks;
    private final UpstoxIndices derivatives;
    private final UpstoxScreener screener;

    UpstoxStocksController(UpstoxStocks stocks, UpstoxIndices derivatives, UpstoxScreener screener) {
        this.stocks = stocks;
        this.derivatives = derivatives;
        this.screener = screener;
    }

    @Operation(summary = "List configured equities", description = "Returns listing identity and capabilities from the exchange instrument master.")
    @ApiResponse(responseCode = "200", description = "Configured equity listings.")
    @GetMapping
    ResponseEntity<List<UpstoxStocks.Listing>> directory() {
        return snapshot(stocks.directory());
    }

    @Operation(summary = "Get the searchable equity catalog", description = "Listing metadata for the full stock screener universe, without quotes or pagination.")
    @ApiResponse(responseCode = "200", description = "Searchable equity listings and a flag for incomplete coverage.")
    @GetMapping("/catalog")
    ResponseEntity<UpstoxStocks.SearchCatalog> catalog() {
        return snapshot(stocks.searchCatalog());
    }

    @Operation(summary = "Screen Indian equities", description = "Filters, ranks and groups the full selected universe before returning one page.")
    @ApiResponse(responseCode = "200", description = "Latest page and selection membership. While refreshing, retry shortly. The first load has zero coverage until ready.")
    @ApiResponse(responseCode = "503", description = "No usable screener snapshot after a refresh failure.")
    @ApiResponse(responseCode = "400", description = "Invalid universe, scan, sorting, filters, or pagination.")
    @GetMapping("/screener")
    ResponseEntity<UpstoxScreener.Page> screener(
            @Parameter(description = "Official Nifty membership or all covered listings")
            @RequestParam(name = "universe", defaultValue = "ALL") UpstoxScreener.Universe universe,
            @Parameter(description = "Quick scan applied before pagination")
            @RequestParam(name = "scan", defaultValue = "ALL") UpstoxScreener.Scan scan,
            @Parameter(description = "Group rows by available company classifications")
            @RequestParam(name = "group", defaultValue = "NONE") UpstoxScreener.Group group,
            @Parameter(description = "Override the quick scan's default sorting field")
            @RequestParam(name = "sort", required = false) UpstoxScreener.Sort sort,
            @Parameter(description = "Sort direction, defaulting to the quick scan's direction")
            @RequestParam(name = "direction", required = false) UpstoxScreener.Direction direction,
            @Parameter(description = "Case-insensitive symbol or company search, up to 100 characters")
            @RequestParam(name = "q", defaultValue = "") String search,
            @Parameter(description = "Exact sector label from the available filters")
            @RequestParam(name = "sector", defaultValue = "") String sector,
            @Parameter(description = "Exact market-cap bucket when classification data is available")
            @RequestParam(name = "cap", defaultValue = "") String cap,
            @Parameter(description = "Inclusive minimum last traded price in INR")
            @RequestParam(name = "minPrice", required = false) String minPrice,
            @Parameter(description = "Inclusive maximum last traded price in INR")
            @RequestParam(name = "maxPrice", required = false) String maxPrice,
            @Parameter(description = "Inclusive minimum session volume in shares")
            @RequestParam(name = "minVolume", required = false) String minVolume,
            @Parameter(description = "Zero-based page index")
            @RequestParam(name = "page", defaultValue = "0") int page,
            @Parameter(description = "Check this listing against the entire filtered result, including other pages", example = "nse-reliance")
            @RequestParam(name = "selectedId", required = false) String selectedId,
            @Parameter(description = "Number of stock rows per page, from 1 through 100")
            @RequestParam(name = "size", defaultValue = "25") int size) {
        return snapshot(screener.screen(new UpstoxScreener.Query(universe, scan, group, sort, direction, search,
                sector, cap, decimal(minPrice), decimal(maxPrice), decimal(minVolume), page, size, selectedId)));
    }

    private static BigDecimal decimal(String value) {
        if (value == null || value.isEmpty()) return null;
        if (!value.matches("[0-9]{1,16}(?:\\.[0-9]{1,8})?")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid numeric screener filter");
        }
        return new BigDecimal(value);
    }

    @Operation(summary = "Get equity listing identity", description = "Resolves a configured equity or an official Nifty constituent.")
    @ApiResponse(responseCode = "200", description = "Stock listing identity and detail capabilities.")
    @ApiResponse(responseCode = "404", description = "The listing ID is unknown.")
    @GetMapping("/{id}/listing")
    ResponseEntity<UpstoxStocks.Listing> listing(@Parameter(description = "Exchange-qualified Market Pulse listing ID", example = "nse-reliance")
            @PathVariable("id") String id) {
        return snapshot(stocks.findListing(id));
    }

    @Operation(summary = "Get a stock quote", description = "Reads the same revisioned Upstox cash quote cache that supplies the heatmap.")
    @ApiResponse(responseCode = "200", description = "Quote snapshot.")
    @GetMapping("/{id}/quote")
    ResponseEntity<UpstoxMarketState.QuoteSnapshot> quote(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.quote(id));
    }

    @Operation(summary = "Stream stock updates", description = "Streams the selected equity quote, chart candles and cash order book.")
    @ApiResponse(responseCode = "200", description = "Stock event stream.")
    @GetMapping(value = "/{id}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<SseEmitter> stream(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .body(stocks.subscribe(id));
    }

    @Operation(summary = "Get one-minute equity candles", description = "Returns candles for the latest chart session, with provisional and revision markers.")
    @ApiResponse(responseCode = "200", description = "Intraday candle snapshot.")
    @GetMapping("/{id}/minute")
    ResponseEntity<UpstoxMarketState.CandleSnapshot> minute(
            @Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id,
            @Parameter(description = "Include earlier minute bars for indicator warm-up.")
            @RequestParam(defaultValue = "false") boolean warmup) {
        return snapshot(warmup ? stocks.minute(id, true) : stocks.minute(id));
    }

    @Operation(summary = "Get daily equity candles", description = "Returns completed daily OHLCV bars.")
    @ApiResponse(responseCode = "200", description = "Daily candles.")
    @GetMapping("/{id}/daily")
    ResponseEntity<List<UpstoxMarketState.Bar>> daily(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.daily(id));
    }

    @Operation(summary = "Get equity session statistics", description = "Returns Upstox session OHLC, volume and trailing-year range when supplied.")
    @ApiResponse(responseCode = "200", description = "Available statistics.")
    @GetMapping("/{id}/stats")
    ResponseEntity<UpstoxStocks.Stats> stats(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.stats(id));
    }

    @Operation(summary = "Get cash equity depth", description = "Returns up to five bid and ask levels with an independent Upstox timestamp.")
    @ApiResponse(responseCode = "200", description = "Available cash order book.")
    @GetMapping("/{id}/depth")
    ResponseEntity<UpstoxStocks.Book> depth(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.depth(id));
    }

    @Operation(summary = "Get equity fundamentals", description = "Returns Upstox ratios by ISIN and NSE closing market cap when available.")
    @ApiResponse(responseCode = "200", description = "Available fundamental metrics.")
    @GetMapping("/{id}/fundamentals")
    ResponseEntity<List<UpstoxStocks.Metric>> fundamentals(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.fundamentals(id));
    }

    @Operation(summary = "Get quarterly financials", description = "Returns consolidated quarterly revenue and net profit in INR crore.")
    @ApiResponse(responseCode = "200", description = "Available financial periods.")
    @GetMapping("/{id}/financials")
    ResponseEntity<List<UpstoxStocks.Quarter>> financials(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.financials(id));
    }

    @Operation(summary = "Get equity corporate actions", description = "Returns company events by ISIN, with effective dates and separate event details.")
    @ApiResponse(responseCode = "200", description = "Available corporate actions.")
    @GetMapping("/{id}/corporate-actions")
    ResponseEntity<List<UpstoxStocks.Action>> corporateActions(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.actions(id));
    }

    @Operation(summary = "Get equity news", description = "Returns company-tagged articles from stored news or the resolved Upstox instrument key.")
    @ApiResponse(responseCode = "200", description = "Available company articles.")
    @GetMapping("/{id}/news")
    ResponseEntity<List<UpstoxStocks.Article>> news(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(stocks.news(id));
    }

    @Operation(summary = "Get stock option expiries", description = "Returns active listed option expiries for an eligible NSE cash underlying.")
    @ApiResponse(responseCode = "200", description = "Active expiries.")
    @GetMapping("/{id}/expiries")
    ResponseEntity<List<LocalDate>> expiries(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(derivatives.expiries(stocks.derivative(id)));
    }

    @Operation(summary = "Get a stock option chain", description = "Returns expiry-specific option quotes, open interest and put-call ratio.")
    @ApiResponse(responseCode = "200", description = "Available chain snapshot.")
    @GetMapping("/{id}/chain")
    ResponseEntity<UpstoxOptionChains.Chain> chain(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id,
            @Parameter(description = "Selected contract expiry in YYYY-MM-DD format") @RequestParam(name = "expiry", required = false) LocalDate expiry) {
        return snapshot(derivatives.chain(stocks.derivative(id), expiry));
    }

    @Operation(summary = "Get stock futures quotes", description = "Returns listed futures for the selected equity underlying.")
    @ApiResponse(responseCode = "200", description = "Available futures quotes.")
    @GetMapping("/{id}/futures")
    ResponseEntity<List<UpstoxIndices.FutureQuote>> futures(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id) {
        return snapshot(derivatives.futures(stocks.derivative(id)));
    }

    @Operation(summary = "Get stock derivative depth", description = "Returns the book for a listed contract belonging to the selected equity.")
    @ApiResponse(responseCode = "200", description = "Available derivative order book.")
    @GetMapping("/{id}/contract-depth")
    ResponseEntity<UpstoxIndices.Depth> contractDepth(@Parameter(description = "Exchange-qualified Market Pulse stock ID", example = "nse-reliance") @PathVariable("id") String id, @Parameter(description = "Derivative instrument key from the selected underlying") @RequestParam("contract") String contract,
            @Parameter(description = "Selected contract expiry in YYYY-MM-DD format") @RequestParam(name = "expiry", required = false) LocalDate expiry) {
        return snapshot(derivatives.depth(stocks.derivative(id), contract, expiry));
    }

    private static <T> ResponseEntity<T> snapshot(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(data);
    }
}
