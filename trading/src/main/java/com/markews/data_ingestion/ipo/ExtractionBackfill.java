package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.ipo.DocumentStore.TRACKING;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

import jakarta.annotation.PreDestroy;
import org.bson.Document;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@Component
@DocumentsEnabled
class ExtractionBackfill {
    static final String ID = "#extraction-backfill";
    private final ExtractionStore store;
    private final ExtractionProperties config;
    private final ExtractionQueue queue;
    private final AtomicBoolean busy = new AtomicBoolean();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(Thread.ofVirtual().factory());

    ExtractionBackfill(ExtractionStore store, ExtractionProperties config, ExtractionQueue queue) {
        this.store = store;
        this.config = config;
        this.queue = queue;
    }

    void start(String ipoId) {
        if (!config.enabled()) throw new ResponseStatusException(SERVICE_UNAVAILABLE);
        if (ipoId != null && !ipoId.matches("[a-z0-9][a-z0-9-]{0,159}")) throw new ResponseStatusException(BAD_REQUEST);
        try {
            // Snapshot the open issuers once so a lifecycle change cannot skip a document between passes.
            var priority = query(where("issuer").is(true).and("priority").gte(100)).limit(500);
            priority.fields().include("_id");
            var open = ipoId == null ? store.db.find(priority, Document.class, TRACKING).stream()
                    .map(d -> d.getString("_id")).toList() : List.<String>of();
            store.db.upsert(query(where("_id").is(ID).and("active").ne(true)), new Update()
                    .set("active", true).set("ipoId", ipoId).set("due", Instant.now()).set("startedAt", Instant.now())
                    .set("openIssuers", open).set("openFirst", !open.isEmpty())
                    .set("visited", 0).set("queued", 0).set("failed", 0).set("cursor", "").unset("completedAt"), TRACKING);
        } catch (DuplicateKeyException running) {
            throw new ResponseStatusException(CONFLICT, "Extraction backfill already running");
        }
        tick();
    }

    @Scheduled(initialDelayString = "${market-pulse.ipo.extraction.backfill.batch-delay}",
               fixedDelayString = "${market-pulse.ipo.extraction.backfill.batch-delay}")
    void tick() {
        if (!config.enabled() || !busy.compareAndSet(false, true)) return;
        TraceTasks.submit(worker, () -> {
            try {
                if (config.backfill().enabled() && !store.db.exists(query(where("_id").is(ID)), TRACKING)) start(null);
                batch();
            } catch (RuntimeException e) {
                LoggerFactory.getLogger(getClass()).warn("IPO extraction backfill deferred");
            } finally { busy.set(false); }
        });
    }

    void batch() {
        String lease = UUID.randomUUID().toString();
        var row = store.db.findAndModify(query(where("_id").is(ID).and("active").is(true).and("due").lte(Instant.now())),
                new Update().set("due", Instant.now().plusSeconds(180)).set("lease", lease), Document.class, TRACKING);
        if (row == null) return;
        var filter = where("downloadStatus").is("AVAILABLE").and("_id").gt(row.getString("cursor"));
        if (row.getString("ipoId") != null) filter.and("ipoId").is(row.getString("ipoId"));
        var open = row.getList("openIssuers", String.class, List.of());
        boolean openFirst = row.getBoolean("openFirst", false);
        if (!open.isEmpty()) {
            if (openFirst) filter.and("ipoId").in(open);
            else filter.and("ipoId").nin(open);
        }
        var docs = store.db.find(query(filter).with(Sort.by("_id")).limit(config.backfill().batchSize()), IpoDocument.class);
        int queued = 0, failed = 0;
        for (var doc : docs) {
            try { if (queue.enqueue(doc.id(), "extract")) queued++; }
            catch (RuntimeException e) { failed++; }
        }
        var update = new Update().inc("visited", docs.size()).inc("queued", queued).inc("failed", failed)
                .unset("lease").set("due", Instant.now().plus(config.backfill().batchDelay()));
        if (docs.size() < config.backfill().batchSize()) {
            if (openFirst) update.set("cursor", "").set("openFirst", false);
            else update.set("active", false).set("completedAt", Instant.now());
        }
        else update.set("cursor", docs.getLast().id());
        store.db.updateFirst(query(where("_id").is(ID).and("lease").is(lease)), update, TRACKING);
    }

    @PreDestroy
    void shutdown() { worker.shutdownNow(); }
}
