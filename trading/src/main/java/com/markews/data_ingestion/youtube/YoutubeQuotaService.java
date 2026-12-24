package com.markews.data_ingestion.youtube;

import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.bson.Document;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.*;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Service;
import reactor.core.publisher.Mono;

@Service
class YoutubeQuotaService {
    static final String USAGE = "youtube_quota_usage";
    static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");
    static class Exhausted extends RuntimeException {}
    enum Bucket { SEARCH, INSERT, OTHER }
    final YoutubeProperties config;
    final ReactiveMongoTemplate db;
    final MeterRegistry metrics;
    private final Map<Bucket, AtomicInteger> remaining = new EnumMap<>(Bucket.class);

    YoutubeQuotaService(YoutubeProperties config, ReactiveMongoTemplate db, MeterRegistry metrics) {
        this.config = config;
        this.db = db;
        this.metrics = metrics;
        for (var bucket : Bucket.values()) {
            remaining.put(bucket, metrics.gauge("youtube.quota.remaining",
                    List.of(io.micrometer.core.instrument.Tag.of("bucket", bucket.name())),
                    new AtomicInteger(limit(bucket))));
        }
    }

    static Bucket bucket(String endpoint) {
        return switch (endpoint) {
            case "search" -> Bucket.SEARCH;
            case "videos.insert" -> Bucket.INSERT;
            default -> Bucket.OTHER;
        };
    }

    int limit(Bucket bucket) {
        int total = switch (bucket) {
            case SEARCH -> config.getSearchLimit();
            case INSERT -> config.getInsertLimit();
            case OTHER -> config.getOtherLimit();
        };
        return Math.max(0, (int) (total * .9));
    }

    static LocalDate today() { return LocalDate.now(PACIFIC); }
    static Instant reset() { return today().plusDays(1).atStartOfDay(PACIFIC).toInstant(); }

    // One conditional write charges both the shared bucket and its endpoint, including retries.
    Mono<Void> reserve(String endpoint) {
        return Mono.defer(() -> {
            var day = today().toString();
            var bucket = bucket(endpoint);
            int cap = limit(bucket);
            if (cap == 0) return Mono.error(new Exhausted());
            var filter = where("_id").is(day + ":" + bucket).and("blocked").ne(true)
                    .and("quotaUnits").lt(cap);
            var update = new Update().set("quotaDate", day).set("bucket", bucket.name())
                    .inc("requestCount").inc("quotaUnits").inc("endpoint." + endpoint)
                    .currentDate("updatedAt");
            return db.findAndModify(query(filter), update, FindAndModifyOptions.options().upsert(true).returnNew(true),
                    Document.class, USAGE).doOnNext(doc -> {
                        remaining.get(bucket).set(cap - doc.get("quotaUnits", Number.class).intValue());
                        metrics.counter("youtube.quota.units", "endpoint", endpoint).increment();
                    }).onErrorMap(DuplicateKeyException.class, e -> new Exhausted()).then();
        });
    }

    Mono<Void> block(String endpoint) {
        var bucket = bucket(endpoint);
        remaining.get(bucket).set(0);
        return db.updateFirst(query(where("_id").is(today() + ":" + bucket)),
                new Update().set("blocked", true).currentDate("updatedAt"), USAGE).then();
    }

    record Plan(int other, int searches, int slowdown, int searchSlowdown) {
        Duration interval(Duration requested) { return requested.multipliedBy(slowdown); }
    }

    Plan plan() {
        int calls = rounds(config.getLive()) * config.getLiveBatches()
                + rounds(config.getStatistics()) * config.getStatisticsBatches()
                + rounds(config.getDiscovery());
        for (var source : config.getChannels().values()) {
            if (!source.enabled()) continue;
            var interval = source.category().equals("LEARNING") ? config.getEducation() : config.getUploads();
            calls += rounds(config.getMetadata()) + rounds(interval) * 2 * config.getUploadPages();
        }
        int searches = rounds(config.getDiscovery());
        int slowdown = factor(calls, Bucket.OTHER);
        int searchSlowdown = Math.max(slowdown, factor(searches, Bucket.SEARCH));
        return new Plan(Math.ceilDiv(calls, slowdown), Math.ceilDiv(searches, searchSlowdown), slowdown, searchSlowdown);
    }

    private int factor(int calls, Bucket bucket) {
        return Math.max(1, Math.ceilDiv(calls, Math.max(1, limit(bucket))));
    }

    private static int rounds(Duration interval) {
        return (int) Math.ceilDiv(86400L, Math.max(1, interval.toSeconds()));
    }
}
