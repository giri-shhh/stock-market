package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.ExtractionReader.required;
import static com.markews.data_ingestion.ipo.ExtractionStore.scope;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.util.*;
import com.markews.data_ingestion.ipo.IpoExtractedDocumentReader.Source;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import org.springframework.data.domain.Sort;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@RestController
@DocumentsEnabled
@io.swagger.v3.oas.annotations.tags.Tag(name = "Prospectus explorer")
@RequestMapping("/api/v1/market/ipos/{ipoId}/documents/{documentId}")
class ExtractionController {
    private final ExtractionReader reader;
    private final ExtractionStore store;
    private final ExtractionProperties config;

    ExtractionController(ExtractionReader reader, ExtractionProperties config) {
        this.reader = reader;
        this.store = reader.store;
        this.config = config;
    }

    private IpoDocument document(String ipo, String id) {
        return required(store.db.findOne(query(where("_id").is(id).and("ipoId").is(ipo)
                .and("downloadStatus").is("AVAILABLE")), IpoDocument.class));
    }

    record Summary(String companyName, String documentId, String status, boolean enabled, Run latest, Run active) {}

    @GetMapping("extraction")
    @Operation(summary = "Read extraction progress", description = "Report latest processing attempt and available published results independently.")
    @ApiResponse(responseCode = "200", description = "Read extraction progress")
    Summary summary(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId) {
        var doc = document(ipoId, documentId);
        var latest = store.latest(documentId);
        return new Summary(doc.companyName(), documentId, latest == null ? "NOT_STARTED" : latest.status.name(),
                config.enabled(), latest, store.active(documentId));
    }

    @GetMapping("quality")
    @Operation(summary = "Read extraction quality", description = "Read warnings and quality indicators for a published run.")
    @ApiResponse(responseCode = "200", description = "Read extraction quality")
    Run quality(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId) {
        return store.resolve(ipoId, documentId, runId);
    }

    @GetMapping("extraction-runs")
    @Operation(summary = "List extraction attempts", description = "Read up to twenty attempts per page, newest first.")
    @ApiResponse(responseCode = "200", description = "List extraction attempts")
    List<Run> history(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId, @Parameter(description = "One-based result page") @RequestParam(defaultValue = "1") int page) {
        document(ipoId, documentId);
        if (page < 1) throw new ResponseStatusException(BAD_REQUEST);
        return store.db.find(query(where("documentId").is(documentId).and("ipoId").is(ipoId))
                .with(Sort.by(Sort.Direction.DESC, "createdAt", "_id")).skip((page - 1L) * 20).limit(20), Run.class);
    }

    @GetMapping("sections")
    @Operation(summary = "Browse section headings", description = "Read heading hierarchy ordered by document position.")
    @ApiResponse(responseCode = "200", description = "Browse section headings")
    List<Section> sections(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "One-based result page") @RequestParam(defaultValue = "1") int page,
            @Parameter(description = "Maximum headings") @RequestParam(defaultValue = "50") int records) {
        return reader.sections(new Source(ipoId, documentId, runId), null, page, records);
    }

    record Reading(Section section, int pageNumber, String printedPageNumber, String text, String status,
                   List<Table> tables) {}

    @GetMapping("sections/{sectionId}")
    @Operation(summary = "Read section content", description = "Return a single physical page clipped to this section’s block boundaries.")
    @ApiResponse(responseCode = "200", description = "Read section content")
    Reading section(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "Section ID") @PathVariable String sectionId,
            @Parameter(description = "Physical page, defaults to section start") @RequestParam(required = false) Integer page) {
        var r = store.resolve(ipoId, documentId, runId);
        var s = reader.section(r, sectionId);
        int n = page == null ? s.startPage : page;
        if (n < s.startPage || n > s.endPage) throw new ResponseStatusException(BAD_REQUEST);
        var p = required(store.page(r, n));
        var tables = store.db.find(query(scope(r).and("startPage").is(n)), Table.class)
                .stream().filter(t -> s.contains(n, t.startBlock)).toList();
        return new Reading(s, n, p.printedPageNumber, ExtractionReader.content(p, s), p.status, tables);
    }

    @GetMapping("pages/{pageNumber}")
    @Operation(summary = "Read extracted page", description = "Return one page with source text, layout and associated section IDs.")
    @ApiResponse(responseCode = "200", description = "Read extracted page")
    Page page(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "One-based PDF page") @PathVariable int pageNumber) {
        return reader.page(new Source(ipoId, documentId, runId), pageNumber);
    }

    @GetMapping("tables")
    @Operation(summary = "Browse table candidates", description = "List source regions and candidate units and periods without cell arrays.")
    @ApiResponse(responseCode = "200", description = "Browse table candidates")
    List<Table> tables(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "One-based result page") @RequestParam(defaultValue = "1") int page,
            @Parameter(description = "Maximum candidates") @RequestParam(defaultValue = "20") int records) {
        var request = reader.window(scope(store.resolve(ipoId, documentId, runId)), "startPage", page, records);
        request.fields().exclude("rows", "headers");
        return store.db.find(request, Table.class);
    }

    @GetMapping("tables/{tableId}")
    @Operation(summary = "Read candidate cells", description = "Read one bounded table region and any link to a preceding region.")
    @ApiResponse(responseCode = "200", description = "Read candidate cells")
    Table table(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "Table ID") @PathVariable String tableId) {
        return required(store.db.findOne(query(scope(store.resolve(ipoId, documentId, runId)).and("_id").is(tableId)), Table.class));
    }

    @GetMapping("search")
    @Operation(summary = "Search the prospectus", description = "Find literal phrases in normalized content and return one snippet per matching page.")
    @ApiResponse(responseCode = "200", description = "Search the prospectus")
    ExtractionReader.Matches search(@Parameter(description = "Issuer ID") @PathVariable String ipoId,
            @Parameter(description = "Document version ID") @PathVariable String documentId,
            @Parameter(description = "Published extraction ID") @RequestParam(required = false) String runId, @Parameter(description = "One-based result page") @RequestParam(defaultValue = "1") int page,
            @Parameter(description = "Literal keyword or phrase") @RequestParam String q,
            @Parameter(description = "Limit to section") @RequestParam(required = false) String sectionId,
            @Parameter(description = "Page size") @RequestParam(required = false) Integer records) {
        return reader.search(new Source(ipoId, documentId, runId), q, sectionId, page, records);
    }
}
