package com.markews.data_ingestion.ipo;

import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.http.HttpStatus.*;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import java.util.Map;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.markews.data_ingestion.upstox.UpstoxIpos;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import jakarta.servlet.http.HttpServletResponse;
import org.bson.Document;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.aggregation.Aggregation;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@io.swagger.v3.oas.annotations.tags.Tag(name = "IPO documents administration")
@RestController
@DocumentsEnabled
@RequestMapping("/api/admin/ipos")
@SecurityRequirement(name = "PortfolioSession")
class IpoDocumentAdminController {
    private final PortfolioAccess access;
    private final IpoDocumentProperties config;
    private final DocumentStore store;
    private final DocumentDiscovery discovery;
    private final DocumentQueue queue;
    private final DocumentBackfill backfill;

    IpoDocumentAdminController(PortfolioAccess access, IpoDocumentProperties config, DocumentStore store,
                               DocumentDiscovery discovery, DocumentQueue queue, DocumentBackfill backfill) {
        this.access = access;
        this.config = config;
        this.store = store;
        this.discovery = discovery;
        this.queue = queue;
        this.backfill = backfill;
    }

    @ModelAttribute
    void authorize(@Parameter(hidden = true) @RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String session,
                   HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        access.requireDocumentAdmin(session, config.adminOwners());
    }

    @PostMapping("/{ipoId}/documents/{action:discover|refresh}")
    @Operation(summary = "Request prospectus discovery", description = "Queue a fresh Upstox detail lookup. Refresh also verifies unchanged links.")
    @ApiResponse(responseCode = "202", description = "Lookup accepted")
    @ResponseStatus(ACCEPTED)
    void discover(@Parameter(description = "IPO slug") @PathVariable String ipoId, @Parameter(description = "discover or refresh") @PathVariable String action) {
        discovery.request(ipoId, action.equals("refresh"));
    }

    @PostMapping("/{ipoId}/documents/{documentId}/retry")
    @Operation(summary = "Retry document processing", description = "Queue another attempt for a failed job or an existing version.")
    @ApiResponse(responseCode = "202", description = "Retry accepted")
    @ResponseStatus(ACCEPTED)
    void retry(@Parameter(description = "IPO slug") @PathVariable String ipoId, @Parameter(description = "Stored version ID or job ID") @PathVariable String documentId) {
        var job = store.jobs(ipoId).stream().filter(j -> documentId.equals(j.documentId) || documentId.equals(j.id))
                .findFirst().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
        if (job.status != IpoDocumentJob.State.FAILED && job.documentId == null) throw new ResponseStatusException(CONFLICT);
        if (!queue.enqueue(ipoId, job.companyName, job.documentType, job.sourceUrl, job.priority,
                java.time.Duration.ZERO, true, false)) throw new ResponseStatusException(CONFLICT);
    }

    @PostMapping("/documents/backfill")
    @Operation(summary = "Backfill prospectuses", description = "Start or resume the historical Upstox catalog scan.")
    @ApiResponse(responseCode = "202", description = "Backfill accepted")
    @ResponseStatus(ACCEPTED)
    void backfill() {
        backfill.start();
    }

    @GetMapping("/documents/jobs")
    @Operation(summary = "List prospectus jobs", description = "Page through the latest processing state for each issuer and type.")
    @ApiResponse(responseCode = "200", description = "Page of document jobs")
    UpstoxIpos.Page<IpoDocumentController.Job> jobs(@Parameter(description = "Page number starting at one") @RequestParam(defaultValue = "1") int page,
                                                   @Parameter(description = "Rows per page, up to 100") @RequestParam(defaultValue = "20") int records) {
        if (page < 1 || records < 1 || records > 100) throw new ResponseStatusException(BAD_REQUEST);
        long total = store.db.count(new Query(), IpoDocumentJob.class);
        var query = new Query().with(Sort.by(Sort.Direction.DESC, "createdAt", "_id")).skip((page - 1L) * records).limit(records);
        return new UpstoxIpos.Page<>(store.db.find(query, IpoDocumentJob.class).stream().map(IpoDocumentController.Job::from).toList(),
                page, (int) Math.ceilDiv(total, records), total, false);
    }

    private long count(String... states) {
        return store.db.count(query(where("status").in((Object[]) states)), IpoDocumentJob.class);
    }

    @GetMapping("/documents/statistics")
    @Operation(summary = "Read prospectus statistics", description = "Report tracked coverage, queue counts, storage and backfill progress.")
    @ApiResponse(responseCode = "200", description = "Document statistics")
    Map<String, Object> statistics() {
        var db = store.db;
        long total = db.count(query(where("issuer").is(true)), DocumentStore.TRACKING);
        var active = query(where("documentId").ne(null));
        long covered = db.findDistinct(active, "ipoId", IpoDocumentJob.class, String.class).size();
        var sizes = db.aggregate(Aggregation.newAggregation(Aggregation.match(where("downloadStatus").is("AVAILABLE")),
                Aggregation.group().count().as("files").sum("fileSizeBytes").as("bytes")), IpoDocument.class, Document.class)
                .getUniqueMappedResult();
        return Map.of("totalIpos", total, "waiting", Math.max(0, total - covered),
                "availableRhp", db.count(query(where("documentId").ne(null).and("documentType").is("RHP")), IpoDocumentJob.class),
                "availableDrhp", db.count(query(where("documentId").ne(null).and("documentType").is("DRHP")), IpoDocumentJob.class),
                "pending", count("QUEUED", "RETRY_PENDING"), "running", count("RUNNING"), "failed", count("FAILED"),
                "downloaded", sizes == null ? 0 : sizes.get("files"), "storageBytes", sizes == null ? 0 : sizes.get("bytes"),
                "backfill", backfill.statistics());
    }
}
