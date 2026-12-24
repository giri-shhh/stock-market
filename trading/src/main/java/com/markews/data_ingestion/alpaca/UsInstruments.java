package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.AlpacaStore.*;
import static com.markews.data_ingestion.alpaca.UsMarket.NY;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import org.bson.Document;
import org.springframework.data.mongodb.core.aggregation.Aggregation;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import reactor.core.publisher.*;
import tools.jackson.databind.JsonNode;

@Service
class UsInstruments {
    static final Pattern SYMBOL = Pattern.compile("[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,4})?");
    private final AlpacaStore store;
    private final AlpacaClient client;
    private final AlpacaHistory history;
    private final AtomicBoolean busy = new AtomicBoolean();
    volatile List<String> holdings = List.of();
    final List<String> watch;
    volatile String error = "";

    UsInstruments(AlpacaStore store, AlpacaClient client, AlpacaHistory history) {
        this.store = store;
        watch = client.config.getWatchlist().stream().filter(SYMBOL.asMatchPredicate()).distinct().limit(100).toList();
        this.client = client;
        this.history = history;
    }

    List<String> defaults() {
        return client.config.getSymbols().stream().filter(SYMBOL.asMatchPredicate()).distinct().limit(500).toList();
    }

    @EventListener(ApplicationReadyEvent.class)
    void startup() {
        store.db.findById("US",Document.class,"market_session_calendars")
                .doOnNext(doc -> store.market.calendar(client.json.readTree(doc.getString("sessions")),
                        LocalDate.parse(doc.getString("start")),LocalDate.parse(doc.getString("end"))))
                .doFinally(signal -> {
                    if (client.config.getSync().isStartupEnabled()) maintain(false);
                }).subscribe(null,e -> error = "Cached session calendar unavailable");
    }

    @Scheduled(cron = "${alpaca.sync.maintenance-cron:0 10 3 * * *}", zone = "America/New_York")
    void dailyMaintenance() { maintain(true); }

    private void maintain(boolean daily) {
        if (!client.config.getSync().isEnabled() || !client.available() || !busy.compareAndSet(false,true)) return;
        var today = LocalDate.now(NY);
        var start = today.minusYears(client.config.getHistory().getDailyYears()+1);
        var end = today.plusYears(1);
        store.ready.thenMany(store.holdings()).collectList().doOnNext(values -> holdings = values)
                .thenMany(Flux.fromIterable(java.util.stream.Stream.concat(watch.stream(),defaults().stream()).distinct().toList()).concatMap(s -> store.db.upsert(query(where("_id").is("US:"+s)),
                        metadata(s).setOnInsert("active",true).setOnInsert("name",s),ASSETS)))
                .then(client.calendar(start,end).flatMap(rows -> {
                    store.market.calendar(rows,start,end);
                    return store.db.save(new Document("_id","US").append("sessions",rows.toString())
                            .append("start",start.toString()).append("end",end.toString()),"market_session_calendars");
                }).onErrorResume(e -> Mono.empty()))
                .then(Mono.fromRunnable(() -> {
                    schedule(true,false);
                    schedule(false,false);
                    if (daily) history.refreshAdjusted();
                })).thenMany(client.assets().flatMapIterable(JsonNode::values)
                        .filter(n -> SYMBOL.matcher(n.path("symbol").asString("")).matches()).buffer(500)
                        .concatMap(this::save)).doFinally(signal -> busy.set(false))
                .subscribe(null,e -> error = "Instrument maintenance unavailable");
    }

    void schedule(boolean recent, boolean refresh) {
        var groups = List.of(holdings,watch,defaults());
        for (int i=0;i<groups.size();i++)
            history.schedule(groups.get(i), (recent ? 1 : 4)+i,recent,refresh,client.config.getHistory().getAdjustment());
    }

    private Update metadata(String s) {
        return new Update().set("symbol",s).set("market","US").set("currency","USD").set("provider","ALPACA")
                .set("instrumentId","US:"+s).set("providerSymbol",s).set("assetClass","us_equity");
    }

    private Mono<Void> save(List<JsonNode> rows) {
        var bulk = store.db.bulkOps(BulkOperations.BulkMode.UNORDERED,ASSETS);
        for (var row : rows) {
            String symbol = row.path("symbol").asString();
            var update = metadata(symbol).currentDate("lastSynchronized").set("active",true);
            for (var key : List.of("name","exchange","id")) {
                String value = row.path(key).asString("");
                if (!value.isBlank()) update.set(key.equals("id") ? "assetId" : key,value);
            }
            if (row.path("tradable").isBoolean()) update.set("tradable",row.path("tradable").asBoolean());
            update.set("instrumentType",row.path("name").asString("").matches("(?i).*\\bETF\\b.*") ? "ETF" : "STOCK");
            bulk.upsert(query(where("_id").is("US:"+symbol)),update);
        }
        return bulk.execute().then();
    }

    Flux<Document> search(String q, int page, int size) {
        var pattern = Pattern.compile(Pattern.quote(q),Pattern.CASE_INSENSITIVE);
        var criteria = new Criteria().orOperator(where("symbol").regex(pattern),where("name").regex(pattern));
        String ticker = q.toUpperCase(Locale.ROOT);
        if (SYMBOL.matcher(ticker).matches()) {
            var match = Aggregation.match(criteria);
            var pipeline = Aggregation.newAggregation(match,
                    context -> new Document("$set",new Document("exact",new Document("$eq",List.of("$symbol",ticker)))),
                    Aggregation.sort(Sort.by("exact").descending().and(Sort.by("symbol"))),
                    Aggregation.skip((long)page*size),
                    Aggregation.limit(size),
                    context -> new Document("$unset",List.of("_id","_class","exact","watchlist","explorerStats","explorerQuote")));
            return store.db.aggregate(pipeline,ASSETS,Document.class);
        }
        var request = query(criteria).with(Sort.by("symbol")).skip((long)page*size).limit(size);
        request.fields().exclude("_id","_class","watchlist","explorerStats","explorerQuote");
        return store.db.find(request,Document.class,ASSETS);
    }
}
