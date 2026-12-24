package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.IpoDocument.Status.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.io.IOException;
import java.nio.file.Files;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class DocumentVersions {
    private final DocumentStore store;
    private final DocumentQueue queue;
    private final ProspectusClient client;
    private final PdfValidation validation;
    private final IpoDocumentStorage storage;
    private final MeterRegistry metrics;

    DocumentVersions(DocumentStore store, DocumentQueue queue, ProspectusClient client, PdfValidation validation,
                     IpoDocumentStorage storage, MeterRegistry metrics) {
        this.store = store;
        this.queue = queue;
        this.client = client;
        this.validation = validation;
        this.storage = storage;
        this.metrics = metrics;
    }

    private Criteria pair(IpoDocumentJob job) {
        return where("ipoId").is(job.ipoId).and("documentType").is(job.documentType);
    }

    IpoDocument process(IpoDocumentJob job) throws IOException {
        var previous = store.document(job.ipoId, job.documentId);
        if (previous != null && !storage.exists(previous.storageKey())) previous = null;
        var latest = store.db.findOne(query(pair(job)).with(Sort.by(Sort.Direction.DESC, "version")), IpoDocument.class);
        // A validated reservation owns its key before any filesystem publication, even across a crash.
        if (latest != null && latest.downloadStatus() == DOWNLOADED && job.sourceUrl.equals(latest.sourceUrl())
                && storage.exists(latest.storageKey()) && latest.checksum().equals(PdfValidation.checksum(
                        storage.retrieve(latest.storageKey()).getInputStream()))) {
            return publish(job, latest, new ProspectusClient.Response(latest.etag(), latest.lastModified(), false, null));
        }
        if (job.attemptCount > job.maxAttempts) throw new DocumentFailure(DocumentFailure.Code.NETWORK_ERROR, true, null);
        var temp = storage.temporaryFile();
        try {
            var response = client.download(job.sourceUrl, previous, temp, (bytes, total) ->
                    queue.ownedUpdate(job, new Update().set("downloadedBytes", bytes).set("totalBytes", total)
                            .set("progress", total == null || total <= 0 ? 0 : Math.min(99, bytes * 100 / total))));
            if (response.unchanged()) {
                metrics.counter("ipo.document.duplicate.skipped").increment();
                return publish(job, previous, response);
            }
            long bytes = Files.size(temp);
            metrics.counter("ipo.document.download.bytes").increment(bytes);
            queue.ownedUpdate(job, new Update().set("downloadStatus", VALIDATING).set("downloadedBytes", bytes));
            var result = validation.validate(temp);
            IpoDocument document = store.db.findOne(query(pair(job).and("checksum").is(result.checksum())), IpoDocument.class);
            queue.heartbeat(job);
            if (document == null) {
                int version = latest == null ? 1 : latest.version() + 1;
                Instant now = Instant.now();
                document = new IpoDocument(UUID.randomUUID().toString(), job.ipoId, job.companyName, job.documentType,
                        version, "UPSTOX", job.sourceUrl, List.of(job.sourceUrl), "LOCAL",
                        storage.key(job.ipoId, job.documentType, version), job.ipoId + "-" + job.documentType + "-v" + version + ".pdf",
                        "application/pdf", bytes, result.checksum(), "SHA-256", response.etag(), response.modified(),
                        result.pages(), DOWNLOADED, IpoDocument.Extraction.NOT_STARTED, false,
                        job.documentType == IpoDocument.Type.DRHP, job.createdAt, now, now, now, now);
                store.db.insert(document);
            } else metrics.counter("ipo.document.duplicate.skipped").increment();
            if (!storage.exists(document.storageKey())) storage.store(document.storageKey(), temp);
            else if (!document.checksum().equals(PdfValidation.checksum(storage.retrieve(document.storageKey()).getInputStream())))
                throw new DocumentFailure(DocumentFailure.Code.STORAGE_ERROR);
            return publish(job, document, response);
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private IpoDocument publish(IpoDocumentJob job, IpoDocument doc, ProspectusClient.Response response) {
        queue.heartbeat(job);
        var now = Instant.now();
        var metadata = new Update().set("downloadStatus", AVAILABLE).set("updatedAt", now).set("lastCheckedAt", now)
                .addToSet("sourceHistory", job.sourceUrl).set("sourceUrl", job.sourceUrl);
        // Durable handoff in the same write as availability, even if the worker stops before queue completion.
        if (doc.downloadStatus() != AVAILABLE) metadata.set("extractionPending", true).set("extractionPriority", job.priority);
        if (!response.unchanged() || response.etag() != null) metadata.set("etag", response.etag());
        if (!response.unchanged() || response.modified() != null) metadata.set("lastModified", response.modified());
        if (store.db.updateFirst(query(where("_id").is(doc.id())), metadata, IpoDocument.class).getMatchedCount() != 1)
            throw new DocumentFailure(DocumentFailure.Code.DATABASE_ERROR, true, null);
        queue.complete(job, doc);
        return doc;
    }

    // Reads always follow the atomic queue pointer. The indexed projection can safely be rebuilt without transactions.
    void reconcile() {
        var pending = store.db.find(query(where("repairPending").is(true)).limit(50), IpoDocumentJob.class);
        for (var job : pending) {
            store.db.updateMulti(query(pair(job).and("active").is(true).and("_id").ne(job.documentId)),
                    new Update().set("active", false), IpoDocument.class);
            store.db.updateFirst(query(where("_id").is(job.documentId)), new Update().set("active", true), IpoDocument.class);
            var same = query(where("_id").is(job.id).and("documentId").is(job.documentId));
            if (store.db.updateFirst(same, new Update().set("repairPending", false), IpoDocumentJob.class).getMatchedCount() == 0)
                store.db.updateFirst(query(where("_id").is(job.id)), new Update().set("repairPending", true), IpoDocumentJob.class);
        }
    }
}
