package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.ipo.DocumentStore.TRACKING;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

import com.markews.data_ingestion.upstox.UpstoxIpos;
import jakarta.annotation.PreDestroy;
import org.bson.Document;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
@DocumentsEnabled
class DocumentBackfill {
    private static final String ID = "#backfill";
    private static final org.slf4j.Logger log = LoggerFactory.getLogger(DocumentBackfill.class);
    private final DocumentStore store;
    private final DocumentDiscovery discovery;
    private final UpstoxIpos ipos;
    private final IpoDocumentProperties.Backfill config;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());
    private final AtomicBoolean running = new AtomicBoolean();

    DocumentBackfill(DocumentStore store, DocumentDiscovery discovery, UpstoxIpos ipos, IpoDocumentProperties config) {
        this.store = store;
        this.discovery = discovery;
        this.ipos = ipos;
        this.config = config.backfill();
    }

    void start() {
        try {
            store.db.upsert(query(where("_id").is(ID).and("active").ne(true)), new Update().set("active", true)
                    .set("due", Instant.now()).set("stage", 0).set("page", 1).set("visited", 0)
                    .set("queued", 0).set("failed", 0).set("startedAt", Instant.now()).unset("completedAt"), TRACKING);
        } catch (DuplicateKeyException alreadyRunning) {
            // An active cursor is resumable and must not be reset by a second request.
        }
    }

    Map<String, Object> statistics() {
        var cursor = store.db.findById(ID, Document.class, TRACKING);
        if (cursor == null) return Map.of("active", false);
        cursor.remove("_id");
        cursor.remove("lease");
        return cursor;
    }

    @Scheduled(initialDelayString = "${market-pulse.ipo.documents.backfill.batch-delay}",
               fixedDelayString = "${market-pulse.ipo.documents.backfill.batch-delay}")
    void tick() {
        if (!ipos.configured() || !running.compareAndSet(false, true)) return;
        TraceTasks.submit(worker, () -> {
            try {
                if (config.enabled() && !store.db.exists(query(where("_id").is(ID)), TRACKING)) start();
                batch();
            } catch (RuntimeException error) {
                log.warn("IPO backfill deferred");
            } finally { running.set(false); }
        });
    }

    void batch() {
        String lease = UUID.randomUUID().toString();
        var due = query(where("_id").is(ID).and("active").is(true).and("due").lte(Instant.now()));
        var row = store.db.findAndModify(due, new Update().set("lease", lease)
                .set("due", Instant.now().plusSeconds(60L + config.batchSize() * 15L)), Document.class, TRACKING);
        if (row == null) return;
        int stage = row.getInteger("stage"), page = row.getInteger("page");
        var batch = ipos.catalogPage(DocumentDiscovery.LIFECYCLE.get(stage), page, config.batchSize());
        int failed = 0, queued = 0;
        for (var ipo : batch.items()) {
            try {
                queued += discovery.discover(ipos.fetchDetail(ipo.id()), false, true);
            } catch (RuntimeException error) {
                if (error instanceof ResponseStatusException e && (e.getStatusCode().value() == 429
                        || e.getStatusCode().value() == 412)) throw e;
                log.warn("IPO backfill issuer failed ipoId={}", ipo.id());
                failed++;
            }
        }
        var update = new Update().inc("visited", batch.items().size()).inc("queued", queued).inc("failed", failed)
                .unset("lease").set("due", Instant.now().plus(config.batchDelay()));
        if (page < batch.totalPages()) update.inc("page", 1);
        else if (stage + 1 < DocumentDiscovery.LIFECYCLE.size()) update.inc("stage", 1).set("page", 1);
        else update.set("active", false).set("completedAt", Instant.now());
        store.db.updateFirst(query(where("_id").is(ID).and("lease").is(lease)), update, TRACKING);
    }

    @PreDestroy
    void shutdown() { worker.shutdownNow(); }
}
