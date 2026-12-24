package com.markews.data_ingestion.journal;

import java.util.*;
import org.springframework.data.annotation.*;
import org.springframework.data.domain.Sort.Direction;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.json.JsonMapper;
import static com.markews.data_ingestion.journal.JournalMath.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;

@Repository
class JournalStore {
    @Document("journal_records")
    record Row(@Id String id, String owner, String account, String kind, String key, List<String> dates,
               List<String> executions, String payload, Map<String,String> fields, @Version Long version) {}
    record Scope(String owner, String account) {
        Criteria filter(String kind) {
            return where("owner").is(owner).and("account").is(account).and("kind").is(kind);
        }
    }

    private final MongoTemplate mongo;
    private final JsonMapper json;
    private volatile boolean indexed;

    JournalStore(MongoTemplate mongo, JsonMapper json) {
        this.mongo = mongo;
        this.json = json;
    }

    private Index base() {
        return new Index().on("owner", Direction.ASC).on("account", Direction.ASC).on("kind", Direction.ASC);
    }

    synchronized void ensureIndexes() {
        if (indexed) return;
        var ops = mongo.indexOps(Row.class);
        ops.createIndex(base().on("key", Direction.ASC).unique());
        ops.createIndex(base().on("dates", Direction.ASC));
        ops.createIndex(base().on("executions", Direction.ASC).unique().partial(
                org.springframework.data.mongodb.core.index.PartialIndexFilter.of(where("kind").is("trade"))));
        indexed = true;
    }

    List<Row> range(Scope scope, String kind, String from, String to) {
        var filter = scope.filter(kind);
        if (from != null) filter.and("dates").elemMatch(new Criteria().gte(from).lte(to));
        return mongo.find(Query.query(filter), Row.class);
    }

    // Read earlier fills as well so an overnight close retains its entry cost.
    List<GrowwReview.Execution> executions(Scope scope, String through) {
        String prefix = scope.owner() + "|" + scope.account().substring("GROWW:".length()) + "|";
        var query = Query.query(where("day").gte(prefix).lte(prefix + through));
        return mongo.find(query, GrowwReview.Archive.class, "groww_executions").stream()
                .map(GrowwReview.Archive::fill).toList();
    }

    Row get(Scope scope, String kind, String key) {
        return mongo.findOne(Query.query(scope.filter(kind).and("key").is(key)), Row.class);
    }

    Position position(Row row) { return json.readValue(row.payload(), Position.class); }

    Row insert(Scope s, Position p, Map<String,String> fields) {
        return writePosition(s, p, fields, null);
    }

    Row writePosition(Scope s, Position p, Map<String,String> fields, Row existing) {
        ensureIndexes();
        var ids = p.fills().stream().map(f -> p.broker() + ":" + f.id()).distinct().toList();
        var dates = p.fills().stream().map(JournalMath::date).distinct().toList();
        var next = new Row(existing == null ? null : existing.id, s.owner, s.account, "trade",
                existing == null ? UUID.randomUUID().toString() : existing.key, dates, ids,
                json.writeValueAsString(p), fields, existing == null ? null : existing.version);
        return existing == null ? mongo.insert(next) : mongo.save(next);
    }

    Row save(Scope s, String kind, String key, Map<String,String> fields, Long version) {
        ensureIndexes();
        var old = get(s, kind, key);
        if (old == null && !kind.equals("trade") && version == null)
            return mongo.insert(new Row(null, s.owner, s.account, kind, key, List.of(key), null, null, fields, null));
        if (old == null || !Objects.equals(old.version, version))
            throw new org.springframework.dao.OptimisticLockingFailureException("Stale journal version");
        return mongo.save(new Row(old.id, s.owner, s.account, kind, key, old.dates, old.executions, old.payload, fields, version));
    }
}
