package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static org.springframework.data.mongodb.core.aggregation.Aggregation.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.http.HttpStatus.ACCEPTED;

import java.util.*;
import com.markews.data_ingestion.portfolio.PortfolioAccess;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import jakarta.servlet.http.HttpServletResponse;
import org.bson.Document;
import org.springframework.data.domain.Sort;
import org.springframework.web.bind.annotation.*;

@RestController
@DocumentsEnabled
@io.swagger.v3.oas.annotations.tags.Tag(name = "Prospectus extraction administration")
@RequestMapping("/api/admin/ipos")
@SecurityRequirement(name = "PortfolioSession")
class ExtractionAdminController {
    private final PortfolioAccess access;
    private final IpoDocumentProperties documents;
    private final ExtractionStore store;
    private final ExtractionQueue queue;
    private final ExtractionBackfill backfill;

    ExtractionAdminController(PortfolioAccess access, IpoDocumentProperties documents, ExtractionStore store,
                              ExtractionQueue queue, ExtractionBackfill backfill) {
        this.access = access;
        this.documents = documents;
        this.store = store;
        this.queue = queue;
        this.backfill = backfill;
    }

    @ModelAttribute
    void authorize(@Parameter(hidden = true) @RequestHeader(name = PortfolioAccess.SESSION_HEADER, required = false) String session,
                   HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        access.requireDocumentAdmin(session, documents.adminOwners());
    }

    @PostMapping("/documents/{documentId}/{action:extract|reprocess|retry-failed-pages|retry-ocr|detect-sections|detect-tables}")
    @Operation(summary = "Queue document extraction", description = "Extract, reprocess, retry page failures or rebuild derived data.")
    @ApiResponse(responseCode = "202", description = "Accepted or already queued")
    @ResponseStatus(ACCEPTED)
    Map<String, Object> request(@Parameter(description = "Stored document ID") @PathVariable String documentId,
                                @Parameter(description = "Extraction operation") @PathVariable String action) {
        return Map.of("queued", queue.enqueue(documentId, action), "documentId", documentId);
    }

    @PostMapping("/extraction/backfill")
    @Operation(summary = "Extract stored prospectuses", description = "Start a resumable scan of available PDF versions.")
    @ApiResponse(responseCode = "202", description = "Backfill accepted")
    @ResponseStatus(ACCEPTED)
    Map<String, Boolean> backfill(@Parameter(description = "Optional issuer slug") @RequestParam(required = false) String ipoId) {
        backfill.start(ipoId);
        return Map.of("accepted", true);
    }

    @GetMapping("/extraction/statistics")
    @Operation(summary = "Inspect extraction coverage", description = "Queue totals and latest published results per document.")
    @ApiResponse(responseCode = "200", description = "Coverage and backfill statistics")
    Map<String, Object> statistics() {
        var db = store.db;
        var result = new LinkedHashMap<String, Object>();
        result.put("downloaded", db.count(query(where("downloadStatus").is("AVAILABLE")), IpoDocument.class));
        for (var status : List.of("QUEUED", "PROCESSING", "FAILED"))
            result.put(status.toLowerCase(Locale.ROOT), db.count(query(where("status").is(status)), Run.class));
        var totals = db.aggregate(newAggregation(match(where("published").is(true)), sort(Sort.Direction.DESC, "completedAt"),
                group("documentId").first("processedPages").as("pages").first("ocrRequired").as("ocr")
                        .first("financialTables").as("tables").first("durationMs").as("duration")
                        .first("qualityScore").as("quality").first("status").as("state"),
                group().count().as("extracted").sum("pages").as("processedPages").sum("ocr").as("ocrRequired")
                        .sum("tables").as("financialTables").avg("duration").as("averageDurationMs")
                        .avg("quality").as("averageQuality").sum(org.springframework.data.mongodb.core.aggregation.ConditionalOperators
                                .when(where("state").is("REVIEW_REQUIRED")).then(1).otherwise(0)).as("reviewRequired")),
                Run.class, Document.class).getUniqueMappedResult();
        if (totals != null) { totals.remove("_id"); result.putAll(totals); }
        else for (String key : List.of("extracted", "processedPages", "ocrRequired", "financialTables",
                "averageDurationMs", "averageQuality", "reviewRequired")) result.put(key, 0);
        var cursor = db.findById(ExtractionBackfill.ID, Document.class, DocumentStore.TRACKING);
        if (cursor != null) { cursor.remove("lease"); cursor.remove("_id"); cursor.remove("openIssuers"); }
        result.put("backfill", cursor == null ? Map.of("active", false) : cursor);
        return result;
    }
}
