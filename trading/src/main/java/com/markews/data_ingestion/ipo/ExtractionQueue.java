package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.IpoDocument.Extraction.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.http.HttpStatus.CONFLICT;
import static org.springframework.http.HttpStatus.NOT_FOUND;
import static org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import io.micrometer.core.instrument.MeterRegistry;
import org.bson.Document;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
@DocumentsEnabled
class ExtractionQueue {
    private final ExtractionStore store;
    private final ExtractionProperties config;
    private final MeterRegistry metrics;
    private final Duration lock;
    final String hash;

    ExtractionQueue(ExtractionStore store, ExtractionProperties config, MeterRegistry metrics,
                    IpoDocumentProperties documents) throws IOException {
        this.store = store;
        this.config = config;
        this.metrics = metrics;
        lock = documents.processing().lockDuration();
        String identity = List.of(config.text(), config.ocr(), config.sections(), config.tables(), config.quality(),
                PdfValidation.checksum(SectionDetector.PATTERNS.getInputStream())).toString();
        hash = PdfValidation.checksum(new ByteArrayInputStream(identity.getBytes(StandardCharsets.UTF_8)));
    }

    private int priority(IpoDocument doc) {
        var issuer = store.db.findById(doc.ipoId(), Document.class, DocumentStore.TRACKING);
        int rank = issuer == null ? 10 : issuer.getInteger("priority", 10);
        return switch (doc.documentType()) {
            case RHP -> rank;
            case ADDENDUM, CORRIGENDUM -> 75;
            case DRHP -> 70;
            default -> Math.min(rank, 60);
        };
    }

    boolean enqueue(String id, String action) {
        if (!config.enabled()) throw new ResponseStatusException(SERVICE_UNAVAILABLE, "Extraction disabled");
        store.indexes();
        var db = store.db;
        var doc = db.findById(id, IpoDocument.class);
        if (doc == null) throw new ResponseStatusException(NOT_FOUND, "DOCUMENT_NOT_FOUND");
        if (doc.downloadStatus() != IpoDocument.Status.AVAILABLE)
            throw new ResponseStatusException(CONFLICT, "DOCUMENT_NOT_AVAILABLE");
        var matching = where("documentId").is(id).and("documentChecksum").is(doc.checksum())
                .and("extractorVersion").is(config.extractorVersion()).and("configurationHash").is(hash)
                .and("published").is(true);
        if (action.equals("extract") && db.exists(query(matching), Run.class)) {
            metrics.counter("ipo.extraction.duplicate.skipped").increment();
            return false;
        }
        Run r = new Run();
        r.id = UUID.randomUUID().toString();
        r.documentId = id;
        r.documentChecksum = doc.checksum();
        r.documentVersion = doc.version();
        r.documentType = doc.documentType();
        r.ipoId = doc.ipoId();
        r.totalPages = doc.totalPages();
        r.status = QUEUED;
        r.action = action;
        r.createdAt = Instant.now();
        r.configurationHash = hash;
        r.extractorVersion = config.extractorVersion();
        r.priority = priority(doc);
        r.outstanding = true;
        if (!action.equals("extract") && !action.equals("reprocess")) {
            var source = db.findOne(query(where("documentId").is(id).and("published").is(true))
                    .with(Sort.by(Sort.Direction.DESC, "completedAt")), Run.class);
            if (source == null) throw new ResponseStatusException(CONFLICT, "No prior extraction");
            r.sourceRun = source.id;
        }
        try { db.insert(r); }
        catch (DuplicateKeyException busy) {
            metrics.counter("ipo.extraction.duplicate.skipped").increment();
            return false;
        }
        project(id);
        return true;
    }

    void project(String id) {
        var latest = store.latest(id);
        if (latest != null) store.db.updateFirst(query(where("_id").is(id).and("checksum").is(latest.documentChecksum)),
                new Update().set("extractionStatus", latest.status).set("extractionIdentity",
                        latest.extractorVersion + ":" + latest.configurationHash).unset("extractionPending"), IpoDocument.class);
    }

    void reconcile(boolean full) {
        store.indexes();
        Criteria candidates = where("extractionPending").is(true);
        if (full) candidates = new Criteria().orOperator(candidates,
                where("extractionIdentity").exists(true).ne(config.extractorVersion() + ":" + hash),
                where("extractionStatus").in("QUEUED", "PROCESSING"),
                where("active").is(true).and("extractionIdentity").exists(false)
                        .and("downloadedAt").gte(Instant.now().minus(Duration.ofDays(7))));
        var q = query(candidates.and("downloadStatus").is("AVAILABLE")).with(Sort.by(Sort.Direction.DESC, "extractionPriority"));
        try (var documents = store.db.stream(full ? q.cursorBatchSize(20) : q.limit(20), IpoDocument.class)) {
            documents.forEach(d -> {
                try {
                    if (d.extractionStatus() != QUEUED && d.extractionStatus() != PROCESSING || store.latest(d.id()) == null)
                        enqueue(d.id(), "extract");
                    project(d.id());
                } catch (RuntimeException failed) {
                    org.slf4j.LoggerFactory.getLogger(getClass()).warn("IPO reconciliation deferred documentId={}", d.id());
                }
            });
        }
    }

    Run claim() {
        var now = Instant.now();
        var q = query(where("outstanding").is(true).orOperator(where("status").is("QUEUED"), where("lockedUntil").lt(now)))
                .with(Sort.by(Sort.Direction.DESC, "priority").and(Sort.by("createdAt")));
        var update = new Update().set("lease", UUID.randomUUID().toString()).set("lockedUntil", now.plus(lock))
                .set("status", PROCESSING).inc("attempts", 1);
        var run = store.db.findAndModify(q, update, FindAndModifyOptions.options().returnNew(true), Run.class);
        if (run != null) {
            if (run.startedAt == null) run.startedAt = now;
            checkpoint(run);
            project(run.documentId);
        }
        return run;
    }

    private Query owned(Run r) {
        return query(where("_id").is(r.id).and("lease").is(r.lease).and("outstanding").is(true)
                .and("lockedUntil").gt(Instant.now()));
    }

    void stageOnly(Run r, Stage stage) {
        if (store.db.updateFirst(owned(r), new Update().set("currentStage", stage), Run.class)
                .getMatchedCount() == 0) throw new IllegalStateException("Lost extraction lease");
    }

    void renew(Run r) {
        if (store.db.updateFirst(owned(r), new Update().set("lockedUntil", Instant.now().plus(lock)), Run.class)
                .getMatchedCount() == 0) throw new IllegalStateException("Lost extraction lease");
    }

    void checkpoint(Run r) {
        Document fields = new Document();
        store.db.getConverter().write(r, fields);
        Update update = new Update();
        fields.forEach((key, value) -> {
            if (!Set.of("_id", "_class", "lease", "lockedUntil").contains(key)) update.set(key, value);
        });
        if (!r.outstanding) update.unset("lease").unset("lockedUntil");
        if (store.db.updateFirst(owned(r), update, Run.class).getMatchedCount() == 0)
            throw new IllegalStateException("Lost extraction lease");
    }
}
