package com.markews.data_ingestion.ipo;

import static org.springframework.data.domain.Sort.Direction.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.util.List;

import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.index.PartialIndexFilter;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class DocumentStore {
    static final String TRACKING = "ipo_document_tracking";
    final MongoTemplate db;
    private boolean ready;

    DocumentStore(MongoTemplate db) {
        this.db = db;
    }

    private Index pair() {
        return new Index("ipoId", ASC).on("documentType", ASC);
    }

    synchronized void ensureIndexes() {
        if (ready) return;
        var docs = db.indexOps(IpoDocument.class);
        docs.createIndex(pair().on("version", ASC).unique());
        docs.createIndex(pair().on("checksum", ASC).unique()
                .partial(PartialIndexFilter.of(where("checksum").type(2).gt(""))));
        docs.createIndex(pair().unique().partial(PartialIndexFilter.of(where("active").is(true))));
        docs.createIndex(new Index("ipoId", ASC).on("active", ASC));
        docs.createIndex(new Index("downloadStatus", ASC).on("updatedAt", ASC));
        docs.createIndex(new Index("documentType", ASC).on("discoveredAt", ASC));
        var jobs = db.indexOps(IpoDocumentJob.class);
        jobs.createIndex(pair().unique());
        jobs.createIndex(new Index("status", ASC).on("nextRetryAt", ASC).on("priority", DESC));
        jobs.createIndex(new Index("lockedUntil", ASC));
        jobs.createIndex(new Index("createdAt", DESC));
        jobs.createIndex(new Index("repairPending", ASC).partial(PartialIndexFilter.of(where("repairPending").is(true))));
        db.indexOps(TRACKING).createIndex(new Index("nextCheck", ASC).on("priority", DESC));
        ready = true;
    }

    List<IpoDocumentJob> jobs(String ipoId) {
        return db.find(query(where("ipoId").is(ipoId)), IpoDocumentJob.class);
    }

    IpoDocument document(String ipoId, String id) {
        return id == null ? null : db.findOne(query(where("_id").is(id).and("ipoId").is(ipoId)), IpoDocument.class);
    }
}
