package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class PortfolioStore {
    private final MongoTemplate mongo;
    private volatile boolean indexed;

    PortfolioStore(MongoTemplate mongo) { this.mongo = mongo; }

    synchronized void ensureIndexes() {
        if (indexed) return;
        mongo.indexOps(StoredAccount.class).createIndex(new Index().on("owner", Sort.Direction.ASC));
        mongo.indexOps(StoredScope.class).createIndex(new Index().on("owner", Sort.Direction.ASC));
        mongo.indexOps(Statement.class).createIndex(new Index().on("owner", Sort.Direction.ASC)
                .on("confirmedAt", Sort.Direction.DESC));
        mongo.indexOps(Statement.class).createIndex(new Index().on("expiresAt", Sort.Direction.ASC).expire(0));
        mongo.indexOps(Valuation.class).createIndex(new Index().on("owner", Sort.Direction.ASC)
                .on("day", Sort.Direction.ASC));
        indexed = true;
    }

    void register(String owner, Account account, Instant now) {
        String id = owner + "|" + account.key();
        mongo.upsert(query(where("_id").is(id)), new Update().setOnInsert("owner", owner)
                .setOnInsert("account", account).setOnInsert("addedAt", now), StoredAccount.class);
    }

    List<Account> accounts(String owner) {
        return mongo.find(query(where("owner").is(owner)), StoredAccount.class).stream().map(StoredAccount::account).toList();
    }

    List<StoredScope> scopes(String owner) {
        return mongo.find(query(where("owner").is(owner)), StoredScope.class);
    }

    List<StoredScope> scopes(String owner, Account account) {
        return mongo.find(query(where("owner").is(owner).and("account.broker").is(account.broker())
                .and("account.code").is(account.code())), StoredScope.class);
    }

    List<Statement> statements(String owner) {
        return mongo.find(query(where("owner").is(owner).and("confirmedAt").ne(null))
                .with(Sort.by(Sort.Direction.DESC, "snapshot.asOf", "confirmedAt")), Statement.class);
    }

    void publish(String owner, Account account, Scope scope, Instant started, Snapshot snapshot) {
        publish(owner, account, scope, started, snapshot, null);
    }

    void publish(String owner, Account account, Scope scope, Instant started, Snapshot snapshot, SyncIssue issue) {
        started = started.truncatedTo(ChronoUnit.MILLIS);
        if (snapshot != null) snapshot.validate(scope);
        String id = owner + "|" + account.key() + "|" + scope;
        for (;;) {
            var current = mongo.findById(id, StoredScope.class);
            boolean newerSuccess = snapshot != null && (current == null || current.lastSuccess() == null
                    || started.isAfter(current.lastSuccess()) && !snapshot.asOf().isBefore(current.snapshot().asOf()));
            boolean newerAttempt = current == null || started.isAfter(current.lastAttempt());
            if (!newerSuccess && !newerAttempt) return;
            var next = new StoredScope(id, owner, account, scope,
                    newerSuccess ? snapshot : current == null ? null : current.snapshot(),
                    newerSuccess ? started : current == null ? null : current.lastSuccess(),
                    newerAttempt ? started : current.lastAttempt(), newerAttempt ? snapshot == null : current.failed(),
                    newerAttempt ? issue : current.issue());
            if (current != null) {
                var compare = where("_id").is(id).and("lastAttempt").is(current.lastAttempt())
                        .and("lastSuccess").is(current.lastSuccess());
                if (mongo.findAndReplace(query(compare), next) != null) return;
            } else {
                try {
                    mongo.insert(next);
                    return;
                } catch (DuplicateKeyException concurrentInsert) {
                    // Read the winning attempt and compare source timestamps again.
                }
            }
        }
    }

    Statement stage(Statement statement) {
        try {
            return mongo.insert(statement);
        } catch (DuplicateKeyException existing) {
            var expired = where("_id").is(statement.id()).and("confirmedAt").is(null).and("expiresAt").lte(statement.createdAt());
            if (mongo.findAndReplace(query(expired), statement) != null) return statement;
            return mongo.findById(statement.id(), Statement.class);
        }
    }

    Statement statement(String owner, String digest) {
        return mongo.findOne(query(where("_id").is(owner + "|" + digest).and("owner").is(owner)), Statement.class);
    }

    Statement confirm(String owner, String digest, Instant now) {
        var pending = where("_id").is(owner + "|" + digest).and("owner").is(owner)
                .and("confirmedAt").is(null).and("expiresAt").gt(now);
        return mongo.findAndModify(query(pending), new Update().set("confirmedAt", now).unset("expiresAt"),
                FindAndModifyOptions.options().returnNew(true), Statement.class);
    }

    List<Valuation> history(String owner, LocalDate start) {
        return mongo.find(query(where("owner").is(owner).and("day").gte(start.toString()))
                .with(Sort.by("day")), Valuation.class);
    }

    void record(String owner, LocalDate day, Instant now, java.math.BigDecimal equity, boolean partial) {
        if (equity == null) return;
        String id = owner + "|" + day;
        var value = new Valuation(id, owner, day.toString(), now, equity, partial);
        try {
            mongo.insert(value);
        } catch (DuplicateKeyException existing) {
            mongo.findAndReplace(query(where("_id").is(id).and("recordedAt").lt(now)), value);
        }
    }
}
