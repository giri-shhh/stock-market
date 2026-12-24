package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static org.springframework.data.domain.Sort.Direction.ASC;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import com.markews.data_ingestion.upstox.UpstoxCommodityData.Candle;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Interval;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.QuoteData;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.index.PartialIndexFilter;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class UpstoxCommodityStore {
    private static final String QUOTES = "market_quotes";
    private static final String CANDLES = "market_candles";
    private static final String COVERAGE = "market_candle_coverage";
    static final String PROVIDER = "UPSTOX";
    private final MongoTemplate mongo;

    UpstoxCommodityStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    void ensureIndexes() {
        var upstoxOnly = PartialIndexFilter.of(Criteria.where("provider").is(PROVIDER));
        mongo.indexOps(QUOTES).createIndex(new Index().on("provider", ASC).on("instrumentKey", ASC)
                .unique().partial(upstoxOnly).named("uq_upstox_quote"));
        mongo.indexOps(CANDLES).createIndex(new Index().on("provider", ASC).on("instrumentKey", ASC)
                .on("interval", ASC).on("timestamp", ASC).unique().partial(upstoxOnly).named("uq_upstox_candle"));
        mongo.indexOps(COVERAGE).createIndex(new Index().on("provider", ASC).on("instrumentKey", ASC)
                .on("interval", ASC).on("day", ASC).unique());
        for (String collection : List.of(QUOTES, CANDLES, COVERAGE)) {
            mongo.indexOps(collection).createIndex(new Index().on("expiresAt", ASC).expire(Duration.ZERO));
        }
    }

    StoredQuote quote(String key) {
        return mongo.findOne(Query.query(instrument(key)), StoredQuote.class, QUOTES);
    }

    void saveQuote(String key, String symbol, QuoteData data, Instant fetchedAt, int retentionDays) {
        var criteria = instrument(key).orOperator(Criteria.where("data.receivedAt").lte(data.receivedAt()),
                Criteria.where("data.receivedAt").exists(false));
        var update = identity(key).set("symbol", symbol).set("data", data)
                .set("lastSuccessfulFetchAt", fetchedAt)
                .set("expiresAt", data.receivedAt().plus(Duration.ofDays(retentionDays)));
        upsert(Query.query(criteria), update, QUOTES);
    }

    List<Candle> candles(String key, Interval interval, LocalDate from, LocalDate to) {
        return mongo.find(Query.query(series(key, interval).and("timestamp")
                        .gte(start(from)).lt(start(to.plusDays(1)))).with(Sort.by(ASC, "timestamp")),
                StoredCandle.class, CANDLES).stream().map(StoredCandle::candle).toList();
    }

    void saveCandles(String key, String symbol, Interval interval, List<Candle> candles, int retentionDays) {
        for (int offset = 0; offset < candles.size(); offset += 1000) {
            var bulk = mongo.bulkOps(BulkOperations.BulkMode.UNORDERED, StoredCandle.class, CANDLES);
            for (var candle : candles.subList(offset, Math.min(offset + 1000, candles.size()))) {
                var query = Query.query(series(key, interval).and("timestamp").is(candle.timestamp()));
                var update = identity(key).setOnInsert("openTime", candle.timestamp()).set("symbol", symbol)
                        .set(candle.complete() ? "confirmed" : "provisional", candle)
                        .set("expiresAt", interval.end(candle.timestamp()).plus(Duration.ofDays(retentionDays)));
                bulk.upsert(query, update);
            }
            bulk.execute();
        }
    }

    List<CoveredDay> covered(String key, Interval interval, LocalDate from, LocalDate to, Instant now) {
        return mongo.find(Query.query(series(key, interval).and("day")
                        .gte(from.toString()).lte(to.toString()).and("expiresAt").gt(now)),
                CoveredDay.class, COVERAGE);
    }

    void cover(String key, Interval interval, Map<LocalDate, Instant> days, int retentionDays) {
        if (days.isEmpty()) return;
        var bulk = mongo.bulkOps(BulkOperations.BulkMode.UNORDERED, COVERAGE);
        days.forEach((day, retryAt) -> {
            var query = Query.query(series(key, interval).and("day").is(day.toString()));
            Instant expiresAt = start(day.plusDays(1L + retentionDays));
            bulk.upsert(query, new Update().set("expiresAt", retryAt.isBefore(expiresAt) ? retryAt : expiresAt));
        });
        bulk.execute();
    }

    private void upsert(Query query, Update update, String collection) {
        try {
            mongo.upsert(query, update, collection);
        } catch (DuplicateKeyException concurrentInsert) {
            mongo.updateFirst(query, update, collection);
        }
    }

    private static Criteria instrument(String key) {
        return Criteria.where("provider").is(PROVIDER).and("instrumentKey").is(key);
    }

    private static Update identity(String key) {
        // Supply the legacy market identity as well so the existing CoinDCX indexes can coexist.
        return new Update().setOnInsert("exchange", PROVIDER).setOnInsert("marketType", "COMMODITY")
                .setOnInsert("pair", key);
    }

    private static Criteria series(String key, Interval interval) {
        return instrument(key).and("interval").is(interval.id);
    }

    static Instant start(LocalDate date) {
        return date.atStartOfDay(IST).toInstant();
    }

    record StoredQuote(QuoteData data, Instant lastSuccessfulFetchAt) {}

    private record StoredCandle(Candle confirmed, Candle provisional) {
        Candle candle() { return confirmed == null ? provisional : confirmed; }
    }

    record CoveredDay(String day, Instant expiresAt) {}
}
