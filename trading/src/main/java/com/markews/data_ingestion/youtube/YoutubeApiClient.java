package com.markews.data_ingestion.youtube;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.atomic.AtomicLong;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.beans.factory.annotation.*;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;
import reactor.util.retry.Retry;
import tools.jackson.databind.JsonNode;

@Component
class YoutubeApiClient {
    record Page<T>(List<T> items, String nextPageToken) {}
    record Channel(String id, Snippet snippet, Details contentDetails) {}
    record Details(String duration, Map<String, String> relatedPlaylists, String videoId) {}
    record Thumbnail(String url) {}
    record Snippet(String title, String description, String channelId, String channelTitle, String country,
                   String defaultLanguage, String defaultAudioLanguage, String liveBroadcastContent,
                   java.time.Instant publishedAt, Map<String, Thumbnail> thumbnails) {
        String image() {
            if (thumbnails == null) return null;
            for (String size : List.of("medium", "high", "default"))
                if (thumbnails.containsKey(size)) return thumbnails.get(size).url();
            return null;
        }
    }
    record Playlist(String id, Snippet snippet) {}
    record Upload(Details contentDetails) {}
    record Hit(Map<String, String> id) {}
    record Stats(Long viewCount, Long likeCount, Long commentCount) {}
    record Status(boolean embeddable, String privacyStatus, String uploadStatus) {}
    record Stream(Long concurrentViewers, java.time.Instant scheduledStartTime, java.time.Instant actualStartTime,
                  java.time.Instant actualEndTime) {}
    record Video(String id, Snippet snippet, Details contentDetails, Stats statistics, Status status,
                 Stream liveStreamingDetails) {}
    record Request(String endpoint, String parts, Map<String, String> params, String pageToken) {}
    static class Temporary extends RuntimeException {}
    static class Rejected extends RuntimeException {}

    private final WebClient web;
    private final YoutubeQuotaService quota;
    private final YoutubeProperties config;
    private final MeterRegistry metrics;
    private final AtomicLong next = new AtomicLong();
    final boolean enabled;

    @Autowired
    YoutubeApiClient(YoutubeProperties config, YoutubeQuotaService quota, MeterRegistry metrics,
                     @Value("${YOUTUBE_API_KEY:}") String key) {
        this(config, quota, metrics, WebClient.builder().baseUrl("https://youtube.googleapis.com/youtube/v3")
                .clientConnector(new JdkClientHttpConnector(HttpClient.newBuilder()
                        .connectTimeout(config.getConnectTimeout()).build()))
                .codecs(codecs -> codecs.defaultCodecs().maxInMemorySize(4 * 1024 * 1024))
                .defaultHeader("X-Goog-Api-Key", key.trim()).build(), config.isEnabled() && !key.isBlank());
    }

    YoutubeApiClient(YoutubeProperties config, YoutubeQuotaService quota, MeterRegistry metrics,
                     WebClient web, boolean enabled) {
        this.config = config;
        this.quota = quota;
        this.metrics = metrics;
        this.web = web;
        this.enabled = enabled;
    }

    Mono<Page<Channel>> channel(String handle) {
        return read(new Request("channels", "snippet,contentDetails", Map.of("forHandle", handle), null),
                new ParameterizedTypeReference<>() {});
    }

    Mono<Page<Upload>> uploads(String playlist, String token) {
        return read(new Request("playlistItems", "contentDetails", Map.of("playlistId", playlist), token),
                new ParameterizedTypeReference<>() {});
    }

    Mono<Page<Playlist>> playlists(String channelId, String token) {
        return read(new Request("playlists", "snippet", Map.of("channelId", channelId), token),
                new ParameterizedTypeReference<>() {});
    }

    Mono<Page<Video>> videos(List<String> ids) {
        return read(new Request("videos", "snippet,contentDetails,statistics,status,liveStreamingDetails",
                Map.of("id", String.join(",", ids)), null), new ParameterizedTypeReference<>() {});
    }

    Mono<Page<Hit>> live(String channelId, String token) {
        return read(new Request("search", "snippet", Map.of("type", "video", "eventType", "live",
                "videoEmbeddable", "true", "channelId", channelId), token),
                new ParameterizedTypeReference<>() {});
    }

    private <T> Mono<Page<T>> read(Request request, ParameterizedTypeReference<Page<T>> type) {
        if (!enabled) return Mono.error(new Rejected());
        String endpoint = request.endpoint();
        return Mono.defer(() -> {
            long now = System.currentTimeMillis();
            long slot = next.getAndUpdate(t -> Math.max(now, t) + Math.ceilDiv(60000, Math.max(1, config.getRequestsPerMinute())));
            return Mono.delay(Duration.ofMillis(Math.max(0, slot - now))).then(quota.reserve(endpoint))
                    .then(Mono.defer(() -> {
                        var timer = Timer.start(metrics);
                        metrics.counter("youtube.requests", "endpoint", endpoint).increment();
                        return web.get().uri(uri -> {
                            uri.path("/" + endpoint).queryParam("part", request.parts());
                            if (!endpoint.equals("videos")) uri.queryParam("maxResults", 50);
                            request.params().forEach(uri::queryParam);
                            if (request.pageToken() != null) uri.queryParam("pageToken", request.pageToken());
                            return uri.build();
                        }).exchangeToMono(response -> {
                            int status = response.statusCode().value();
                            if (status == 200) return response.bodyToMono(type)
                                    .filter(p -> p.items() != null).switchIfEmpty(Mono.error(new Rejected()));
                            if (status == 429 || status >= 500) return Mono.error(new Temporary());
                            return response.bodyToMono(JsonNode.class).flatMap(body -> {
                                String reason = body.path("error").path("errors").path(0).path("reason").asString("");
                                if (reason.equals("quotaExceeded") || reason.equals("dailyLimitExceeded"))
                                    return quota.block(endpoint).then(Mono.<Page<T>>error(new YoutubeQuotaService.Exhausted()));
                                return Mono.<Page<T>>error(reason.endsWith("RateLimitExceeded") || reason.equals("rateLimitExceeded")
                                        ? new Temporary() : new Rejected());
                            }).switchIfEmpty(Mono.error(new Rejected()));
                        }).timeout(config.getResponseTimeout())
                          .onErrorMap(e -> !(e instanceof Rejected || e instanceof YoutubeQuotaService.Exhausted),
                                  e -> new Temporary())
                          .doOnError(e -> metrics.counter("youtube.failures", "endpoint", endpoint).increment())
                          .doFinally(signal -> timer.stop(metrics.timer("youtube.latency", "endpoint", endpoint)));
                    }));
        }).retryWhen(Retry.backoff(2, Duration.ofSeconds(1)).filter(Temporary.class::isInstance)
                .onRetryExhaustedThrow((spec, signal) -> new Temporary()));
    }
}
