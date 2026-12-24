package com.markews.data_ingestion.ipo;

import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.http.HttpStatus.*;

import java.io.IOException;
import java.time.Instant;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import java.util.*;

import org.springframework.core.io.Resource;
import org.springframework.data.domain.Sort;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@io.swagger.v3.oas.annotations.tags.Tag(name = "IPO documents")
@RestController
@DocumentsEnabled
@RequestMapping("/api/v1/market/ipos")
class IpoDocumentController {
    private final DocumentStore store;
    private final IpoDocumentStorage storage;

    IpoDocumentController(DocumentStore store, IpoDocumentStorage storage) {
        this.store = store;
        this.storage = storage;
    }

    record Version(String id, IpoDocument.Type type, int version, boolean active, boolean available, boolean preliminary,
                   int totalPages, long fileSizeBytes, IpoDocument.Status downloadStatus, IpoDocument.Extraction extractionStatus,
                   Instant downloadedAt, Instant lastCheckedAt, String viewUrl, String downloadUrl, String sourceUrl) {}
    record Job(String id, String ipoId, String documentId, IpoDocument.Type type, IpoDocumentJob.Kind jobType,
               IpoDocumentJob.State status, IpoDocument.Status downloadStatus, int progress, long downloadedBytes,
               Long totalBytes, int attemptCount, int maxAttempts, Instant nextRetryAt, DocumentFailure.Code errorCode,
               Instant createdAt, Instant updatedAt) {
        static Job from(IpoDocumentJob j) {
            return new Job(j.id, j.ipoId, j.documentId, j.documentType, j.jobType, j.status, j.downloadStatus, j.progress,
                    j.downloadedBytes, j.totalBytes, j.attemptCount, j.maxAttempts, j.nextRetryAt, j.errorCode, j.createdAt, j.updatedAt);
        }
    }
    record Status(String ipoId, IpoDocument.Type primaryDocumentType, boolean documentAvailable, String status,
                  String researchStatus, List<Version> documents, List<Job> jobs) {}

    @GetMapping("/documents/summary")
    @Operation(summary = "Summarize local prospectuses", description = "Return the preferred available type for each selected IPO.")
    @ApiResponse(responseCode = "200", description = "Types keyed by IPO ID")
    Map<String, IpoDocument.Type> summary(@Parameter(description = "Comma-separated IPO slugs, up to 30") @RequestParam List<String> ids) {
        if (ids.size() > 30) throw new ResponseStatusException(BAD_REQUEST);
        var slots = store.db.find(query(where("ipoId").in(ids).and("documentId").ne(null)), IpoDocumentJob.class);
        var keys = slots.stream().map(j -> j.documentId).toList();
        Map<String, IpoDocument.Type> result = new HashMap<>();
        for (var doc : store.db.find(query(where("_id").in(keys)), IpoDocument.class)) {
            if (storage.exists(doc.storageKey())) result.merge(doc.ipoId(), doc.documentType(),
                    (a, b) -> a.compareTo(b) < 0 ? a : b);
        }
        return result;
    }

    @GetMapping("/{ipoId}/documents")
    @Operation(summary = "List prospectuses", description = "Read all validated document versions for the issuer.")
    @ApiResponse(responseCode = "200", description = "Document version history")
    List<Version> list(@Parameter(description = "IPO slug") @PathVariable String ipoId) {
        return versions(ipoId, store.jobs(ipoId));
    }

    private List<Version> versions(String id, List<IpoDocumentJob> jobs) {
        var query = query(where("ipoId").is(id).and("downloadStatus").is(IpoDocument.Status.AVAILABLE))
                .with(Sort.by(Sort.Direction.DESC, "version"));
        return store.db.find(query, IpoDocument.class).stream().map(doc -> {
            String base = "/api/v1/market/ipos/" + id + "/documents/" + doc.id();
            boolean current = jobs.stream().anyMatch(j -> doc.id().equals(j.documentId));
            boolean available = storage.exists(doc.storageKey());
            String url = doc.sourceUrl();
            if (url != null && (url.contains("?") || url.contains("#") || !url.startsWith("https://"))) url = null;
            return new Version(doc.id(), doc.documentType(), doc.version(), current, available, doc.preliminary(),
                    doc.totalPages(), doc.fileSizeBytes(), available ? doc.downloadStatus() : IpoDocument.Status.FAILED,
                    doc.extractionStatus(), doc.downloadedAt(), doc.lastCheckedAt(), base + "/view", base + "/download", url);
        }).toList();
    }

    @GetMapping("/{ipoId}/documents/status")
    @Operation(summary = "Check prospectus status", description = "Report the primary document, storage availability and current jobs.")
    @ApiResponse(responseCode = "200", description = "Document status and jobs")
    Status status(@Parameter(description = "IPO slug") @PathVariable String ipoId) {
        var jobs = store.jobs(ipoId);
        var versions = versions(ipoId, jobs);
        var primary = versions.stream().filter(v -> v.active && v.available).map(Version::type).min(Comparator.naturalOrder());
        var state = primary.isPresent() ? "AVAILABLE" : jobs.stream().sorted(Comparator.comparing(j -> j.documentType))
                .map(j -> j.downloadStatus == IpoDocument.Status.AVAILABLE ? "FAILED" : j.downloadStatus.name())
                .findFirst().orElse("WAITING_FOR_DOCUMENT");
        return new Status(ipoId, primary.orElse(null), primary.isPresent(), state, versions.stream()
                .filter(v -> v.active && v.available && v.type == primary.orElse(null))
                .map(v -> v.extractionStatus.name()).findFirst().orElse("NOT_STARTED"), versions,
                jobs.stream().map(Job::from).toList());
    }

    @GetMapping("/{ipoId}/documents/latest")
    @Operation(summary = "Find the latest prospectus", description = "Read the current available version of the requested document type.")
    @ApiResponse(responseCode = "200", description = "Latest version metadata")
    Version latest(@Parameter(description = "IPO slug") @PathVariable String ipoId, @Parameter(description = "Prospectus type") @RequestParam(defaultValue = "RHP") IpoDocument.Type type) {
        return list(ipoId).stream().filter(v -> v.type == type && v.available).max(Comparator.comparing(Version::active)
                .thenComparingInt(Version::version)).orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
    }

    @GetMapping("/{ipoId}/documents/{documentId}/{mode:view|download}")
    @Operation(summary = "Read a prospectus PDF", description = "Stream a stored issuer PDF inline or as an attachment. Supports byte ranges.")
    @ApiResponse(responseCode = "200", description = "Original PDF bytes")
    ResponseEntity<Resource> file(@Parameter(description = "IPO slug") @PathVariable String ipoId, @Parameter(description = "Stored version ID") @PathVariable String documentId, @Parameter(description = "view or download") @PathVariable String mode) {
        var doc = store.document(ipoId, documentId);
        if (doc == null || doc.downloadStatus() != IpoDocument.Status.AVAILABLE || !storage.exists(doc.storageKey()))
            throw new ResponseStatusException(NOT_FOUND);
        var disposition = mode.equals("view") ? ContentDisposition.inline() : ContentDisposition.attachment();
        try {
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_PDF).cacheControl(CacheControl.noCache().cachePrivate())
                    .header("X-Content-Type-Options", "nosniff").header("X-Frame-Options", "SAMEORIGIN")
                    .header(HttpHeaders.CONTENT_DISPOSITION, disposition.filename(doc.documentType() + "-v" + doc.version() + ".pdf").build().toString())
                    .body(storage.retrieve(doc.storageKey()));
        } catch (IOException missing) {
            throw new ResponseStatusException(NOT_FOUND);
        }
    }
}
