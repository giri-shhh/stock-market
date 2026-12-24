package com.markews.data_ingestion.youtube;

import static com.markews.data_ingestion.youtube.YoutubeStore.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import org.bson.Document;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import reactor.core.publisher.*;

@Service
class YoutubeSyncService {
    private final YoutubeStore store;
    private final YoutubeApiClient api;
    private final YoutubeProperties config;
    private final YoutubeQuotaService quota;
    private final MeterRegistry metrics;
    private final AtomicLong active, success;

    YoutubeSyncService(YoutubeStore store, YoutubeApiClient api, YoutubeQuotaService quota, MeterRegistry metrics) {
        this.store = store;
        this.api = api;
        this.config = store.config;
        this.quota = quota;
        this.metrics = metrics;
        active = metrics.gauge("youtube.active.live", new AtomicLong());
        success = metrics.gauge("youtube.sync.last.success", new AtomicLong());
    }

    @Scheduled(initialDelayString = "${youtube.start-delay:PT15S}", fixedRateString = "${youtube.tick:PT1M}")
    void tick() {
        if (api.enabled) run(false).subscribe(ignored -> {}, error -> metrics.counter("youtube.sync.errors").increment());
    }

    void tickManual() {
        if (!api.enabled) throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE, "Market TV sync disabled");
        run(true).subscribe(ignored -> {}, error -> metrics.counter("youtube.sync.errors").increment());
    }

    // The work deadline is shorter than the Mongo lease. A stale owner cannot release its successor's lease.
    Mono<Boolean> run(boolean manual) {
        if (!api.enabled || config.ids().isEmpty()) return Mono.just(false);
        return Mono.usingWhen(store.ready.then(Mono.defer(() -> {
            var filter = query(where("_id").is("scheduler").and("leaseUntil").lte(Instant.now()));
            var update = new Update().set("owner", UUID.randomUUID().toString())
                    .set("leaseUntil", Instant.now().plusSeconds(300)).set("provider", "youtube");
            return store.db.findAndModify(filter, update, FindAndModifyOptions.options().upsert(true).returnNew(true),
                    Document.class, SYNC).onErrorResume(DuplicateKeyException.class, error -> Mono.empty());
        })), lease -> {
            var timer = Timer.start(metrics);
            return cycle(manual).timeout(Duration.ofSeconds(270)).thenReturn(true)
                    .doFinally(signal -> timer.stop(metrics.timer("youtube.sync.duration")));
        }, lease -> store.db.updateFirst(query(where("_id").is("scheduler").and("owner").is(lease.getString("owner"))),
                new Update().set("leaseUntil", Instant.EPOCH).unset("owner"), SYNC)).defaultIfEmpty(false);
    }

    private Mono<Void> cycle(boolean manual) {
        var plan = quota.plan();
        var enabled = config.getChannels().entrySet().stream().filter(e -> e.getValue().enabled())
                .sorted(Comparator.comparingInt(e -> e.getValue().priority())).toList();
        return store.db.updateMulti(query(where("channelId").nin(config.ids()).and("enabled").is(true)),
                        new Update().set("enabled", false).currentDate("updatedAt"), CHANNELS)
                .thenMany(Flux.fromIterable(enabled).concatMap(entry -> {
                    var source = entry.getValue();
                    return job("channel", source.id(), plan.interval(config.getMetadata()), manual,
                            () -> api.channel(entry.getKey()).flatMap(page -> store.channel(entry.getKey(), source, page)));
                })).then(store.channels().collectMap(ChannelInfo::channelId, c -> c, LinkedHashMap::new))
                .flatMap(channels -> {
                    if (channels.isEmpty()) return Mono.empty();
                    return job("live", null, plan.interval(config.getLive()), manual,
                            () -> refresh(true, channels))
                            .thenMany(Flux.fromIterable(channels.values()).concatMap(channel -> {
                                var interval = channel.categories().contains("LEARNING") ? config.getEducation() : config.getUploads();
                                return job("uploads", channel.channelId(), plan.interval(interval), manual,
                                        () -> sync(uploads(channel, null, config.getUploadPages()), channels));
                            })).then(job("discovery", null, config.getDiscovery().multipliedBy(plan.searchSlowdown()),
                                    manual, () -> discover(channels)))
                            .then(job("statistics", null, plan.interval(config.getStatistics()), manual,
                                    () -> refresh(false, channels)))
                            .then(store.db.count(query(store.visible().and("financial").is(true).and("liveBroadcastContent").is("live")), VIDEOS)
                                    .doOnNext(active::set)).then();
                });
    }

    private Mono<Void> job(String type, String channel, Duration interval, boolean manual, Supplier<Mono<Void>> work) {
        String id = type + ":" + Objects.toString(channel, "all");
        var filter = query(where("_id").is(id));
        return Mono.defer(() -> store.db.findOne(filter, Document.class, SYNC).defaultIfEmpty(new Document())
                .flatMap(status -> {
                    Instant now = Instant.now();
                    Date next = status.getDate("nextSyncAt");
                    if (next != null && next.toInstant().isAfter(now)
                            && (!manual || "QUOTA".equals(status.getString("status")))) return Mono.empty();
                    var start = new Update().set("provider", "youtube").set("channelId", channel).set("syncType", type)
                            .set("lastAttemptAt", now).set("status", "RUNNING");
                    return store.db.upsert(filter, start, SYNC).then(Mono.defer(work))
                            .then(Mono.defer(() -> store.db.updateFirst(filter, new Update().set("status", "OK")
                                    .currentDate("lastSuccessfulSync").unset("errorMessage").set("nextSyncAt", now.plus(interval)), SYNC)))
                            .doOnNext(result -> success.set(Instant.now().getEpochSecond()))
                            .onErrorResume(error -> {
                                metrics.counter("youtube.sync.failures", "job", type).increment();
                                boolean exhausted = error instanceof YoutubeQuotaService.Exhausted;
                                return store.db.updateFirst(filter, new Update().set("status", exhausted ? "QUOTA" : "FAILED")
                                        .set("errorMessage", exhausted ? "Budget unavailable" : "Synchronization failed")
                                        .set("nextSyncAt", exhausted ? YoutubeQuotaService.reset() : now.plusSeconds(300)), SYNC);
                            }).then();
                }));
    }

    Flux<String> uploads(ChannelInfo channel, String token, int pages) {
        return api.uploads(channel.uploadsPlaylistId(), token).flatMapMany(page -> {
            var ids = page.items().stream().map(item -> item.contentDetails().videoId()).distinct().toList();
            if (pages <= 1 || page.nextPageToken() == null || ids.isEmpty()) return Flux.fromIterable(ids);
            var known = query(where("videoId").in(ids).and("lastSyncedAt").gte(Instant.now().minus(Duration.ofDays(1))));
            return Flux.fromIterable(ids).concatWith(store.db.exists(known, VIDEOS).flatMapMany(found ->
                    found ? Flux.empty() : uploads(channel, page.nextPageToken(), pages - 1)));
        });
    }

    private Mono<Void> refresh(boolean live, Map<String, ChannelInfo> channels) {
        var criteria = where("channelId").in(channels.keySet());
        if (live) criteria.and("liveBroadcastContent").in("live", "upcoming");
        else criteria.and("liveBroadcastContent").is("none").and("lastSyncedAt").lt(Instant.now().minus(config.getStatistics()));
        var query = query(criteria).with(Sort.by("lastSyncedAt")).limit(50 * (live ? config.getLiveBatches() : config.getStatisticsBatches()));
        query.fields().include("videoId");
        return sync(store.db.find(query, Document.class, VIDEOS).map(doc -> doc.getString("videoId")), channels);
    }

    private Mono<Void> discover(Map<String, ChannelInfo> channels) {
        // Rotate a single search slot globally, preferring news channels with no known active stream.
        var live = query(where("liveBroadcastContent").is("live").and("financial").is(true));
        return store.db.findDistinct(live, "channelId", VIDEOS, String.class).collectList().flatMap(busy -> {
            var candidates = channels.values().stream().filter(c -> !c.categories().contains("LEARNING"))
                    .filter(c -> !busy.contains(c.channelId())).toList();
            if (candidates.isEmpty()) return Mono.empty();
            return store.db.findAndModify(query(where("_id").is("discovery:all")), new Update().inc("rotation"),
                    Document.class, SYNC).flatMap(doc -> {
                int index = Math.floorMod(((Number) doc.getOrDefault("rotation", 0)).intValue(), candidates.size());
                return api.live(candidates.get(index).channelId(), null).flatMap(page -> sync(
                        Flux.fromIterable(page.items()).map(hit -> hit.id().get("videoId")), channels));
            });
        });
    }

    Mono<Void> sync(Flux<String> ids, Map<String, ChannelInfo> channels) {
        return ids.distinct().buffer(50).concatMap(batch -> api.videos(batch)
                .flatMap(page -> store.save(batch, page.items(), channels))
                .doOnNext(n -> metrics.counter("youtube.videos.synchronized").increment(n))).then();
    }
}
