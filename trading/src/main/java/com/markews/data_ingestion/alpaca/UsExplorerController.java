package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMetrics.value;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.*;
import java.util.*;
import org.bson.Document;
import org.springframework.http.HttpStatus;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Mono;

@Tag(name="US market data")
@RestController
@RequestMapping("/api/v1/market/us")
class UsExplorerController {
    private static final String LISTS = "us_stock_favorites";
    private static final Set<String> HISTORY = Set.of("week","month","quarter","half","year","ytd","avg","rvol",
            "sma20","sma50","sma200","atr","rsi","fromHigh","fromLow","yearHigh","yearLow");
    private final UsExplorerData data;

    UsExplorerController(UsExplorerData data) { this.data = data; }

    static void check(boolean valid) {
        if (!valid) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid explorer request");
    }

    private static String key(String token) {
        check(token.matches("[a-f0-9-]{36}"));
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    @Operation(summary="Read US favorites", description="List tickers saved by this browser.")
    @ApiResponse(responseCode="200",description="Saved US tickers")
    @GetMapping("/favorites")
    Mono<List<String>> favorites(@Parameter(description="Browser-specific watchlist identifier") @RequestHeader("X-Watchlist") String token) {
        return data.store.db.findById(key(token),Document.class,LISTS)
                .map(doc -> doc.getList("symbols",String.class)).defaultIfEmpty(List.of());
    }

    @Operation(summary="Update US favorites", description="Idempotently add or remove a US equity for this browser.")
    @ApiResponse(responseCode="200",description="New membership state")
    @PutMapping("/favorites/{symbol}")
    Mono<Boolean> favorite(@Parameter(description="Browser-specific watchlist identifier") @RequestHeader("X-Watchlist") String token,
            @Parameter(description="US ticker") @PathVariable String symbol,
            @Parameter(description="Desired membership") @RequestParam boolean selected) {
        check(UsInstruments.SYMBOL.matcher(symbol).matches());
        var id = query(where("_id").is(key(token)));
        var update = new Update().currentDate("updatedAt");
        if (!selected) return data.store.db.updateFirst(id,update.pull("symbols",symbol),LISTS).thenReturn(false);
        return data.catalog.flatMap(rows -> {
            check(rows.stream().anyMatch(d -> symbol.equals(d.get("symbol"))));
            return data.store.db.upsert(id,update.addToSet("symbols",symbol),LISTS).thenReturn(true);
        });
    }

    @Operation(summary="Read intraday trends", description="Batch regular-session five-minute closes for stocks or named ETF alternatives.")
    @ApiResponse(responseCode="200",description="Latest regular session trends and optional ETF quotes")
    @GetMapping("/series")
    Mono<List<Document>> series(@Parameter(description="Up to 50 US symbols") @RequestParam List<String> symbols,
            @Parameter(description="Include ETF proxy quotes") @RequestParam(defaultValue="false") boolean indices) {
        check(!symbols.isEmpty() && symbols.size() <= 50 && symbols.stream().allMatch(UsInstruments.SYMBOL.asMatchPredicate()));
        var unique = symbols.stream().distinct().toList();
        return data.catalog.flatMap(rows -> {
            var allowed = new HashSet<>(List.of("SPY","ONEQ","DIA","IWM"));
            if (!indices) rows.forEach(d -> allowed.add(d.getString("symbol")));
            check(allowed.containsAll(unique));
            return data.series(unique,data.date(),indices);
        });
    }

    static boolean match(Document d, String scan, Map<String,String> filters) {
        var pct = value(d,"percent");
        if (scan.equals("Gainers") && (pct == null || pct <= 0)) return false;
        if (scan.equals("Losers") && (pct == null || pct >= 0)) return false;
        if (scan.equals("Most Active") && value(d,"volume") == null) return false;
        if (scan.equals("52W High") && (value(d,"yearHigh") == null || value(d,"high") == null
                || value(d,"high") < value(d,"yearHigh"))) return false;
        if (scan.equals("52W Low") && (value(d,"yearLow") == null || value(d,"low") == null
                || value(d,"low") > value(d,"yearLow"))) return false;
        for (var entry : filters.entrySet()) {
            String key = entry.getKey(), param = entry.getValue();
            if (key.startsWith("min_") || key.startsWith("max_")) {
                var n = value(d,key.substring(4));
                if (n == null || (key.startsWith("min") ? n < Double.parseDouble(param) : n > Double.parseDouble(param))) return false;
            }
            if (key.startsWith("sma")) {
                var avg = value(d,key);
                var price = value(d,"price");
                if (avg == null || price == null || (param.equals("above") ? price <= avg : price >= avg)) return false;
            }
        }
        return true;
    }

    static List<Document> page(List<Document> rows, String sort, boolean desc, int page, int size) {
        Comparator<Document> symbol = Comparator.comparing(d -> d.getString("symbol"));
        Comparator<Document> order;
        if (sort.equals("symbol") || sort.equals("exchange")) {
            order = Comparator.comparing(d -> Objects.toString(d.get(sort),""));
            if (desc) order = order.reversed();
        } else {
            Comparator<Double> numeric = desc ? Comparator.reverseOrder() : Comparator.naturalOrder();
            order = Comparator.comparing(d -> value(d,sort),Comparator.nullsLast(numeric));
        }
        return rows.stream().sorted(order.thenComparing(symbol)).skip((long)page*size).limit(size).toList();
    }

    @Operation(summary="Explore US equities", description="Sort and filter the full catalog before paging. Use exchange, min_FIELD, max_FIELD and sma20/50/200 (above or below) to filter. Pending indicates incomplete batch coverage.")
    @ApiResponse(responseCode="200",description="US equities, counts, coverage and data availability")
    @GetMapping("/explorer")
    Mono<Document> explorer(@Parameter(hidden=true) @RequestParam Map<String,String> params,
            @Parameter(description="Ticker or company fragment") @RequestParam(defaultValue="") String q,
            @Parameter(description="Stock scan name") @RequestParam(defaultValue="All Stocks") String scan,
            @Parameter(description="Ranking field") @RequestParam(defaultValue="symbol") String sort,
            @Parameter(description="Descending order") @RequestParam(defaultValue="false") boolean desc,
            @Parameter(description="Zero-based page") @RequestParam(defaultValue="0") int page,
            @Parameter(description="Stocks per page, up to 50") @RequestParam(defaultValue="25") int size,
            @Parameter(description="Comma-separated optional fields") @RequestParam(defaultValue="") String fields,
            @Parameter(description="Browser-specific watchlist identifier") @RequestHeader(value="X-Watchlist",required=false) String token) {
        check(page >= 0 && page < 100000 && size > 0 && size <= 50 && q.length() <= 100 && fields.length() <= 800);
        check(Set.of("All Stocks","Watchlist","Gainers","Losers","Most Active","52W High","52W Low").contains(scan));
        check(HISTORY.contains(sort) || Set.of("featured","symbol","exchange","price","percent","volume","change",
                "open","high","low","previous","pre","prePct","after","afterPct","vwap","dollar","bid","ask","spread").contains(sort));
        var filters = new HashMap<String,String>();
        params.forEach((k,v) -> {
            if (k.startsWith("sma")) {
                check(Set.of("sma20","sma50","sma200").contains(k) && Set.of("above","below").contains(v));
                filters.put(k,v);
            }
            if (k.startsWith("min_") || k.startsWith("max_")) {
                check(Set.of("price","percent","volume","rvol","ytd","rsi").contains(k.substring(4)));
                try { check(Double.isFinite(Double.parseDouble(v))); }
                catch (NumberFormatException ex) { check(false); }
                filters.put(k,v);
            }
        });
        var selected = new HashSet<>(Arrays.asList(fields.split(",")));
        selected.addAll(List.of("symbol","name","exchange","date","feed","source","lastTrade","price","percent","previous",
                "adjustedPrevious","change","open","high","low","volume","avg","rvol","yearHigh","yearLow","pre","after","cap","pe","eps"));
        String term = q.strip().toUpperCase(Locale.ROOT);
        boolean history = scan.startsWith("52W") || HISTORY.contains(sort)
                || filters.keySet().stream().anyMatch(k -> HISTORY.contains(k.replaceFirst("^(min|max)_","")));
        boolean rank = history || !filters.isEmpty() || !Set.of("featured","symbol","exchange").contains(sort)
                || !Set.of("All Stocks","Watchlist").contains(scan);
        var date = data.date();
        Mono<List<String>> stars = scan.equals("Watchlist") && token != null ? favorites(token) : Mono.just(List.of());
        return data.catalog.zipWith(stars).flatMap(pair -> {
            var watch = new HashSet<>(pair.getT2());
            var exchanges = new TreeSet<String>();
            var candidates = new ArrayList<Document>();
            for (var asset : pair.getT1()) {
                String symbol = asset.getString("symbol"), exchange = asset.getString("exchange");
                if (exchange != null) exchanges.add(exchange);
                if (scan.equals("Watchlist") && !watch.contains(symbol)) continue;
                if (params.containsKey("exchange") && !params.get("exchange").equals(exchange)) continue;
                if (!symbol.contains(term.replace('-','.')) && !symbol.contains(term)
                        && !Objects.toString(asset.get("name"),"").toUpperCase(Locale.ROOT).contains(term)) continue;
                candidates.add(asset);
            }
            boolean pending = rank && data.rank(candidates.stream().map(d -> d.getString("symbol")).toList(),date,history);
            var matched = new ArrayList<Document>();
            int covered = 0;
            for (var asset : candidates) {
                if (!rank) { matched.add(asset); continue; }
                var row = data.row(asset.getString("symbol"),date);
                row.putAll(asset);
                if (row.get("price") != null) covered++;
                if (match(row,scan,filters)) matched.add(row);
            }
            var featured = data.client.config.getWatchlist();
            var visible = sort.equals("featured") ? matched.stream()
                    .sorted(Comparator.<Document,Boolean>comparing(d -> !featured.contains(d.getString("symbol")))
                            .thenComparing(d -> d.getString("symbol"))).skip((long)page*size).limit(size).toList()
                    : page(matched,sort,desc,page,size);
            var response = new Document("total",matched.size()).append("date",date.toString()).append("exchanges",List.copyOf(exchanges))
                    .append("pending",pending).append("coverage",rank ? covered : null).append("universe",candidates.size())
                    .append("fundamentals",false);
            return data.visible(visible.stream().map(d -> d.getString("symbol")).toList(),date,true)
                    .then(Mono.fromSupplier(() -> response.append("warning",data.warning()).append("rows",visible.stream().map(asset -> {
                        var row = new Document(asset);
                        row.putAll(data.row(asset.getString("symbol"),date));
                        if (!fields.isEmpty()) row.keySet().retainAll(selected);
                        return row;
                    }).toList())));
        });
    }
}
