package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.IpoDocumentJob.State.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class DocumentQueue {
    private static final int SOURCE_REVISION = 1;
    private final DocumentStore store;
    private final MongoTemplate db;
    private final IpoDocumentProperties config;

    DocumentQueue(DocumentStore store, IpoDocumentProperties config) {
        this.store = store;
        this.db = store.db;
        this.config = config;
    }

    boolean enqueue(String id, String company, IpoDocument.Type type, String url, int priority,
                    Duration interval, boolean force, boolean backfill) {
        if (url == null || url.isBlank()) return false;
        store.ensureIndexes();
        String key = id + ":" + type;
        var old = db.findById(key, IpoDocumentJob.class);
        Instant now = Instant.now();
        var match = where("_id").is(key);
        if (old != null) {
            if (old.status == RUNNING) {
                if (!url.equals(old.sourceUrl) || old.pendingUrl != null) {
                    // A newer discovery must survive the running worker's terminal update.
                    var running = query(match.and("lockedBy").is(old.lockedBy));
                    if (db.updateFirst(running, new Update().set("pendingUrl", url.equals(old.sourceUrl) ? null : url)
                            .set("priority", priority), IpoDocumentJob.class).getMatchedCount() == 0)
                        return enqueue(id, company, type, url, priority, interval, force, backfill);
                }
                return false;
            }
            if ((old.status == QUEUED || old.status == RETRY_PENDING) && url.equals(old.sourceUrl)) {
                db.updateFirst(query(match.and("status").is(old.status)), new Update().set("priority", priority), IpoDocumentJob.class);
                return false;
            }
            if (!force && url.equals(old.sourceUrl) && !newlySupported(old)) {
                if (old.status == FAILED && old.errorCode != null && !old.retryable) return false;
                if (backfill && old.documentId != null) return false;
                if (old.createdAt.plus(interval).isAfter(now)) return false;
            }
            match.and("updatedAt").is(old.updatedAt).and("status").is(old.status);
        }
        var kind = old == null || old.documentId == null ? IpoDocumentJob.Kind.DOWNLOAD
                : force ? IpoDocumentJob.Kind.VERIFY : IpoDocumentJob.Kind.REFRESH;
        var update = new Update().set("ipoId", id).set("documentType", type).set("sourceUrl", url)
                .set("companyName", company).set("jobType", kind).set("priority", priority).set("sourceRevision", SOURCE_REVISION)
                .set("createdAt", now).set("updatedAt", now).set("attemptCount", 0).set("maxAttempts", config.retry().maxAttempts())
                .set("status", QUEUED).set("downloadStatus", IpoDocument.Status.QUEUED)
                .set("progress", 0).set("downloadedBytes", 0).unset("totalBytes").unset("errorCode").unset("errorMessage")
                .unset("startedAt").unset("completedAt").unset("pendingUrl").set("nextRetryAt", now);
        try {
            if (old == null) {
                // Insert-only upsert keeps concurrent callers from resetting already claimed work.
                match.and("status").exists(false);
                return db.upsert(query(match), update, IpoDocumentJob.class).getUpsertedId() != null;
            }
            return db.updateFirst(query(match), update, IpoDocumentJob.class).getModifiedCount() == 1;
        } catch (DuplicateKeyException concurrent) {
            return false;
        }
    }

    // Retry permanent failures once on rediscovery when the resolver gains support for the source.
    private boolean newlySupported(IpoDocumentJob old) {
        if (old.status != FAILED || old.sourceRevision >= SOURCE_REVISION || old.errorCode == null) return false;
        try {
            var uri = java.net.URI.create(old.sourceUrl);
            if (uri.getHost() == null || !config.download().allowedHosts().contains(uri.getHost().toLowerCase(java.util.Locale.ROOT)))
                return false;
            return switch (old.errorCode) {
                case UNTRUSTED_HOST -> true;
                case INVALID_URL, INVALID_PDF -> ProspectusClient.filing(uri)
                        || "www.sebi.gov.in".equalsIgnoreCase(uri.getHost()) && "/web/".equals(uri.getPath());
                default -> false;
            };
        } catch (IllegalArgumentException invalid) { return false; }
    }

    void resumeChanges() {
        var changed = query(where("pendingUrl").ne(null).and("status").ne(RUNNING)).limit(config.processing().batchSize());
        for (var j : db.find(changed, IpoDocumentJob.class)) {
            db.updateFirst(query(where("_id").is(j.id).and("pendingUrl").is(j.pendingUrl).and("status").is(j.status)),
                    new Update().set("sourceUrl", j.pendingUrl).set("sourceRevision", SOURCE_REVISION)
                            .unset("pendingUrl").set("attemptCount", 0)
                            .set("jobType", j.documentId == null ? IpoDocumentJob.Kind.DOWNLOAD : IpoDocumentJob.Kind.REFRESH)
                            .set("status", QUEUED).set("downloadStatus", IpoDocument.Status.QUEUED)
                            .set("nextRetryAt", Instant.now()).unset("completedAt").unset("errorCode").unset("errorMessage")
                            .set("progress", 0).set("downloadedBytes", 0).unset("totalBytes"), IpoDocumentJob.class);
        }
    }

    IpoDocumentJob claim() {
        Instant now = Instant.now();
        var expired = where("status").is(RUNNING).and("lockedUntil").lte(now);
        var due = where("status").in(QUEUED, RETRY_PENDING).and("nextRetryAt").lte(now);
        var query = query(new Criteria().orOperator(expired, due))
                .with(Sort.by(Sort.Direction.DESC, "priority").and(Sort.by("createdAt")));
        return db.findAndModify(query, new Update().set("lockedBy", UUID.randomUUID().toString())
                .set("lockedUntil", now.plus(config.processing().lockDuration())).set("startedAt", now).set("updatedAt", now)
                .set("status", RUNNING).set("downloadStatus", IpoDocument.Status.DOWNLOADING).inc("attemptCount", 1)
                .unset("errorCode").unset("errorMessage").unset("nextRetryAt").set("downloadedBytes", 0)
                .set("progress", 0).unset("totalBytes"), FindAndModifyOptions.options().returnNew(true), IpoDocumentJob.class);
    }

    void ownedUpdate(IpoDocumentJob job, Update update) {
        Instant now = Instant.now();
        var owned = query(where("_id").is(job.id).and("lockedBy").is(job.lockedBy)
                .and("status").is(RUNNING).and("lockedUntil").gt(now));
        if (db.updateFirst(owned, update.set("updatedAt", now), IpoDocumentJob.class).getMatchedCount() != 1)
            throw new IllegalStateException("Lease lost");
    }

    void heartbeat(IpoDocumentJob job) {
        ownedUpdate(job, new Update().set("lockedUntil", Instant.now().plus(config.processing().lockDuration())));
    }

    void complete(IpoDocumentJob job, IpoDocument document) {
        ownedUpdate(job, released().set("documentId", document.id()).set("repairPending", true)
                .set("status", COMPLETED).set("completedAt", Instant.now()).set("progress", 100)
                .set("downloadStatus", IpoDocument.Status.AVAILABLE));
    }

    private Update released() {
        return new Update().unset("lockedUntil").unset("lockedBy");
    }

    void fail(IpoDocumentJob job, DocumentFailure error) {
        boolean retry = error.transientFailure && job.attemptCount < job.maxAttempts;
        var status = retry ? IpoDocument.Status.RETRY_PENDING : error.invalid()
                ? IpoDocument.Status.INVALID_DOCUMENT : IpoDocument.Status.FAILED;
        var update = released().set("status", retry ? RETRY_PENDING : FAILED).set("downloadStatus", status)
                .set("retryable", error.transientFailure).set("errorCode", error.code).set("errorMessage", error.getMessage());
        if (retry) {
            long max = config.retry().maxDelay().toMillis();
            double delay = config.retry().initialDelay().toMillis() * Math.pow(5, job.attemptCount - 1);
            Instant next = Instant.now().plusMillis((long) Math.min(max, delay * ThreadLocalRandom.current().nextDouble(.9, 1.1)));
            update.set("nextRetryAt", error.retryAfter != null && error.retryAfter.isAfter(next) ? error.retryAfter : next);
        } else update.set("completedAt", Instant.now());
        ownedUpdate(job, update);
    }
}
