package com.markews.data_ingestion.youtube;

import static org.springframework.data.domain.Sort.Direction.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static com.markews.data_ingestion.youtube.YoutubeApiClient.*;

import java.time.*;
import java.util.*;
import org.bson.Document;
import org.springframework.data.mongodb.core.*;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;
import reactor.core.publisher.*;

@Component
class YoutubeStore {
    static final String VIDEOS = "youtube_videos", CHANNELS = "youtube_channels", SYNC = "youtube_sync_status";
    static final Duration TTL = Duration.ofDays(29);
    final ReactiveMongoTemplate db;
    final YoutubeProperties config;
    final YoutubeClassifier classifier;
    final Mono<Void> ready;

    record ChannelInfo(String channelId, String channelName, String thumbnailUrl, String uploadsPlaylistId,
                       String country, String language, List<String> categories, int priority) {}

    YoutubeStore(ReactiveMongoTemplate db, YoutubeProperties config, YoutubeClassifier classifier) {
        this.db = db;
        this.config = config;
        this.classifier = classifier;
        ready = Flux.concat(
                db.indexOps(CHANNELS).createIndex(new Index("channelId", ASC).unique()),
                db.indexOps(CHANNELS).createIndex(new Index("enabled", ASC).on("priority", ASC)),
                db.indexOps(VIDEOS).createIndex(new Index("videoId", ASC).unique()),
                db.indexOps(VIDEOS).createIndex(new Index("publishedAt", DESC).on("videoId", DESC)),
                db.indexOps(VIDEOS).createIndex(new Index("viewsSort", DESC).on("videoId", DESC)),
                Flux.just("channelId", "categories", "relatedSymbols", "liveBroadcastContent").concatMap(field ->
                        db.indexOps(VIDEOS).createIndex(new Index(field, ASC).on("publishedAt", DESC))),
                Flux.just(CHANNELS, VIDEOS).concatMap(name ->
                        db.indexOps(name).createIndex(new Index("lastSyncedAt", ASC).expire(TTL)))
        ).then().cache(v -> Duration.ofDays(1), e -> Duration.ofSeconds(30), () -> Duration.ofDays(1));
    }

    Criteria visible() {
        return where("channelId").in(config.ids()).and("lastSyncedAt").gt(Instant.now().minus(TTL));
    }

    Flux<ChannelInfo> channels() {
        return db.find(query(visible().and("enabled").is(true)).with(org.springframework.data.domain.Sort.by("priority")),
                ChannelInfo.class, CHANNELS);
    }

    static Update timestamps() {
        return new Update().setOnInsert("createdAt", Instant.now()).currentDate("updatedAt").currentDate("lastSyncedAt");
    }

    Mono<Void> channel(String handle, YoutubeProperties.Source source, Page<Channel> response) {
        var item = response.items().stream().filter(c -> source.id().equals(c.id())).findFirst();
        if (item.isEmpty()) {
            var filter = query(where("channelId").is(source.id()));
            return db.remove(filter, CHANNELS).then(db.remove(filter, VIDEOS)).then(Mono.error(new Rejected()));
        }
        var channel = item.get();
        var s = channel.snippet();
        String uploads = channel.contentDetails().relatedPlaylists().get("uploads");
        if (uploads == null || uploads.isBlank()) return Mono.error(new Rejected());
        var update = timestamps().set("channelId", channel.id()).set("handle", handle)
                .set("channelName", s.title()).set("description", s.description()).set("thumbnailUrl", s.image())
                .set("country", s.country()).set("language", source.language()).set("uploadsPlaylistId", uploads)
                .set("categories", List.of(source.category())).set("enabled", true).set("priority", source.priority());
        return db.upsert(query(where("_id").is(channel.id())), update, CHANNELS).then();
    }

    static boolean available(Video v) {
        return v.status() != null && v.status().embeddable() && "public".equals(v.status().privacyStatus())
                && ("processed".equals(v.status().uploadStatus()) || "uploaded".equals(v.status().uploadStatus()))
                && v.snippet() != null && v.snippet().publishedAt() != null && v.snippet().image() != null;
    }

    static String broadcast(Video video) {
        var stream = video.liveStreamingDetails();
        if (stream != null && stream.actualEndTime() != null) return "none";
        if (stream != null && stream.actualStartTime() != null) return "live";
        return Objects.toString(video.snippet().liveBroadcastContent(), "none");
    }

    Mono<Integer> save(List<String> requested, List<Video> results, Map<String, ChannelInfo> channels) {
        var missing = new HashSet<>(requested);
        var batch = db.bulkOps(BulkOperations.BulkMode.UNORDERED, VIDEOS);
        int count = 0;
        for (var v : results) {
            if (!available(v)) continue;
            var s = v.snippet();
            var channel = channels.get(s.channelId());
            if (channel == null || !missing.remove(v.id())) continue;
            var stats = v.statistics() == null ? new Stats(null, null, null) : v.statistics();
            var stream = v.liveStreamingDetails() == null ? new Stream(null, null, null, null) : v.liveStreamingDetails();
            String state = broadcast(v);
            var labels = classifier.classify(s.title(), s.description(), channel.categories(), state.equals("live"));
            String duration = v.contentDetails() == null ? null : v.contentDetails().duration();
            Long seconds = null;
            if (duration != null) {
                try { seconds = Duration.parse(duration).toSeconds(); }
                catch (DateTimeException ignored) { /* No usable duration for this broadcast. */ }
            }
            var update = timestamps().set("videoId", v.id()).set("channelId", s.channelId())
                    .set("channelName", channel.channelName()).set("channelThumbnail", channel.thumbnailUrl())
                    .set("financial", classifier.relevant(s.title(), channel.categories()))
                    .set("title", s.title()).set("description", s.description()).set("thumbnailUrl", s.image())
                    .set("publishedAt", s.publishedAt()).set("duration", duration).set("durationSeconds", seconds)
                    .set("viewCount", stats.viewCount()).set("likeCount", stats.likeCount()).set("commentCount", stats.commentCount())
                    .set("viewsSort", stats.viewCount() == null ? -1L : stats.viewCount())
                    .set("liveBroadcastContent", state).set("concurrentViewers", stream.concurrentViewers())
                    .set("scheduledStartTime", stream.scheduledStartTime()).set("actualStartTime", stream.actualStartTime())
                    .set("actualEndTime", stream.actualEndTime()).set("embeddable", true)
                    .set("language", Objects.toString(s.defaultAudioLanguage(), Objects.toString(s.defaultLanguage(), channel.language())))
                    .set("country", channel.country()).set("categories", labels.categories()).set("relatedSymbols", labels.relatedSymbols());
            batch.upsert(query(where("_id").is(v.id())), update);
            count++;
        }
        if (!missing.isEmpty()) batch.remove(query(where("videoId").in(missing)));
        return batch.execute().thenReturn(count);
    }
}
