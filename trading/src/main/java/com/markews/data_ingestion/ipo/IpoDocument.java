package com.markews.data_ingestion.ipo;

import java.time.Instant;
import java.util.List;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.mapping.MongoId;

@Document("ipo_documents")
record IpoDocument(@MongoId String id, String ipoId, String companyName, Type documentType, int version,
                   String source, String sourceUrl, List<String> sourceHistory, String storageProvider,
                   String storageKey, String originalFileName, String contentType, long fileSizeBytes,
                   String checksum, String checksumAlgorithm, String etag, String lastModified, int totalPages,
                   Status downloadStatus, Extraction extractionStatus, boolean active, boolean preliminary,
                   Instant discoveredAt, Instant downloadedAt, Instant lastCheckedAt, Instant createdAt, Instant updatedAt) {
    enum Type { RHP, DRHP, ABRIDGED_PROSPECTUS, FINAL_PROSPECTUS, ADDENDUM, CORRIGENDUM }
    enum Status { DISCOVERED, QUEUED, DOWNLOADING, DOWNLOADED, VALIDATING, AVAILABLE, FAILED, RETRY_PENDING, INVALID_DOCUMENT }
    enum Extraction { NOT_STARTED, QUEUED, PROCESSING, COMPLETED, PARTIALLY_COMPLETED, FAILED, REVIEW_REQUIRED }
}
