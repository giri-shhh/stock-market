package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.ipo.DocumentStore.TRACKING;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.*;
import java.util.List;
import java.util.concurrent.*;

import com.markews.data_ingestion.upstox.UpstoxIpos;
import jakarta.annotation.PreDestroy;
import org.bson.Document;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
@DocumentsEnabled
class DocumentDiscovery {
    static final List<String> LIFECYCLE = List.of("open", "upcoming", "closed", "listed");
    private static final org.slf4j.Logger log = LoggerFactory.getLogger(DocumentDiscovery.class);
    private final DocumentStore store;
    private final DocumentQueue queue;
    private final UpstoxIpos ipos;
    private final IpoDocumentProperties config;
    private final ThreadPoolExecutor events = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(256), Thread.ofVirtual().factory(),
            (task, executor) -> log.warn("IPO discovery backlog full, deferring to scheduled discovery"));

    DocumentDiscovery(DocumentStore store, DocumentQueue queue, UpstoxIpos ipos, IpoDocumentProperties config) {
        this.store = store;
        this.queue = queue;
        this.ipos = ipos;
        this.config = config;
    }

    @EventListener
    void listed(UpstoxIpos.Listed page) {
        if (config.discovery().enabled()) TraceTasks.execute(events, () -> safely(() -> page.items().forEach(this::observe)));
    }

    @EventListener
    void fetched(UpstoxIpos.Detail detail) {
        if (config.discovery().enabled()) TraceTasks.execute(events, () -> safely(() -> discover(detail, false, false)));
    }

    private void safely(Runnable task) {
        try { task.run(); }
        catch (RuntimeException failure) { log.warn("IPO discovery deferred errorCode=DATABASE_ERROR"); }
    }

    private int priority(String status) {
        return switch (String.valueOf(status)) {
            case "open" -> 100;
            case "upcoming" -> 80;
            case "closed" -> 60;
            case "listed" -> 40;
            default -> 10;
        };
    }

    private boolean recent(LocalDate date) {
        return date != null && date.plusDays(config.discovery().listedTrackingDays())
                .isAfter(LocalDate.now(ZoneId.of("Asia/Kolkata")));
    }

    void observe(UpstoxIpos.Ipo ipo) {
        boolean eligible = priority(ipo.status()) >= 80 || recent(ipo.biddingEnd());
        var update = new Update().set("issuer", true).set("priority", priority(ipo.status()))
                .setOnInsert("lifecycle", ipo.status());
        if (eligible) update.setOnInsert("nextCheck", Instant.now());
        store.db.upsert(query(where("_id").is(ipo.id())), update, TRACKING);
        if (eligible) store.db.updateFirst(query(where("_id").is(ipo.id()).orOperator(
                        where("lifecycle").ne(ipo.status()), where("nextCheck").exists(false))),
                new Update().set("lifecycle", ipo.status()).unset("failures").set("nextCheck", Instant.now()), TRACKING);
    }

    int discover(UpstoxIpos.Detail detail, boolean force, boolean backfill) {
        var ipo = detail.ipo();
        var interval = config.discovery().interval(ipo.status());
        int rank = priority(ipo.status());
        boolean track = rank >= 80 || (rank >= 40 && recent(detail.listingDate() == null ? ipo.biddingEnd() : detail.listingDate()));
        if (!track) rank = 10;
        int queued = 0;
        if (queue.enqueue(ipo.id(), ipo.name(), IpoDocument.Type.RHP, detail.rhpUrl(), rank, interval, force, backfill)) queued++;
        if (queue.enqueue(ipo.id(), ipo.name(), IpoDocument.Type.DRHP, detail.drhpUrl(), rank, interval, force, backfill)) queued++;
        var update = new Update().set("issuer", true).set("lifecycle", ipo.status()).set("priority", rank)
                .set("checkedAt", Instant.now()).unset("failures");
        if (track && config.discovery().enabled()) update.set("nextCheck", Instant.now().plus(interval));
        else update.unset("nextCheck");
        store.db.upsert(query(where("_id").is(ipo.id())), update, TRACKING);
        return queued;
    }

    void request(String id, boolean force) {
        if (!id.matches("[a-z0-9][a-z0-9-]{0,159}") || id.equals("orders"))
            throw new ResponseStatusException(org.springframework.http.HttpStatus.BAD_REQUEST);
        store.db.upsert(query(where("_id").is(id)), new Update().set("issuer", true).set("manual", true).unset("failures")
                .set("force", force).set("nextCheck", Instant.now()).setOnInsert("priority", 10), TRACKING);
    }

    @Scheduled(initialDelayString = "30s", fixedDelayString = "15s")
    void tick() {
        if (!ipos.configured() || !scanning.compareAndSet(false, true)) return;
        TraceTasks.submit(scanner, () -> {
            try {
                safely(() -> {
                    store.ensureIndexes();
                    if (config.discovery().enabled()) scanCatalog();
                    for (int i = 0; i < config.processing().batchSize(); i++) {
                        if (!ipos.configured() || !checkOne()) break;
                    }
                });
            } finally { scanning.set(false); }
        });
    }

    private final java.util.concurrent.atomic.AtomicBoolean scanning = new java.util.concurrent.atomic.AtomicBoolean();
    private final ExecutorService scanner = Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());

    private void scanCatalog() {
        for (String status : LIFECYCLE) {
            String id = "#catalog-" + status;
            store.db.upsert(query(where("_id").is(id)), new Update().setOnInsert("due", Instant.EPOCH), TRACKING);
            var scan = store.db.findAndModify(query(where("_id").is(id).and("due").lte(Instant.now())),
                    new Update().set("due", Instant.now().plusSeconds(120)), Document.class, TRACKING);
            if (scan == null) continue;
            int page = scan.getInteger("page", 1);
            try {
                var batch = ipos.catalogPage(status, page, 30);
                batch.items().forEach(this::observe);
                boolean more = priority(status) >= 80 && page < batch.totalPages();
                store.db.updateFirst(query(where("_id").is(id)), new Update().set("page", more ? page + 1 : 1)
                        .set("due", more ? Instant.now() : Instant.now().plus(config.discovery().interval(status))), TRACKING);
            } catch (ResponseStatusException unavailable) {
                log.warn("Upstox IPO catalog deferred status={}", unavailable.getStatusCode().value());
            }
            break;
        }
    }

    private boolean checkOne() {
        var due = where("issuer").is(true).and("nextCheck").lte(Instant.now());
        if (!config.discovery().enabled()) due.and("manual").is(true);
        var row = store.db.findAndModify(query(due).with(Sort.by(Sort.Direction.DESC, "manual", "priority").and(Sort.by("nextCheck"))),
                new Update().set("nextCheck", Instant.now().plusSeconds(120)), FindAndModifyOptions.options(), Document.class, TRACKING);
        if (row == null) return false;
        String id = row.getString("_id");
        try {
            discover(ipos.fetchDetail(id), row.getBoolean("force", false), false);
            store.db.updateFirst(query(where("_id").is(id)), new Update().unset("manual").unset("force"), TRACKING);
        } catch (RuntimeException failure) {
            int attempts = row.getInteger("failures", 0) + 1;
            var update = new Update().inc("failures", 1);
            if (attempts >= config.retry().maxAttempts()) update.unset("nextCheck").unset("manual");
            else update.set("nextCheck", Instant.now().plusSeconds(120L * attempts));
            store.db.updateFirst(query(where("_id").is(id)), update, TRACKING);
            log.warn("IPO discovery deferred ipoId={} attemptCount={}", id, attempts);
            if (failure instanceof ResponseStatusException error && error.getStatusCode().value() == 429) return false;
        }
        return true;
    }

    @PreDestroy
    void shutdown() {
        events.shutdownNow();
        scanner.shutdownNow();
    }
}
