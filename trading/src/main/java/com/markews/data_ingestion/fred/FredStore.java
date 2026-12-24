package com.markews.data_ingestion.fred;

import com.markews.data_ingestion.fred.FredSeries.Observation;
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
class FredStore {
    private static final String COLLECTION = "fred_daily_observations";
    private final MongoTemplate mongo;

    FredStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    Snapshot read(FredSeries series) {
        var document = mongo.findById(key(series), Document.class, COLLECTION);
        if (document == null) return new Snapshot(List.of(), null, false);

        var values = document.get("observations", Document.class);
        var observations = values == null ? List.<Observation>of()
            : values.keySet().stream().sorted().map(date -> new Observation(
                LocalDate.parse(date), values.get(date, Document.class).get("value", Decimal128.class).bigDecimalValue())).toList();
        var lastSuccess = document.getDate("lastSuccessfulSyncAt");
        return new Snapshot(observations, lastSuccess == null ? null : lastSuccess.toInstant(),
            Boolean.TRUE.equals(document.getBoolean("lastAttemptFailed")));
    }

    void save(FredSeries series, List<Observation> observations, Instant startedAt, Instant completedAt) {
        var ingestedAt = Date.from(completedAt);
        var update = new Update().set("lastSuccessfulSyncAt", ingestedAt)
            .set("lastAttemptFailed", false);
        // The provider/series document and each date field form the upsert key, as for EIA daily data.
        observations.forEach(observation ->
            update.set("observations." + observation.date(), new Document("value", new Decimal128(observation.value()))
                .append("ingestedAt", ingestedAt)));
        completeAttempt(series, startedAt, update);
    }

    void markFailed(FredSeries series, Instant startedAt) {
        completeAttempt(series, startedAt, new Update().set("lastAttemptFailed", true));
    }

    private void completeAttempt(FredSeries series, Instant startedAt, Update update) {
        var started = Date.from(startedAt);
        var query = Query.query(Criteria.where("_id").is(key(series)).and("lastAttemptStartedAt").lt(started));
        update.set("lastAttemptStartedAt", started);
        try {
            mongo.upsert(query, update, COLLECTION);
        } catch (DuplicateKeyException ignored) {
            // Retry a concurrent insert only if this attempt started later.
            mongo.updateFirst(query, update, COLLECTION);
        }
    }

    private static String key(FredSeries series) {
        return FredSeries.SOURCE + ":" + series.name();
    }

    record Snapshot(List<Observation> observations, Instant lastSuccessfulSyncAt, boolean lastAttemptFailed) {}
}
