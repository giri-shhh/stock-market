package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.AlpacaStore.*;
import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.bson.Document;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Service;
import reactor.core.publisher.*;

@Service
class UsExplorerData {
    final AlpacaStore store;
    final AlpacaClient client;
    final Mono<List<Document>> catalog;
    private final AlpacaPrices prices;
    private final Map<String,Document> stats = new ConcurrentHashMap<>();
    private final Map<String,Entry> quotes = new ConcurrentHashMap<>(), trends = new ConcurrentHashMap<>();
    private final AtomicBoolean scanning = new AtomicBoolean();
    private volatile Instant requested = Instant.EPOCH;
    private volatile Instant failedUntil = Instant.EPOCH;
    private record Entry(Instant at, Document data) {}

    UsExplorerData(AlpacaStore store, AlpacaPrices prices) {
        this.store = store;
        this.prices = prices;
        client = store.client;
        var q = query(where("active").is(true).and("assetClass").is("us_equity").and("instrumentType").ne("ETF"));
        q.fields().include("symbol","exchange","name","explorerStats","explorerQuote");
        catalog = store.db.find(q,Document.class,ASSETS)
                .filter(d -> UsInstruments.SYMBOL.matcher(d.getString("symbol")).matches())
                .doOnNext(d -> {
                    var history = d.get("explorerStats",Document.class);
                    if (history != null && Objects.equals(history.get("version"),2)
                            && client.config.getFeed().equals(history.get("feed")) && date().toString().equals(history.get("asOf")))
                        stats.putIfAbsent(d.getString("symbol"),history);
                    var snapshot = d.get("explorerQuote",Document.class);
                    if (snapshot != null && (Objects.equals(snapshot.get("version"),2) || stats.containsKey(d.getString("symbol")))
                            && client.config.getFeed().equals(snapshot.get("feed"))
                            && snapshot.get("received") instanceof Date at)
                        quotes.putIfAbsent(d.getString("symbol"),new Entry(at.toInstant(),snapshot));
                    d.remove("explorerQuote");
                    d.remove("explorerStats");
                    d.remove("_id");
                }).collectList().cache(v -> Duration.ofMinutes(15),e -> Duration.ofSeconds(3),() -> Duration.ZERO);
    }

    LocalDate date() { return store.market.regularDate(Instant.now()); }

    String warning() {
        if (!client.available()) return "Alpaca unavailable";
        if (failedUntil.isAfter(Instant.now())) return client.error.contains("429") ? "Rate limit reached" : "Partial provider data";
        return null;
    }

    private boolean dated(Entry e, LocalDate date) {
        return e != null && date.toString().equals(e.data.get("date"));
    }

    private boolean due(String symbol, LocalDate date, int ttl) {
        var entry = quotes.get(symbol);
        if (!dated(entry,date)) return true;
        var now = Instant.now();
        if (Set.of("CLOSED","HOLIDAY").contains(store.market.session(now))) {
            var end = date.atStartOfDay(NY).plusMinutes(store.market.close(date)).toInstant();
            return entry.at.isBefore(end);
        }
        return entry.at.plusSeconds(ttl).isBefore(now);
    }

    private boolean missingStats(String symbol, LocalDate date) {
        var h = stats.get(symbol);
        return h == null || !date.toString().equals(h.get("asOf"));
    }

    Document row(String symbol, LocalDate date) {
        var entry = quotes.get(symbol);
        var row = dated(entry,date) ? new Document(entry.data) : new Document("symbol",symbol)
                .append("date",date.toString()).append("feed",client.config.getFeed());
        row.remove("received");
        row.remove("version");
        if (dated(entry,date) && due(symbol,date,240)) row.put("source","STALE");
        UsMetrics.enrich(row,stats.get(symbol));
        return row;
    }

    private Mono<Void> snapshots(List<String> symbols, LocalDate date, boolean needBaselines) {
        if (symbols.isEmpty() || !client.available()) return Mono.empty();
        // Daily snapshots are raw. Use the same split basis as the current session before ranking.
        LocalDate previous = store.market.tradingDay(date.minusDays(1));
        var missing = symbols.stream().filter(s -> missingStats(s,date))
                .filter(s -> !Boolean.TRUE.equals(row(s,date).get("adjustedPrevious"))).toList();
        Mono<Map<String,List<Bar>>> bases = !needBaselines || missing.isEmpty() || !client.config.getHistory().isEnabled()
                ? Mono.just(Map.of()) : bars(missing,"1Day","split",previous.atStartOfDay(NY).toInstant(),
                        previous.plusDays(1).atStartOfDay(NY).toInstant()).onErrorResume(e -> {
                            failedUntil = Instant.now().plusSeconds(30);
                            return Mono.just(Map.of());
                        });
        return client.snapshots(symbols).zipWith(bases).flatMap(pair -> {
            var response = pair.getT1();
            var bulk = store.db.bulkOps(BulkOperations.BulkMode.UNORDERED,ASSETS);
            int writes = 0;
            var now = Instant.now();
            for (var symbol : symbols) {
                var node = response.path(symbol);
                try {
                    var data = node.isObject() ? UsMetrics.quote(prices.isolated(symbol,node),store.market,date)
                            : new Document("date",date.toString()).append("symbol",symbol).append("feed",client.config.getFeed());
                    var prior = pair.getT2().get(symbol);
                    var cached = quotes.get(symbol);
                    if (prior != null && !prior.isEmpty()) UsMetrics.previous(data,prior.getLast().close());
                    else if (dated(cached,date) && Boolean.TRUE.equals(cached.data.get("adjustedPrevious")))
                        UsMetrics.previous(data,UsMetrics.value(cached.data,"previous"));
                    else if (node.path("prevDailyBar").isObject()
                            && !Instant.parse(node.path("prevDailyBar").path("t").asString()).atZone(NY).toLocalDate().equals(previous))
                        UsMetrics.previous(data,null);
                    if (data.get("price") == null || data.containsKey("adjustedPrevious") || !missingStats(symbol,date))
                        data.put("version",2);
                    var next = new Entry(now,data.append("received",Date.from(now)));
                    var current = quotes.compute(symbol,(key,old) -> {
                        if (dated(old,date) && old.data.get("price") != null && (data.get("price") == null
                                || older(data.getString("lastTrade"),old.data.getString("lastTrade")))) return old;
                        return next;
                    });
                    if (current == next) {
                        var q = query(where("symbol").is(symbol).orOperator(where("explorerQuote.received").exists(false),
                                where("explorerQuote.received").lt(now)));
                        bulk.updateOne(q,new Update().set("explorerQuote",data));
                        writes++;
                    }
                } catch (RuntimeException ignored) { failedUntil = Instant.now().plusSeconds(30); }
            }
            return writes == 0 ? Mono.empty() : bulk.execute().then();
        });
    }

    static boolean older(String received, String stored) {
        return stored != null && (received == null || Instant.parse(received).isBefore(Instant.parse(stored)));
    }

    private Mono<Map<String,List<Bar>>> bars(List<String> symbols, String frame, String adjustment, Instant from, Instant to) {
        return client.pages(symbols,frame,adjustment,from,to).<Map<String,List<Bar>>>collect(HashMap::new,(map,page) -> {
            for (String s : symbols) for (var node : page.path(s).values())
                map.computeIfAbsent(s,k -> new ArrayList<>()).add(Bar.parse(node));
        });
    }

    private Mono<Void> daily(List<String> symbols, LocalDate date) {
        if (symbols.isEmpty() || !client.available() || !client.config.getHistory().isEnabled()) return Mono.empty();
        return bars(symbols,"1Day","split",date.minusDays(380).atStartOfDay(NY).toInstant(),date.atStartOfDay(NY).toInstant())
                .flatMap(result -> {
                    var bulk = store.db.bulkOps(BulkOperations.BulkMode.UNORDERED,ASSETS);
                    for (var symbol : symbols) {
                        var values = client.telemetry.technicals(() ->
                                UsMetrics.history(result.getOrDefault(symbol,List.of()),date,store.market))
                                .append("feed",client.config.getFeed());
                        stats.put(symbol,values);
                        bulk.updateOne(query(where("symbol").is(symbol)),new Update().set("explorerStats",values));
                    }
                    return client.telemetry.batch(bulk.execute()).then();
                });
    }

    private Mono<Void> guarded(Mono<Void> work) {
        return work.onErrorResume(error -> {
            failedUntil = Instant.now().plusSeconds(30);
            return Mono.empty();
        });
    }

    Mono<Void> visible(List<String> symbols, LocalDate date, boolean history) {
        var fresh = symbols.stream().filter(s -> due(s,date,20)).toList();
        var missing = symbols.stream().filter(s -> missingStats(s,date)).toList();
        return Mono.when(guarded(snapshots(fresh,date,!history)),history ? guarded(daily(missing,date)) : Mono.empty());
    }

    // One shared sweep per service, only while a ranking/filter needs the data.
    boolean rank(List<String> symbols, LocalDate date, boolean history) {
        if (warning() != null) return false;
        requested = Instant.now();
        if (!scanning.compareAndSet(false,true)) return true;
        var fresh = symbols.stream().filter(s -> due(s,date,180))
                .sorted(Comparator.comparing(s -> !client.config.getWatchlist().contains(s))).toList();
        var missing = history && client.config.getHistory().isEnabled()
                ? symbols.stream().filter(s -> missingStats(s,date)).toList() : List.<String>of();
        Flux.concat(Flux.fromIterable(fresh).buffer(100).map(batch -> snapshots(batch,date,true)),
                    Flux.fromIterable(missing).buffer(32).map(batch -> daily(batch,date)))
                .takeWhile(x -> requested.plusSeconds(15).isAfter(Instant.now()) && date.equals(date()))
                .concatMap(work -> work,1)
                .doFinally(signal -> scanning.set(false))
                .subscribe(null,error -> failedUntil = Instant.now().plusSeconds(30));
        return scanning.get();
    }

    Mono<List<Document>> series(List<String> symbols, LocalDate date, boolean indices) {
        var now = Instant.now();
        var start = date.atTime(9,30).atZone(NY).toInstant();
        var end = date.atStartOfDay(NY).plusMinutes(store.market.close(date)).toInstant();
        var until = now.isBefore(end) ? now : end;
        var missing = symbols.stream().filter(s -> {
            var entry = trends.get(s);
            return !dated(entry,date) || (entry.at.isBefore(end) && entry.at.plusSeconds(180).isBefore(now));
        }).toList();
        Mono<Void> load = Mono.empty();
        if (!missing.isEmpty() && until.isAfter(start)) {
            var criteria = where("instrumentId").in(missing.stream().map(s -> "US:"+s).toList())
                    .and("feed").is(client.config.getFeed()).and("provider").is("ALPACA")
                    .and("timeframe").is("5m").and("adjustment").is("raw").and("timestamp").gte(start).lt(until);
            var query = query(criteria);
            query.fields().include("symbol","timestamp","close");
            load = store.db.find(query,Document.class,BARS).collectMultimap(d -> d.getString("symbol")).flatMap(found -> {
                var needed = new ArrayList<String>();
                var values = new HashMap<String,TreeMap<Instant,Double>>();
                for (String symbol : missing) {
                    var points = new TreeMap<Instant,Double>();
                    values.put(symbol,points);
                    for (var d : found.getOrDefault(symbol,List.of()))
                        points.put(d.getDate("timestamp").toInstant(),UsMetrics.value(d,"close"));
                    if (points.size() < Duration.between(start,until).toMinutes()/5) needed.add(symbol);
                }
                Mono<Map<String,List<Bar>>> remote = needed.isEmpty() || !client.available() || !client.config.getHistory().isEnabled()
                        ? Mono.just(Map.of()) : bars(needed,"5Min","raw",start,until).onErrorResume(e -> {
                            failedUntil = Instant.now().plusSeconds(30);
                            return Mono.just(Map.of());
                        });
                return remote.flatMap(result -> {
                    result.forEach((s,list) -> list.forEach(b -> values.get(s).put(b.timestamp(),b.close())));
                    values.forEach((s,points) -> {
                        if (!points.isEmpty()) trends.put(s,new Entry(now,new Document("date",date.toString())
                                .append("trend",List.copyOf(points.values()))));
                    });
                    return Flux.fromIterable(result.entrySet()).concatMap(e -> store.write(store.series(e.getKey(),"5m","raw"),
                            e.getValue().stream().filter(b -> !b.timestamp().plusSeconds(300).isAfter(until)).toList())).then();
                });
            });
        }
        return Mono.when(guarded(load),indices ? visible(symbols,date,false) : Mono.empty())
                .then(Mono.fromSupplier(() -> symbols.stream().map(s -> {
                    var row = indices ? row(s,date) : new Document("symbol",s);
                    var entry = trends.get(s);
                    if (dated(entry,date)) row.putAll(entry.data);
                    return row;
                }).toList()));
    }
}
