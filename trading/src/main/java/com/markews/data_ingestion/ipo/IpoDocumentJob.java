package com.markews.data_ingestion.ipo;

import java.time.Instant;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.mapping.MongoId;

// One durable queue slot per issuer and type. The pointer survives requeues and refresh failures.
@Document("ipo_document_jobs")
class IpoDocumentJob {
    enum State { QUEUED, RUNNING, COMPLETED, FAILED, RETRY_PENDING, CANCELLED }
    enum Kind { DOWNLOAD, REFRESH, VERIFY }

    @MongoId String id;
    String ipoId, companyName, documentId, sourceUrl, lockedBy;
    String pendingUrl;
    IpoDocument.Type documentType;
    Kind jobType;
    State status;
    IpoDocument.Status downloadStatus;
    int priority, progress, attemptCount, maxAttempts, sourceRevision;
    long downloadedBytes;
    Long totalBytes;
    Instant nextRetryAt, lockedUntil, createdAt, startedAt, completedAt, updatedAt;
    DocumentFailure.Code errorCode;
    String errorMessage;
    boolean repairPending, retryable;
}
