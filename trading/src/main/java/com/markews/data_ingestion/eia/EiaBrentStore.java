package com.markews.data_ingestion.eia;

import static com.markews.data_ingestion.eia.EiaBrentClient.SERIES;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Date;
import java.util.List;
import org.bson.Document;
import org.bson.types.Decimal128;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class EiaBrentStore {
    private static final String COLLECTION = "eia_spot_prices";
    private final MongoTemplate mongo;

    EiaBrentStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    Snapshot read() {
        var series = mongo.findById(SERIES, Document.class, COLLECTION);
        if (series == null) return new Snapshot(List.of(), null, false);

        var observations = series.get("observations", Document.class);
        List<EiaBrentClient.Observation> prices = observations == null ? List.of()
            : observations.keySet().stream().sorted().map(date -> new EiaBrentClient.Observation(
                LocalDate.parse(date), observations.get(date, Decimal128.class).bigDecimalValue())).toList();
        var lastSuccess = series.getDate("lastSuccessfulSyncAt");
        return new Snapshot(prices, lastSuccess == null ? null : lastSuccess.toInstant(),
            Boolean.TRUE.equals(series.getBoolean("lastAttemptFailed")));
    }

    void save(List<EiaBrentClient.Observation> prices, Instant startedAt, Instant completedAt) {
        var update = new Update().set("lastSuccessfulSyncAt", Date.from(completedAt))
            .set("lastAttemptFailed", false);
        // Each date is upserted in one atomic update with the success timestamp.
        prices.forEach(price -> update.set("observations." + price.date(), new Decimal128(price.value())));
        completeAttempt(startedAt, update);
    }

    void markFailed(Instant startedAt) {
        completeAttempt(startedAt, new Update().set("lastAttemptFailed", true));
    }

    private void completeAttempt(Instant startedAt, Update update) {
        var query = Query.query(Criteria.where("_id").is(SERIES).and("lastAttemptStartedAt").lt(Date.from(startedAt)));
        update.set("lastAttemptStartedAt", Date.from(startedAt));
        try {
            mongo.upsert(query, update, COLLECTION);
        } catch (DuplicateKeyException ignored) {
            // Retry against a concurrently inserted document only if this attempt is newer.
            mongo.updateFirst(query, update, COLLECTION);
        }
    }

    record Snapshot(List<EiaBrentClient.Observation> observations, Instant lastSuccessfulSyncAt,
                    boolean lastAttemptFailed) {}
}
