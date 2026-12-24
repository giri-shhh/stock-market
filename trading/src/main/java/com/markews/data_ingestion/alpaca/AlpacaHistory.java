package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.AlpacaStore.*;
import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.bson.Document;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import reactor.core.publisher.*;

@Service
class AlpacaHistory {
    private final AlpacaStore store;
    private final AlpacaClient client;
    private final AlpacaProperties config;
    private final Map<String,Job> queue = new LinkedHashMap<>();
    private final Set<String> running = new HashSet<>();
    volatile Instant lastSuccess;
    volatile String error = "";

    record Job(Series series, Instant start, Instant end, int priority, boolean refresh) {
        String id() { return series.id() + ":" + start.toEpochMilli(); }
    }

    AlpacaHistory(AlpacaStore store, AlpacaClient client) {
        this.store = store;
        this.client = client;
        config = client.config;
        client.metrics.gauge("alpaca.history.queue.size",this, AlpacaHistory::pending);
    }

    synchronized int pending() { return queue.size() + running.size(); }

    boolean enabled() {
        return client.available() && config.getSync().isEnabled() && config.getHistory().isEnabled();
    }

    Instant limit(String frame) {
        var h = config.getHistory();
        var today = LocalDate.now(NY);
        return (frame.equals("1D") ? today.minusYears(h.getDailyYears())
                : today.minusDays(frame.equals("1m") ? h.getMinuteDays() : h.getFiveMinuteDays()))
                .atStartOfDay(NY).toInstant();
    }

    List<Job> windows(Series series, Instant from, Instant to, int priority, boolean refresh) {
        int days = switch (series.timeframe()) { case "1m" -> 7; case "5m" -> 28; default -> 365; };
        var jobs = new ArrayList<Job>();
        var floor = limit(series.timeframe());
        var date = to.minusMillis(1).atZone(NY).toLocalDate();
        while (to.isAfter(from) && to.isAfter(floor)) {
            var day = LocalDate.ofEpochDay(Math.floorDiv(date.toEpochDay(),days)*(long)days);
            Instant start = day.atStartOfDay(NY).toInstant();
            jobs.add(new Job(series,start,to,priority,refresh));
            to = start;
            date = day.minusDays(1);
        }
        return jobs;
    }

    Instant cutoff(String frame) {
        var now = Instant.now();
        var date = now.atZone(NY).toLocalDate();
        int close = store.market.close(date);
        var midnight = date.atStartOfDay(NY);
        boolean daily = frame.equals("1D");
        if (close == 0 || now.isBefore(midnight.plusMinutes(daily ? close+5 : 240).toInstant())) {
            do { date = date.minusDays(1); } while (store.market.close(date) == 0);
            midnight = date.atStartOfDay(NY);
        }
        if (daily) return midnight.plusDays(1).toInstant();
        var end = midnight.plusHours(20).toInstant();
        return now.isAfter(end) ? end : store.market.bucket(now,frame);
    }

    void schedule(Collection<String> symbols, int priority, boolean recent, boolean refresh, String adjustment) {
        if (!enabled()) return;
        for (String symbol : symbols) for (String frame : List.of("1m","5m","1D")) {
            var series = store.series(symbol,frame,adjustment);
            var end = cutoff(frame);
            var start = recent ? end.minus(2,ChronoUnit.DAYS) : limit(frame);
            windows(series,start,end,priority,refresh).forEach(this::enqueue);
        }
    }

    void refreshAdjusted() {
        if (!enabled()) return;
        // Splits can change the entire series. Limit this pass to adjustments explicitly requested.
        store.db.findDistinct(query(where("adjustment").is("split").and("feed").is(config.getFeed())),
                "symbol",SYNC,String.class).take(500).collectList()
                .subscribe(symbols -> schedule(symbols,7,false,true,"split"),
                        e -> error = "Adjusted history maintenance unavailable");
    }

    @Scheduled(fixedDelayString = "${alpaca.sync.retry-delay:5m}")
    void retryInterrupted() {
        if (!enabled()) return;
        var now = Instant.now();
        store.db.find(query(where("feed").is(config.getFeed()).and("lease").lte(now)
                .and("status").in("FAILED","PARTIAL","RUNNING","PENDING")
                .and("lastAttempt").lt(now.minusSeconds(240))).limit(100),Document.class,SYNC)
                .subscribe(d -> {
                    var series = store.series(d.getString("symbol"),d.getString("timeframe"),d.getString("adjustment"));
                    if (d.getDate("end") != null) enqueue(new Job(series,d.getDate("start").toInstant(),
                            d.getDate("end").toInstant(),3,true));
                },e -> error = "Sync recovery unavailable");
    }

    private synchronized void enqueue(Job job) {
        if (queue.size() >= 8192 && !queue.containsKey(job.id())) {
            if (job.priority > 1) return;
            var victim = queue.values().stream().filter(j -> j.priority > 1).findFirst();
            if (victim.isEmpty()) return;
            queue.remove(victim.get().id());
        }
        queue.merge(job.id(),job,(a,b) -> new Job(a.series,a.start,a.end.isAfter(b.end) ? a.end : b.end,
                Math.min(a.priority,b.priority),a.refresh || b.refresh));
    }

    Mono<String> status(Series series, Instant from, Instant to) {
        var end = cutoff(series.timeframe());
        var jobs = windows(series,from,to.isBefore(end) ? to : end,0,false);
        boolean outside = from.isBefore(limit(series.timeframe()));
        return Flux.fromIterable(jobs).concatMap(job -> store.db.findById(job.id(),Document.class,SYNC)
                .defaultIfEmpty(new Document()).map(d -> {
                    if (covered(d,job)) return "COMPLETED";
                    if (!enabled()) return "STALE";
                    var tried = d.getDate("lastAttempt");
                    if (("FAILED".equals(d.getString("status")) || "PARTIAL".equals(d.getString("status"))) && tried != null
                            && tried.toInstant().plusSeconds(60).isAfter(Instant.now())) return "FAILED";
                    enqueue(job);
                    return "SYNCING";
                })).collectList().map(states -> states.contains("SYNCING") ? "SYNCING"
                        : states.contains("FAILED") ? "FAILED" : states.contains("STALE") ? "STALE"
                        : outside ? "PARTIAL" : "COMPLETED");
    }

    static boolean covered(Document d, Job job) {
        var through = d.getDate("through");
        return through != null && !through.toInstant().isBefore(job.end);
    }

    @Scheduled(fixedDelay = 200)
    synchronized void drain() {
        if (!enabled()) return;
        while (running.size() < Math.clamp(config.getHistory().getMaxConcurrency(),1,12)) {
            var choice = queue.values().stream().filter(j -> !running.contains(j.id()))
                    .min(Comparator.comparingInt(Job::priority));
            if (choice.isEmpty()) return;
            var job = choice.get();
            queue.remove(job.id());
            running.add(job.id());
            long started = System.nanoTime();
            client.telemetry.trace("market.history.sync", store.ready.then(Mono.defer(() -> execute(job)))).doFinally(signal -> {
                client.metrics.timer("alpaca.history.sync.duration").record(System.nanoTime()-started, TimeUnit.NANOSECONDS);
                synchronized (this) { running.remove(job.id()); }
            }).subscribe(null,e -> {
                error = "History synchronization failed";
                client.metrics.counter("alpaca.history.sync.failures").increment();
            });
        }
    }

    Mono<Void> execute(Job job) {
        var s = job.series;
        var now = Instant.now();
        var id = query(where("_id").is(job.id()));
        return store.db.upsert(id,new Update().setOnInsert("series",s.id()).setOnInsert("symbol",s.symbol())
                .setOnInsert("start",job.start).setOnInsert("status","PENDING")
                .setOnInsert("feed",s.feed()).setOnInsert("timeframe",s.timeframe())
                .setOnInsert("adjustment",s.adjustment()).max("end",job.end)
                .setOnInsert("lease",Instant.EPOCH),SYNC).then(Mono.defer(() -> {
            var criteria = where("_id").is(job.id()).and("lease").lte(now);
            if (!job.refresh) criteria.orOperator(where("through").exists(false),where("through").lt(job.end));
            return store.db.findAndModify(query(criteria),new Update().set("lease",now.plusSeconds(360))
                    .set("status","RUNNING").set("lastAttempt",now),FindAndModifyOptions.options().returnNew(true),
                    Document.class,SYNC);
        })).flatMap(doc -> {
            Instant from = job.start;
            if (doc.getDate("through") != null) {
                Instant through = doc.getDate("through").toInstant();
                if (!job.refresh) from = through;
                else if (job.priority > 0 && job.priority < 7) {
                    // Never advance past a gap. Only re-fetch the overlap for scheduled corrections.
                    Instant overlap = job.end.minus(s.timeframe().equals("1D") ? 2 : 1,ChronoUnit.DAYS);
                    if (overlap.isAfter(from)) from = through.isBefore(overlap) ? through : overlap;
                }
            }
            String frame = switch (s.timeframe()) { case "1m" -> "1Min"; case "5m" -> "5Min"; default -> "1Day"; };
            var count = new AtomicLong();
            var success = new Update();
            return client.pages(List.of(s.symbol()),frame,s.adjustment(),from,job.end)
                    .concatMapIterable(page -> page.path(s.symbol()).values()).map(Bar::parse)
                    .buffer(1000).concatMap(batch -> store.write(s,batch).doOnSuccess(v -> {
                        if (count.getAndAdd(batch.size()) == 0) success.min("earliest",batch.getFirst().timestamp());
                        success.max("latest",batch.getLast().timestamp());
                    }),1).then().timeout(Duration.ofMinutes(5))
                    .then(Mono.defer(() -> store.db.updateFirst(id,success.max("through",job.end)
                            .set("lastSuccessfulSync",Instant.now()).set("status","COMPLETED")
                            .set("lease",Instant.EPOCH).set("failureCount",0).unset("lastError")
                            .inc("recordsProcessed",count.get()),SYNC)))
                    .doOnSuccess(v -> lastSuccess = Instant.now())
                    .onErrorResume(e -> store.db.updateFirst(id,new Update().set("lease",Instant.EPOCH)
                            .inc("failureCount",1).set("status",count.get() > 0 ? "PARTIAL" : "FAILED")
                            .set("lastError","Download or storage failure"),SYNC).then(Mono.error(e))).then();
        });
    }
}
