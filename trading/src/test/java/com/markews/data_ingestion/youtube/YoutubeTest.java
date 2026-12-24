package com.markews.data_ingestion.youtube;

import static com.markews.data_ingestion.youtube.YoutubeApiClient.*;
import static com.markews.data_ingestion.youtube.YoutubeStore.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.mongodb.reactivestreams.client.MongoClients;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.*;
import java.util.*;
import java.util.stream.IntStream;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import org.bson.Document;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.ReactiveMongoTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.*;

class YoutubeTest {
    final SimpleMeterRegistry metrics = new SimpleMeterRegistry();
    final YoutubeProperties config = new YoutubeProperties();
    final YoutubeQuotaService quota = mock(YoutubeQuotaService.class);
    static final String CHANNEL = "UC0123456789012345678901";
    static final String VIDEO = "testvideo01";
    final YoutubeProperties.Source source = new YoutubeProperties.Source(CHANNEL, "INDIA", "en", 1, true);

    @BeforeEach
    void setup() {
        config.setRequestsPerMinute(60000);
        config.setChannels(Map.of("example", source));
        when(quota.reserve(anyString())).thenReturn(Mono.empty());
        when(quota.block(anyString())).thenReturn(Mono.empty());
    }

    @Test
    void mapsChannelsAndPageTokensAndSuppressesProviderErrors() throws Exception {
        try (var server = new MockWebServer()) {
            server.start();
            var client = new YoutubeApiClient(config, quota, metrics, WebClient.create(server.url("/").toString()), true);
            server.enqueue(json("""
                    {"items":[{"id":"channel","contentDetails":{"relatedPlaylists":{"uploads":"playlist"}},
                    "snippet":{"title":"Market","unrelated":"ignored"}}]}
                    """));
            var channel = client.channel("example").block().items().getFirst();
            assertEquals("playlist", channel.contentDetails().relatedPlaylists().get("uploads"));
            assertTrue(server.takeRequest().getPath().contains("forHandle=example"));
            server.enqueue(json("""
                    {"items":[{"contentDetails":{"videoId":"abc"}}],"nextPageToken":"next"}
                    """));
            assertEquals("next", client.uploads("playlist", "previous").block().nextPageToken());
            assertTrue(server.takeRequest().getPath().contains("pageToken=previous"));
            server.enqueue(json("""
                    {"error":{"errors":[{"reason":"quotaExceeded"}]}}
                    """).setResponseCode(403));
            assertThrows(YoutubeQuotaService.Exhausted.class, () -> client.live(CHANNEL, null).block());
            verify(quota).block("search");
            server.enqueue(json("private error").setResponseCode(500));
            server.enqueue(json("""
                    {"items":[{"id":"abc","statistics":{"viewCount":"123"},"snippet":{"publishedAt":"2026-01-01T00:00:00Z"}}]}
                    """));
            var video = client.videos(List.of("abc")).block().items().getFirst();
            assertEquals(123L, video.statistics().viewCount());
            assertNull(video.statistics().likeCount());
            verify(quota, times(2)).reserve("videos");
        }
    }

    private MockResponse json(String body) {
        return new MockResponse().setHeader("Content-Type", "application/json").setBody(body);
    }

    @Test
    void classifiesWithBoundariesAndMultipleAliases() {
        config.setKeywords(Map.of("COMMODITIES", List.of("gold"), "INDICES", List.of("nifty")));
        config.setAliases(Map.of("BTC", List.of("Bitcoin"), "ETH", List.of("ETH"), "NIFTY50", List.of("Nifty 50", "NIFTY50")));
        var classifier = new YoutubeClassifier(config, new MockEnvironment());
        assertFalse(classifier.relevant("Other headlines", List.of("INDIA")));
        assertTrue(classifier.relevant("Nifty 50 Live", List.of("INDIA")));
        var labels = classifier.classify("Nifty 50 & gold", "Bitcoin, methods, https://example.org/eth", List.of("INDIA"), true);
        assertEquals(Set.of("LIVE","COMMODITIES","INDIA","INDICES"), labels.categories());
        assertEquals(Set.of("BTC","NIFTY50"), labels.relatedSymbols());
    }

    @Test
    void throttlesSchedulesAndKeepsIndependentReserves() {
        config.setOtherLimit(1000);
        var service = new YoutubeQuotaService(config, mock(ReactiveMongoTemplate.class), metrics);
        assertEquals(90, service.limit(YoutubeQuotaService.bucket("search")));
        assertEquals(900, service.limit(YoutubeQuotaService.bucket("videos")));
        assertTrue(service.plan().slowdown() > 1);
        assertTrue(service.plan().other() <= 900);
        assertThrows(ResponseStatusException.class, () -> YoutubeController.cursor("publishedAt", "viewsSort:10:" + VIDEO));
    }

    @Test
    void deduplicatesAndBatches() {
        var api = mock(YoutubeApiClient.class);
        var store = mock(YoutubeStore.class);
        var service = new YoutubeSyncService(store, api, quota, metrics);
        when(api.videos(anyList())).thenReturn(Mono.just(new Page<>(List.of(), null)));
        when(store.save(anyList(), anyList(), anyMap())).thenReturn(Mono.just(0));
        var ids = IntStream.range(0,101).mapToObj(Integer::toString).toList();
        service.sync(Flux.fromIterable(ids).repeat(1), Map.of()).block();
        verify(api, times(2)).videos(argThat(batch -> batch.size() == 50));
        verify(api).videos(List.of("100"));
    }

    private Video video(String id, boolean ended) {
        return new Video(id, new Snippet("Markets", "", CHANNEL, "Example", null, null, null, "live",
                Instant.parse("2026-01-01T00:00:00Z"), Map.of("medium", new Thumbnail("image"))),
                new Details("PT1M", null, null), null, new Status(true, "public", "processed"),
                new Stream(null, null, Instant.EPOCH, ended ? Instant.now() : null));
    }

    @Test
    void completedBroadcastLeavesLiveButKeepsRecording() {
        assertEquals("live", broadcast(video(VIDEO, false)));
        assertEquals("none", broadcast(video(VIDEO, true)));
        assertTrue(available(video(VIDEO, true)));
        assertFalse(available(new Video(VIDEO, video(VIDEO, true).snippet(), null, null,
                new Status(false, "private", "processed"), null)));
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "YOUTUBE_TEST_MONGO", matches = "true")
    void syncAndReadThroughIsolatedMongo() {
        try (var client = MongoClients.create("mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=3000")) {
            String database = "test_youtube_" + UUID.randomUUID().toString().replace("-", "");
            var db = new ReactiveMongoTemplate(client, database);
            try {
                var store = new YoutubeStore(db, config, new YoutubeClassifier(config, new MockEnvironment()));
                var api = mock(YoutubeApiClient.class);
                var sync = new YoutubeSyncService(store, api, quota, metrics);
                store.ready.block();
                var channel = new Channel(CHANNEL, video(VIDEO, false).snippet(),
                        new Details(null, Map.of("uploads", "playlist"), null));
                store.channel("example", source, new Page<>(List.of(channel), null)).block();
                var channels = store.channels().collectMap(ChannelInfo::channelId).block();
                assertEquals("playlist", channels.get(CHANNEL).uploadsPlaylistId());
                var ids = List.of(VIDEO, "testvideo02");
                when(api.videos(ids)).thenReturn(Mono.just(new Page<>(List.of(video(VIDEO, false), video(ids.getLast(), true)), null)));
                sync.sync(Flux.fromIterable(ids), channels).block();
                sync.sync(Flux.fromIterable(ids), channels).block();
                var controller = new YoutubeController(store, metrics);
                assertEquals(1, controller.dashboard().block().live().size());
                for (String sort : List.of("latest", "views")) {
                    var first = controller.page(new YoutubeController.Filters(null,null,null,null,null,null,1,sort,null,null,null)).block();
                    var second = controller.page(new YoutubeController.Filters(null,null,null,null,null,first.nextCursor(),1,sort,null,null,null)).block();
                    assertNotEquals(first.items().getFirst().videoId(), second.items().getFirst().videoId());
                    assertNull(second.nextCursor());
                }
                store.save(ids, List.of(video(VIDEO, true)), channels).block();
                assertEquals(0, new YoutubeController(store, metrics).dashboard().block().live().size());
                assertEquals(1, db.count(new org.springframework.data.mongodb.core.query.Query(), VIDEOS).block());
                config.setSearchLimit(2);
                var budget = new YoutubeQuotaService(config, db, metrics);
                budget.reserve("search").block();
                assertThrows(YoutubeQuotaService.Exhausted.class, () -> budget.reserve("search").block());
                budget.reserve("channels").block();
                try (var server = new MockWebServer()) {
                    server.start();
                    server.enqueue(json("""
                            {"items":[{"id":"UC0123456789012345678901","snippet":{"title":"Example"},
                            "contentDetails":{"relatedPlaylists":{"uploads":"playlist"}}}]}
                            """));
                    server.enqueue(json("""
                            {"items":[{"contentDetails":{"videoId":"testvideo01"}}]}
                            """));
                    server.enqueue(json("""
                            {"items":[{"id":"testvideo01","snippet":{"channelId":"UC0123456789012345678901",
                            "title":"New market live","publishedAt":"2026-01-01T00:00:00Z","liveBroadcastContent":"live",
                            "thumbnails":{"medium":{"url":"image"}}},"status":{"embeddable":true,"privacyStatus":"public","uploadStatus":"processed"}}]}
                            """));
                    var provider = new YoutubeApiClient(config, budget, metrics, WebClient.create(server.url("/").toString()), true);
                    var worker = new YoutubeSyncService(store, provider, budget, metrics);
                    assertTrue(worker.run(false).block(Duration.ofSeconds(8)));
                    assertTrue(worker.run(false).block(Duration.ofSeconds(8)));
                    assertEquals(3, server.getRequestCount());
                    assertEquals("New market live", controller.detail(VIDEO).block().getString("title"));
                } catch (java.io.IOException e) { fail(e); }
            } finally {
                Mono.from(client.getDatabase(database).drop()).block();
            }
        }
    }
}
