package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.AlpacaStore.*;
import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import java.time.*;
import java.util.*;
import org.bson.Document;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.*;

@Tag(name="US market data")
@RestController
@RequestMapping("/api/v1/market/us")
class UsMarketController {
    private final AlpacaStore store;
    private final AlpacaClient client;
    private final AlpacaHistory history;
    private final AlpacaPrices prices;
    private final AlpacaSubscriptions subscriptions;
    private final AlpacaSocket socket;
    private final UsInstruments instruments;
    private final PortfolioAccess access;

    UsMarketController(AlpacaStore store, AlpacaClient client, AlpacaHistory history, AlpacaPrices prices,
            AlpacaSubscriptions subscriptions, AlpacaSocket socket, UsInstruments instruments, PortfolioAccess access) {
        this.store = store;
        this.client = client;
        this.history = history;
        this.prices = prices;
        this.subscriptions = subscriptions;
        this.socket = socket;
        this.instruments = instruments;
        this.access = access;
    }

    private static void check(boolean valid) {
        if (!valid) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid US market request");
    }

    private static String validate(String symbol) {
        String s = symbol.toUpperCase(Locale.ROOT);
        check(UsInstruments.SYMBOL.matcher(s).matches());
        return s;
    }

    private static List<String> symbols(String symbols) {
        check(symbols.length() <= 1700);
        var list = Arrays.stream(symbols.split(",",-1)).map(UsMarketController::validate).distinct().toList();
        check(list.size() <= 100);
        return list;
    }

    @Operation(summary="Search US instruments", description="Find stored US equities and ETFs by symbol or company name.")
    @ApiResponse(responseCode="200", description="Matching instruments")
    @GetMapping({"/instruments","/instruments/search"})
    Flux<Document> search(@Parameter(description="Name or ticker fragment") @RequestParam(defaultValue="") String q, @Parameter(description="Zero based page") @RequestParam(defaultValue="0") int page,
            @Parameter(description="Results per page") @RequestParam(defaultValue="50") int size) {
        check(q.length() <= 64 && page >= 0 && page <= 1000 && size > 0 && size <= 200);
        return instruments.search(q.trim(),page,size);
    }

    record History(String symbol,String market,String currency,String provider,String feed,String interval,
            String adjustment,String exchangeTimezone,String syncStatus,boolean partial,List<Candle> candles) {}

    @Operation(summary="Read historical bars", description="Return local bars in exchange sessions and queue missing windows. Start times use epoch milliseconds.")
    @ApiResponse(responseCode="200", description="Ordered candles and coverage")
    @GetMapping("/stocks/{symbol}/history")
    Mono<History> history(@Parameter(description="US stock ticker") @PathVariable String symbol, @Parameter(description="Chart interval") @RequestParam String interval, @Parameter(description="Inclusive UTC start") @RequestParam Instant from,
            @Parameter(description="Exclusive UTC end") @RequestParam Instant to, @Parameter(description="Include extended trading hours") @RequestParam(defaultValue="false") boolean extended,
            @Parameter(description="raw or split") @RequestParam(defaultValue="raw") String adjustment) {
        var s = validate(symbol);
        check(MINUTES.containsKey(interval) && Set.of("raw","split").contains(adjustment));
        String frame = base(interval);
        int days = switch (frame) { case "1m" -> 16; case "5m" -> 70; default -> 3700; };
        check(from.isBefore(to) && Duration.between(from,to).compareTo(Duration.ofDays(days)) <= 0
                && !to.isAfter(Instant.now().plusSeconds(86400)) && from.isAfter(Instant.EPOCH));
        var series = store.series(s,frame,adjustment);
        var start = store.market.bucket(from,interval);
        boolean raw = adjustment.equals("raw");
        return store.read(series,start,to).collectMap(Bar::timestamp,b -> b,TreeMap::new)
                .flatMap(bars -> {
                    client.metrics.counter(bars.isEmpty() ? "alpaca.cache.misses" : "alpaca.cache.hits").increment();
                    if (raw && frame.equals("1m")) for (var b : prices.completed(s))
                        if (!b.timestamp().isBefore(start) && b.timestamp().isBefore(to)) bars.put(b.timestamp(),b);
                    Mono<Void> overlay = Mono.empty();
                    if (raw && frame.equals("5m") && to.isAfter(Instant.now().minusSeconds(86400))) {
                        var recent = store.market.bucket(Instant.now().minusSeconds(3600),"5m");
                        if (recent.isBefore(start)) recent = start;
                        var left = recent;
                        overlay = store.read(store.series(s,"1m","raw"),left,to)
                                .collectMap(Bar::timestamp,b -> b,TreeMap::new).doOnNext(minutes -> {
                                    for (var b : prices.completed(s))
                                        if (!b.timestamp().isBefore(left) && b.timestamp().isBefore(to))
                                            minutes.put(b.timestamp(),b);
                                    var grouped = new TreeMap<Instant,Bar>();
                                    for (var b : minutes.values()) grouped.merge(store.market.bucket(b.timestamp(),"5m"),b,Bar::merge);
                                    grouped.forEach((time,bar) -> {
                                        if (!bars.containsKey(time) || minutes.containsKey(time) && minutes.containsKey(time.plusSeconds(240)))
                                            bars.put(time,bar);
                                    });
                                }).then();
                    }
                    return overlay.then(history.status(series,start,to)).map(state ->
                            new History(s,"US","USD","ALPACA",series.feed(),interval,adjustment,NY.getId(),state,
                                    !state.equals("COMPLETED"),store.market.aggregate(bars.values(),interval,extended)));
                });
    }

    @Operation(summary="Read one US quote", description="Use the shared cache and refresh an expired quote on demand.")
    @ApiResponse(responseCode="200", description="US stock snapshot")
    @GetMapping("/stocks/{symbol}/snapshot")
    Mono<AlpacaPrices.Snapshot> snapshot(@Parameter(description="US stock ticker") @PathVariable String symbol) {
        return snapshots(validate(symbol)).next();
    }

    @Operation(summary="Read US quotes", description="Batch up to 100 market data symbols.")
    @ApiResponse(responseCode="200", description="US stock snapshots")
    @GetMapping("/stocks/snapshots")
    Flux<AlpacaPrices.Snapshot> snapshots(@Parameter(description="Comma-separated US tickers") @RequestParam String symbols) {
        var list = symbols(symbols);
        var missing = list.stream().filter(s -> prices.price(s).fetched.plusSeconds(20).isBefore(Instant.now())).toList();
        return prices.refresh(missing).thenMany(Flux.fromIterable(list))
                .map(s -> prices.view(s,socket.actual.contains(s),null,false));
    }

    @Operation(summary="Stream US quotes", description="Stream normalized price and candle changes using server-sent events.")
    @ApiResponse(responseCode="200", description="Market data event stream")
    @GetMapping(value="/stream",produces=MediaType.TEXT_EVENT_STREAM_VALUE)
    Flux<List<AlpacaPrices.Snapshot>> stream(@Parameter(description="Comma-separated US tickers") @RequestParam String symbols,@Parameter(description="Chart 0, portfolio 1, watchlist 2 or widget 3") @RequestParam(defaultValue="2") int priority,
            @Parameter(description="Chart interval") @RequestParam(defaultValue="1m") String interval,@Parameter(description="Include extended trading hours") @RequestParam(defaultValue="false") boolean extended) {
        var list = symbols(symbols);
        check(priority >= 0 && priority <= 3 && MINUTES.containsKey(interval));
        if (priority == 0) {
            check(list.size() <= 4);
            if (client.config.getSync().isStartupEnabled()) history.schedule(list,4,false,false,"raw");
        }
        return Flux.using(() -> subscriptions.acquire(list,priority), lease ->
                Flux.interval(Duration.ZERO,Duration.ofMillis(priority == 0 ? 350 : 1500)).onBackpressureLatest()
                        .map(i -> list.stream().map(s -> prices.view(s,socket.actual.contains(s),
                                priority == 0 ? interval : null,extended)).toList())
                        .distinctUntilChanged(v -> List.of(v,System.currentTimeMillis()/10000)),reactor.core.Disposable::dispose);
    }

    @Operation(summary="List US watchlist symbols", description="Return the dashboard symbols when the feed is configured.")
    @ApiResponse(responseCode="200", description="Watchlist symbols")
    @GetMapping("/watchlist")
    List<String> watchlist() {
        return client.available() ? instruments.watch : List.of();
    }

    @Operation(summary="Read US session", description="Evaluate exchange hours in New York.")
    @ApiResponse(responseCode="200", description="Current session and closing minute")
    @GetMapping("/market-status")
    Map<String,Object> market() {
        var result = store.market.clock(Instant.now());
        result.put("feed",client.config.getFeed());
        result.put("enabled",client.available());
        result.put("connection",socket.state);
        result.put("lastEvent",socket.lastEvent);
        return result;
    }

    @Operation(summary="Read provider health", description="Report connection and synchronization health without credentials.")
    @ApiResponse(responseCode="200", description="Alpaca market data status")
    @GetMapping("/provider/status")
    Map<String,Object> provider() {
        var result = new LinkedHashMap<>(market());
        result.put("enabled",client.available());
        result.put("authenticated",client.verified || Set.of("AUTHENTICATED","SUBSCRIBING","CONNECTED").contains(socket.state));
        result.put("connection",socket.state);
        result.put("subscriptions",socket.actual.size());
        result.put("limit",client.config.getWebsocket().getMaxSymbols());
        result.put("lastEvent",socket.lastEvent);
        result.put("lastSync",history.lastSuccess);
        result.put("pending",history.pending());
        result.put("feed",client.config.getFeed());
        result.put("error",List.of(client.error,socket.error,history.error,instruments.error).stream()
                .filter(e -> !e.isBlank()).findFirst().orElse(""));
        return result;
    }

    @Operation(summary="Inspect history coverage", description="Requires an unlocked portfolio session. Results are ordered by latest attempt.")
    @ApiResponse(responseCode="200", description="Synchronization windows")
    @SecurityRequirement(name="PortfolioSession")
    @GetMapping({"/sync/status","/sync/status/{symbol}"})
    Flux<Document> status(@Parameter(description="US stock ticker") @PathVariable(required=false) String symbol,@Parameter(description="Zero based page") @RequestParam(defaultValue="0") int page,
            @Parameter(hidden=true) @RequestHeader(name=PortfolioAccess.SESSION_HEADER,required=false) String token) {
        access.authenticateOwner(token);
        check(page >= 0 && page <= 10000);
        return store.db.find((symbol == null ? new Query() : query(where("symbol").is(validate(symbol))))
                .with(Sort.by("lastAttempt").descending()).skip(page*100L).limit(100),Document.class,SYNC);
    }

    @Operation(summary="Refresh stock history", description="Queue a full refresh for the requested adjustment. Requires an unlocked portfolio session.")
    @ApiResponse(responseCode="202", description="Refresh accepted")
    @SecurityRequirement(name="PortfolioSession")
    @PostMapping("/sync/{symbol}")
    @ResponseStatus(HttpStatus.ACCEPTED)
    void sync(@Parameter(description="US stock ticker") @PathVariable String symbol,@Parameter(description="raw or split") @RequestParam(defaultValue="raw") String adjustment,
            @Parameter(hidden=true) @RequestHeader(name=PortfolioAccess.SESSION_HEADER,required=false) String token) {
        access.authenticateOwner(token);
        check(Set.of("split","raw").contains(adjustment));
        if (!history.enabled()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        history.schedule(List.of(validate(symbol)),0,false,true,adjustment);
    }
}
