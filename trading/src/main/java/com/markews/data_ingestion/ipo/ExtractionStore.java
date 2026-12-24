package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static org.springframework.data.domain.Sort.Direction.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.util.*;
import java.util.stream.Stream;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.index.PartialIndexFilter;
import com.mongodb.client.model.IndexOptions;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.NOT_FOUND;

@Component
@DocumentsEnabled
class ExtractionStore {
    final MongoTemplate db;
    private boolean ready;
    private volatile boolean textSearchReady;

    boolean textSearchReady() { return textSearchReady; }

    ExtractionStore(DocumentStore documents) { db = documents.db; }

    synchronized void indexes() {
        if (ready) return;
        var jobs = db.indexOps(Run.class);
        jobs.createIndex(new Index("documentId", ASC).unique()
                .partial(PartialIndexFilter.of(where("outstanding").is(true))));
        jobs.createIndex(new Index("outstanding", ASC).on("priority", DESC).on("createdAt", ASC));
        jobs.createIndex(new Index("documentId", ASC).on("createdAt", DESC));
        jobs.createIndex(new Index("documentId", ASC).on("published", ASC).on("completedAt", DESC));
        jobs.createIndex(new Index("published", ASC).on("completedAt", ASC).on("_id", ASC));
        var pages = db.indexOps(Page.class);
        pages.createIndex(new Index("extractionRunId", ASC).on("pageNumber", ASC).unique());
        pages.createIndex(new Index("documentId", ASC).on("extractionRunId", ASC).on("pageNumber", ASC));
        pages.createIndex(new Index("ipoId", ASC).on("documentId", ASC));
        pages.createIndex(new Index("extractionRunId", ASC).on("status", ASC));
        var collection = db.getCollection(db.getCollectionName(Page.class));
        // MongoDB allows one text index per collection. Keep the original normalizedText index
        // on existing installations. Search always includes the issuer, document and run filters.
        var text = collection.listIndexes().into(new ArrayList<>()).stream()
                .filter(index -> index.containsKey("textIndexVersion")).findFirst();
        if (text.isEmpty()) {
            collection.createIndex(new org.bson.Document("extractionRunId", 1).append("normalizedText", "text"),
                    new IndexOptions().defaultLanguage("none").name("run_search"));
            textSearchReady = true;
        } else {
            // An unrelated or partial text index could omit pages. Use the scoped literal search in that case.
            var index = text.get();
            textSearchReady = "none".equals(index.getString("default_language"))
                    && !index.containsKey("partialFilterExpression")
                    && index.get("weights", org.bson.Document.class).containsKey("normalizedText")
                    && Set.of("_fts", "_ftsx", "extractionRunId", "documentId", "ipoId")
                            .containsAll(index.get("key", org.bson.Document.class).keySet());
        }
        for (String field : List.of("sectionType", "sequence", "startPage", "parentSectionId"))
            db.indexOps(Section.class).createIndex(new Index("extractionRunId", ASC).on(field, ASC));
        for (String field : List.of("tableType", "sectionId", "startPage"))
            db.indexOps(Table.class).createIndex(new Index("extractionRunId", ASC).on(field, ASC));
        db.indexOps(IpoDocument.class).createIndex(new Index("extractionPending", ASC).on("downloadStatus", ASC));
        ready = true;
    }

    // An expired worker must never overwrite data already refreshed by a newer claim.
    // Upserting on a mismatched generation fails on the existing primary key.
    void saveDerived(Object value, Run r) {
        var fields = new org.bson.Document();
        db.getConverter().write(value, fields);
        fields.put("generation", r.attempts);
        var match = where("_id").is(fields.get("_id")).and("extractionRunId").is(r.id)
                .orOperator(where("generation").exists(false), where("generation").lte(r.attempts));
        db.getCollection(db.getCollectionName(value.getClass())).replaceOne(match.getCriteriaObject(), fields,
                new com.mongodb.client.model.ReplaceOptions().upsert(true));
    }

    Run latest(String id) {
        return db.findOne(query(where("documentId").is(id)).with(Sort.by(DESC, "createdAt", "_id")), Run.class);
    }

    // A successful publication is the durable completion event. Prefer the last validated run over later partials.
    Run active(String id) {
        var valid = where("documentId").is(id).and("published").is(true);
        var order = Sort.by(DESC, "completedAt", "_id");
        var good = db.findOne(query(valid.and("status").is("COMPLETED")).with(order), Run.class);
        return good != null ? good : db.findOne(query(where("documentId").is(id).and("published").is(true))
                .with(order), Run.class);
    }

    Run resolve(String ipo, String doc, String run) {
        var source = db.findOne(query(where("_id").is(doc).and("ipoId").is(ipo)
                .and("downloadStatus").is("AVAILABLE")), IpoDocument.class);
        if (source == null) throw new ResponseStatusException(NOT_FOUND, "DOCUMENT_NOT_AVAILABLE");
        Run result = run == null ? active(doc) : db.findOne(query(where("_id").is(run).and("documentId").is(doc)
                .and("published").is(true)), Run.class);
        if (result == null || !ipo.equals(result.ipoId) || !source.checksum().equals(result.documentChecksum))
            throw new ResponseStatusException(NOT_FOUND);
        return result;
    }

    static Criteria scope(Run r) {
        return where("extractionRunId").is(r.id).and("documentId").is(r.documentId).and("ipoId").is(r.ipoId);
    }

    Stream<Page> pages(Run r, int batchSize) {
        return db.stream(query(scope(r)).with(Sort.by("pageNumber")).cursorBatchSize(batchSize), Page.class);
    }

    Page page(Run r, int number) {
        return db.findOne(query(scope(r).and("pageNumber").is(number)), Page.class);
    }
}
