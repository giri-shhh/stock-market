package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMarket.*;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import reactor.core.publisher.*;
import tools.jackson.databind.JsonNode;

@Service
class AlpacaPrices {
    private final AlpacaClient client;
    private final AlpacaStore store;
    private final UsInstruments instruments;
    private final AlpacaSubscriptions subscriptions;
    private final Map<String,Price> cache = new LinkedHashMap<>(128,.75f,true);
    private final Sinks.Many<Final> writes = Sinks.many().unicast()
            .onBackpressureBuffer(new java.util.concurrent.ArrayBlockingQueue<>(8192));
    private final AtomicBoolean polling = new AtomicBoolean();

    private record Final(String symbol, Bar bar) {}

    AlpacaPrices(AlpacaClient client, AlpacaStore store, UsInstruments instruments, AlpacaSubscriptions subscriptions) {
        this.client = client;
        this.store = store;
        this.instruments = instruments;
        this.subscriptions = subscriptions;
    }

    @PostConstruct
    void start() {
        writes.asFlux().bufferTimeout(500,Duration.ofMillis(500))
                .concatMap(batch -> {
                    var grouped = new HashMap<String,Map<Instant,Bar>>();
                    for (var item : batch) grouped.computeIfAbsent(item.symbol,k -> new HashMap<>())
                            .put(item.bar.timestamp(),item.bar);
                    return Flux.fromIterable(grouped.entrySet()).concatMap(e ->
                            store.write(store.series(e.getKey(),"1m","raw"),e.getValue().values())
                                    .onErrorResume(f -> {
                                        client.dropped.increment(e.getValue().size());
                                        return Mono.empty();
                                    }));
                },1).subscribe();
    }

    @PreDestroy void stop() { writes.tryEmitComplete(); }

    static class Price {
        Double last, previous, bid, ask;
        long bidSize, askSize, revision;
        volatile Instant trade, fetched = Instant.EPOCH;
        Instant quote, lastFinal;
        String tradingStatus;
        volatile boolean streamed;
        Bar day, minute;
        final Set<String> ids = new LinkedHashSet<>();
        final TreeMap<Instant,Bar> completed = new TreeMap<>();
    }

    synchronized Price price(String symbol) {
        boolean existing = cache.containsKey(symbol);
        (existing ? client.telemetry.hits : client.telemetry.misses).increment();
        if (!existing && cache.size() >= 3000) {
            cache.remove(cache.keySet().iterator().next());
            client.telemetry.evictions.increment();
        } else if (!existing) client.telemetry.entries.incrementAndGet();
        return cache.computeIfAbsent(symbol,k -> new Price());
    }

    private void quote(Price p, JsonNode n, Instant at) {
        if (p.quote != null && at.isBefore(p.quote)) return;
        p.quote = at;
        p.bid = n.path("bp").asDouble();
        p.ask = n.path("ap").asDouble();
        p.bidSize = n.path("bs").asLong();
        p.askSize = n.path("as").asLong();
    }

    private void day(Price p, Bar bar) {
        if (p.day != null && bar.timestamp().isBefore(p.day.timestamp())) return;
        if (p.day != null && !bar.timestamp().equals(p.day.timestamp())) p.previous = p.day.close();
        p.day = bar;
    }

    synchronized void snapshot(String symbol, JsonNode row) {
        apply(price(symbol),row);
    }

    Snapshot isolated(String symbol, JsonNode row) {
        var p = new Price();
        apply(p,row);
        return view(p,symbol,false,null,false);
    }

    private void apply(Price p, JsonNode row) {
        p.fetched = Instant.now();
        var trade = row.path("latestTrade");
        var q = row.path("latestQuote");
        if (row.path("dailyBar").isObject()) day(p,Bar.parse(row.path("dailyBar")));
        if (row.path("prevDailyBar").path("c").isNumber()) p.previous = row.path("prevDailyBar").path("c").asDouble();
        if (q.isObject()) quote(p,q,Instant.parse(q.path("t").asString()));
        if (trade.isObject()) {
            var at = Instant.parse(trade.path("t").asString());
            if (p.trade == null || at.isAfter(p.trade)) {
                p.trade = at;
                p.last = trade.path("p").asDouble();
                p.streamed = false;
            }
        }
    }

    synchronized void event(JsonNode n) {
        String symbol = n.path("S").asString("");
        if (!UsInstruments.SYMBOL.matcher(symbol).matches()) return;
        var p = price(symbol);
        String type = n.path("T").asString();
        var at = Instant.parse(n.path("t").asString());
        boolean track = type.equals("q") || type.equals("t");
        var feed = client.telemetry.alpaca;
        long start = track ? feed.begin(at) : 0;
        boolean accepted = false;
        try {
            accepted = applyEvent(n, symbol, p, type, at);
        } finally {
            if (track) feed.finish(start, accepted);
        }
    }

    private boolean applyEvent(JsonNode n, String symbol, Price p, String type, Instant at) {
        switch (type) {
            case "q" -> {
                if (p.quote != null && at.isBefore(p.quote)) {
                    client.telemetry.alpaca.outOfOrder();
                    return false;
                }
                quote(p,n,at);
            }
            case "s" -> p.tradingStatus = n.path("sm").asString("");
            case "d" -> { day(p, Bar.parse(n)); p.revision++; }
            case "b","u" -> {
                long started = System.nanoTime();
                Bar bar = Bar.parse(n);
                if (bar.equals(p.completed.get(at)) || type.equals("b") && p.completed.containsKey(at)) return false;
                var previous = p.completed.put(at,bar);
                client.telemetry.candle(started, previous == null, "1m");
                if (p.completed.size() > 500) p.completed.pollFirstEntry();
                if (p.lastFinal == null || at.isAfter(p.lastFinal)) p.lastFinal = at;
                if (p.minute != null && !p.minute.timestamp().isAfter(at)) p.minute = null;
                p.revision++;
                if (writes.tryEmitNext(new Final(symbol,bar)).isFailure())
                    client.dropped.increment();
            }
            case "t" -> {
                for (var c : n.path("c"))
                    if (Set.of("Z","C","G","H","I","M","N","P","R","V","W","4","7","9").contains(c.asString())) return false;
                double value = n.path("p").asDouble();
                long size = n.path("s").asLong();
                if (value <= 0 || size <= 0) return false;
                if (p.trade != null && at.isBefore(p.trade)) {
                    client.telemetry.alpaca.outOfOrder();
                    return false;
                }
                String id = n.path("x").asString("") + ":" + n.path("i").asString(at.toString()) + ":" + at;
                if (!p.ids.add(id)) {
                    client.telemetry.alpaca.duplicate();
                    return false;
                }
                if (p.ids.size() > 2048) p.ids.remove(p.ids.iterator().next());
                var minute = store.market.bucket(at,"1m");
                if (p.lastFinal != null && !minute.isAfter(p.lastFinal)) return false;
                p.trade = at;
                p.last = value;
                p.streamed = true;
                var tick = new Bar(minute,value,value,value,value,size,value,1,false);
                p.minute = p.minute != null && p.minute.timestamp().equals(minute) ? p.minute.merge(tick) : tick;
                client.marketLatency.record(Duration.between(at,Instant.now()).abs());
            }
        }
        return true;
    }

    synchronized List<Bar> completed(String symbol) {
        return List.copyOf(price(symbol).completed.values());
    }

    record Snapshot(String instrumentId, String symbol, Double price, Double previousClose, Double change,
            Double percent, Double bid, Double ask, long bidSize, long askSize, Double spread,
            Instant lastTrade, Instant lastQuote, Bar daily, String session, String feed, String source,
            boolean subscribed, String tradingStatus, long revision, Candle candle) {}

    synchronized Snapshot view(String symbol, boolean subscribed, String interval, boolean extended) {
        return view(price(symbol),symbol,subscribed,interval,extended);
    }

    private Snapshot view(Price p, String symbol, boolean subscribed, String interval, boolean extended) {
        var session = store.market.session(Instant.now());
        boolean closed = session.equals("CLOSED") || session.equals("HOLIDAY");
        boolean stale = p.trade == null || p.trade.plusSeconds(120).isBefore(Instant.now());
        Double change = p.last == null || p.previous == null || p.previous <= 0 ? null : p.last - p.previous;
        String source = !client.available() ? "DISCONNECTED" : closed ? "MARKET CLOSED" : stale ? "STALE" : subscribed && p.streamed ? "LIVE" : "REST";
        Candle candle = p.minute == null || interval == null || MINUTES.get(interval) >= 1440 ? null :
                store.market.aggregate(List.of(p.minute),interval,extended).stream().findFirst().orElse(null);
        if (interval != null && MINUTES.get(interval) >= 1440 && p.day != null &&
                session.equals("REGULAR") && p.day.timestamp().atZone(NY).toLocalDate().equals(LocalDate.now(NY))) {
            var b = p.day;
            // The daily feed already includes completed minutes. Only overlay the open minute.
            if (p.minute != null && p.minute.timestamp().equals(store.market.bucket(Instant.now(),"1m")))
                b = b.merge(p.minute);
            var daily = new Bar(b.timestamp(),b.open(),b.high(),b.low(),b.close(),b.volume(),b.vwap(),b.tradeCount(),false);
            candle = store.market.aggregate(List.of(daily),interval,false).getFirst();
        }
        return new Snapshot("US:"+symbol,symbol,p.last,p.previous,change,change == null ? null : 100*change/p.previous,
                p.bid,p.ask,p.bidSize,p.askSize,p.bid == null || p.ask == null ? null : p.ask-p.bid,p.trade,p.quote,
                p.day,session,client.config.getFeed(),source,subscribed,p.tradingStatus,p.revision,candle);
    }

    Mono<Void> refresh(Collection<String> symbols) {
        if (!client.available()) return Mono.empty();
        return Flux.fromIterable(symbols).distinct().buffer(100).concatMap(batch ->
                client.snapshots(batch).doOnNext(rows -> {
                    for (var s : batch) if (rows.path(s).isObject()) snapshot(s,rows.path(s));
                }).onErrorResume(e -> Mono.empty())).then();
    }

    @Scheduled(fixedDelayString = "${alpaca.sync.poll-delay:2s}")
    void poll() {
        if (!client.available() || !polling.compareAndSet(false,true)) return;
        var now = Instant.now();
        var due = new LinkedHashSet<String>();
        boolean closed = Set.of("CLOSED","HOLIDAY").contains(store.market.session(now));
        for (var s : subscriptions.active()) {
            var p = price(s);
            if (p.fetched.plusSeconds(closed ? 900 : p.streamed && p.trade.plusSeconds(30).isAfter(now) ? 60 : 20).isBefore(now))
                due.add(s);
        }
        for (var s : instruments.holdings) if (price(s).fetched.plusSeconds(closed ? 900 : 60).isBefore(now)) due.add(s);
        refresh(due).doFinally(signal -> polling.set(false)).subscribe();
    }
}
