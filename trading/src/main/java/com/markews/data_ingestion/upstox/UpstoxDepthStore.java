package com.markews.data_ingestion.upstox;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.markews.data_ingestion.upstox.UpstoxIndices.Depth;
import com.markews.data_ingestion.upstox.UpstoxIndices.Level;
import com.mongodb.MongoCommandException;
import com.mongodb.client.model.CreateCollectionOptions;
import com.mongodb.client.model.TimeSeriesOptions;
import org.bson.Document;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.stereotype.Repository;

import static java.util.concurrent.TimeUnit.SECONDS;

@Repository
class UpstoxDepthStore {
    static final String COLLECTION = "upstox_depth";
    private static final Logger LOG = LoggerFactory.getLogger(UpstoxDepthStore.class);
    private final MongoTemplate mongo;
    private final long bucketMillis;
    private final long retention;
    private final Map<Bucket, Depth> pending = new LinkedHashMap<>();
    private final Object initialization = new Object();
    private boolean ready;

    UpstoxDepthStore(MongoTemplate mongo, @Value("${upstox.depth.bucket-seconds:5}") int seconds,
                     @Value("${upstox.depth.retention-days:14}") int days) {
        if (seconds < 1 || seconds > 3600 || days < 1 || days > 3650) {
            throw new IllegalArgumentException("Invalid order book interval or retention");
        }
        this.mongo = mongo;
        bucketMillis = seconds * 1000L;
        retention = Duration.ofDays(days).toSeconds();
    }

    private record Bucket(String instrument, long start) {}

    static String identity(String key, LocalDate expiry) {
        return expiry == null ? key : key + "/" + expiry;
    }

    // Never block the socket on MongoDB. Keep only the last observation of each bucket.
    synchronized void offer(Depth book) {
        var bucket = new Bucket(identity(book.key(), book.expiry()), book.timestamp() / bucketMillis * bucketMillis);
        pending.merge(bucket, book, (a, b) -> a.timestamp() > b.timestamp() ? a : b);
        if (pending.size() > 10_000) pending.remove(pending.keySet().iterator().next());
    }

    synchronized Map<Bucket, Depth> drain(long now) {
        var closed = new LinkedHashMap<Bucket, Depth>();
        pending.entrySet().removeIf(entry -> {
            if (entry.getKey().start() + bucketMillis > now) return false;
            closed.put(entry.getKey(), entry.getValue());
            return true;
        });
        return closed;
    }

    void flush() {
        var batch = drain(System.currentTimeMillis());
        if (batch.isEmpty()) return;
        try {
            ensureCollection();
            var rows = new ArrayList<Document>();
            batch.forEach((bucket, book) -> rows.add(new Document("instrument", bucket.instrument())
                    .append("at", new Date(book.timestamp())).append("bucket", bucket.start())
                    .append("bids", levels(book.bids())).append("asks", levels(book.asks()))));
            mongo.getCollection(COLLECTION).insertMany(rows);
        } catch (RuntimeException failure) {
            batch.values().forEach(this::offer);
            LOG.warn("Upstox depth history write deferred");
        }
    }

    private void ensureCollection() {
        // Separate from the pending-map lock, including during Mongo outages.
        synchronized (initialization) {
            if (ready) return;
            var db = mongo.getDb();
            try {
                db.createCollection(COLLECTION, new CreateCollectionOptions()
                        .timeSeriesOptions(new TimeSeriesOptions("at").metaField("instrument"))
                        .expireAfter(retention, SECONDS));
            } catch (MongoCommandException existing) {
                if (existing.getErrorCode() != 48) throw existing;
                db.runCommand(new Document("collMod", COLLECTION).append("expireAfterSeconds", retention));
            }
            ready = true;
        }
    }

    private static List<Document> levels(List<Level> levels) {
        return levels.stream().map(level -> new Document("price", level.price().doubleValue())
                .append("quantity", level.quantity().longValueExact())).toList();
    }

    private static List<Level> levels(Document row, String side) {
        return row.getList(side, Document.class).stream().map(level ->
                new Level(BigDecimal.valueOf(level.getDouble("price")), BigDecimal.valueOf(level.getLong("quantity")))).toList();
    }

    record Sample(long timestamp, List<Level> bids, List<Level> asks) {}

    List<Sample> history(String instrument, long from, long through, int seconds) {
        ensureCollection();
        long interval = Math.max(bucketMillis, seconds * 1000L);
        var match = new Document("instrument", instrument)
                .append("at", new Document("$gte", new Date(from)).append("$lte", new Date(through)));
        // Time-series collections are append-only. Collapse retries and coarsen without adding resting quantities.
        var bucket = new Document("$floor", new Document("$divide", List.of(new Document("$toLong", "$at"), interval)));
        var pipeline = List.of(new Document("$match", match), new Document("$sort", new Document("at", -1)),
                new Document("$group", new Document("_id", bucket).append("sample", new Document("$first", "$$ROOT"))),
                new Document("$sort", new Document("_id", -1)), new Document("$limit", 6000));
        var result = new ArrayList<Sample>();
        for (var entry : mongo.getCollection(COLLECTION).aggregate(pipeline)) {
            var row = entry.get("sample", Document.class);
            result.add(new Sample(row.getDate("at").getTime(), levels(row, "bids"), levels(row, "asks")));
        }
        Collections.reverse(result);
        return result;
    }
}
