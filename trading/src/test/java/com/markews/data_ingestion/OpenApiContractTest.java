package com.markews.data_ingestion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;
import com.markews.data_ingestion.persistence.WhatsAppMessageRepository;
import com.markews.data_ingestion.service.MarketDataInitializer;
import com.markews.data_ingestion.service.SpotMarketService;
import com.mongodb.client.MongoClient;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletResponse;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashSet;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.core.task.AsyncTaskExecutor;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "coindcx.cache.sse-timeout-ms=3000",
        "coindcx.history.persistence-enabled=false",
        "eia.brent.sync-enabled=false",
        "market-events.bls.cron=-",
        "market-events.upstox-futures-cron=-",
        "marketaux.enabled=false",
        "mutual-funds.sync-enabled=false",
        "newsdata.enabled=false",
        "spring.autoconfigure.exclude=org.springframework.boot.data.mongodb.autoconfigure.DataMongoAutoConfiguration",
        "twelve-data.api-key=",
        "upstox.analytics-token=",
        "upstox.commodities.brent.enabled=false"
})
@AutoConfigureMockMvc
@MockitoBean(types = {MongoClient.class, MongoTemplate.class, MarketNewsRepository.class,
        WhatsAppMessageRepository.class, MarketDataInitializer.class, SpotMarketService.class})
class OpenApiContractTest {
    @LocalServerPort int port;
    @Autowired MockMvc mvc;
    @Autowired @Qualifier("requestMappingHandlerMapping") RequestMappingHandlerMapping mappings;
    @Autowired @Qualifier("applicationTaskExecutor") AsyncTaskExecutor executor;
    @Autowired TaskScheduler scheduler;

    @ParameterizedTest
    @EnumSource(names = {"HTTP_1_1", "HTTP_2"})
    void servesMarketStatusOnVirtualThreads(HttpClient.Version version) throws Exception {
        try (var client = HttpClient.newBuilder().version(version).build()) {
            var response = client.send(marketRequest("/status"), HttpResponse.BodyHandlers.ofString());
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(response.version()).isEqualTo(version);
            assertThat(response.headers().firstValue("X-Test-Virtual-Thread")).contains("true");
            assertThat(JsonMapper.builder().build().readTree(response.body()).path("symbol").asString())
                    .isEqualTo("BTCINR");
        }
    }

    @Test
    @Timeout(10)
    void streamsMarketEventsOverHttp2() throws Exception {
        try (var client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_2).build()) {
            var response = client.send(marketRequest("/stream"), HttpResponse.BodyHandlers.ofLines());
            try (var lines = response.body()) {
                assertThat(response.statusCode()).isEqualTo(200);
                assertThat(response.version()).isEqualTo(HttpClient.Version.HTTP_2);
                assertThat(response.headers().firstValue("Content-Type").orElseThrow())
                        .startsWith("text/event-stream");
                assertThat(lines.findFirst()).contains("event:connection-status");
            }
        }
    }

    @Test
    @Timeout(12)
    void marketWarsSendsAnOrderedSnapshotAndRestoresReplayOnReconnect() throws Exception {
        long start = System.currentTimeMillis() - 8_000;
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port
                + "/api/v1/market/market-wars/stream?replayStart=" + start)).GET().build();
        var mapper = JsonMapper.builder().build();
        try (var client = HttpClient.newHttpClient()) {
            long revision;
            var response = client.send(request, HttpResponse.BodyHandlers.ofLines());
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(response.headers().firstValue("X-Accel-Buffering")).contains("no");
            try (var lines = response.body()) {
                var input = lines.filter(line -> !line.isBlank()).iterator();
                assertThat(input.next()).isEqualTo("event:snapshot");
                var snapshot = mapper.readTree(input.next().substring("data:".length()));
                assertThat(snapshot.at("/frame/bulls").asInt()).isGreaterThanOrEqualTo(3);
                assertThat(snapshot.at("/frame/bears").asInt()).isGreaterThanOrEqualTo(1);
                assertThat(snapshot.at("/events/2/combo").asBoolean()).isTrue();
                revision = snapshot.at("/frame/revision").asLong();
                assertThat(input.next()).isEqualTo("event:battle");
                var update = mapper.readTree(input.next().substring("data:".length()));
                assertThat(update.at("/frame/revision").asLong()).isGreaterThan(revision);
            }
            var reconnect = client.send(request, HttpResponse.BodyHandlers.ofLines());
            try (var lines = reconnect.body()) {
                var input = lines.iterator();
                assertThat(input.next()).isEqualTo("event:snapshot");
                var restored = mapper.readTree(input.next().substring("data:".length()));
                assertThat(restored.at("/frame/bulls").asInt()).isGreaterThanOrEqualTo(3);
                assertThat(restored.at("/events/2/delta").asDouble()).isEqualTo(3.5);
            }
        }
    }

    @Test
    void usesVirtualThreadsForSpringManagedBackgroundTasks() throws Exception {
        assertThat(executor.submit(() -> Thread.currentThread().isVirtual()).get(5, TimeUnit.SECONDS)).isTrue();

        var virtual = new CompletableFuture<Boolean>();
        var task = scheduler.scheduleWithFixedDelay(() -> virtual.complete(Thread.currentThread().isVirtual()),
                Duration.ofSeconds(30));
        try {
            assertThat(virtual.get(5, TimeUnit.SECONDS)).isTrue();
        } finally {
            task.cancel(false);
        }
    }

    @Test
    void servesSwaggerUiForTheTradingApi() throws Exception {
        mvc.perform(get("/swagger-ui/index.html"))
                .andExpect(status().isOk())
                .andExpect(content().string(containsString("Swagger UI")));
    }

    @Test
    void documentsEveryMappedTradingOperation() throws Exception {
        var spec = apiDocs();
        assertThat(spec.at("/info/title").asText()).isEqualTo("Markews Trading API");
        var paths = spec.path("paths");
        var operationIds = new HashSet<String>();
        var documentedRoutes = new HashSet<String>();

        for (var mapping : mappings.getHandlerMethods().keySet()) {
            for (var route : mapping.getPatternValues()) {
                if (!route.startsWith("/api/")) continue;
                var path = route.replaceAll("\\{([^}:]+):[^}]+\\}", "{$1}");
                for (var method : mapping.getMethodsCondition().getMethods()) {
                    var operation = paths.path(path).path(method.name().toLowerCase(Locale.ROOT));
                    var label = method + " " + path;
                    // Spring handlers differentiated by query parameters share one OpenAPI operation.
                    if (!documentedRoutes.add(label)) continue;
                    assertThat(operation.path("summary").asText()).as(label).isNotBlank();
                    assertThat(operation.path("description").asText()).as(label).isNotBlank();
                    assertThat(operation.path("tags").path(0).asString()).as(label)
                            .isNotBlank().doesNotEndWith("-controller");
                    assertThat(operation.path("responses").propertyStream()
                            .filter(response -> response.getKey().matches("2[0-9]{2}"))).as(label)
                            .anySatisfy(response -> assertThat(response.getValue().path("description").asText())
                                    .isNotBlank().isNotIn("OK", "No Content"));
                    assertThat(operationIds.add(operation.path("operationId").asText())).as(label).isTrue();
                    for (var parameter : operation.path("parameters")) {
                        assertThat(parameter.path("description").asText())
                                .as("%s parameter %s", label, parameter.path("name").asText()).isNotBlank();
                    }
                }
            }
        }
        var publishedOperations = paths.valueStream().mapToLong(JsonNode::size).sum();
        assertThat(operationIds).isNotEmpty().hasSize((int) publishedOperations);
    }

    @Test
    void describesSchemasAndMediaTypesForRepresentativeRoutes() throws Exception {
        var spec = apiDocs();
        var paths = spec.path("paths");
        var candles = paths.path("/api/v1/market/btc/history").path("get");
        var limit = candles.path("parameters").valueStream()
                .filter(parameter -> parameter.path("name").asText().equals("limit")).findFirst().orElseThrow();
        assertThat(limit.at("/schema/default").asInt()).isEqualTo(500);
        assertThat(limit.at("/schema/maximum").asInt()).isEqualTo(1000);
        assertThat(candles.at("/responses/200/content/application~1json/schema/items/$ref").asText())
                .endsWith("/BitcoinCandle");
        assertThat(candles.at("/responses/400/description").asText()).contains("time range");
        assertThat(candles.at("/responses/503/content/application~1json/schema/$ref").asText()).endsWith("/HttpError");

        var stream = paths.path("/api/v1/market/upstox/stream").path("get");
        assertThat(stream.at("/responses/200/content/text~1event-stream/schema/type").asText())
                .isEqualTo("string");
        assertThat(stream.at("/responses/200/headers/X-Accel-Buffering/schema/example").asText())
                .isEqualTo("no");

        var webhook = paths.path("/api/v1/whatsapp/webhook");
        assertThat(webhook.at("/get/responses/403/content/text~1plain/schema/type").asText()).isEqualTo("string");
        assertThat(webhook.at("/post/requestBody/content/application~1json/schema/type").asText()).isEqualTo("object");
        assertThat(webhook.at("/post/responses/401/content").isMissingNode()).isTrue();
        assertThat(webhook.at("/post/responses/200/content").isMissingNode()).isTrue();

        var bulk = paths.path("/api/v1/whatsapp/messages/bulk").path("post");
        assertThat(bulk.at("/requestBody/content/application~1json/schema/$ref").asText()).endsWith("/Bulk");
        assertThat(bulk.at("/responses/200/content/application~1json/schema/$ref").asText())
                .endsWith("/EnvelopeBulkResult");
        assertThat(bulk.at("/responses/400/content/application~1json/schema/oneOf").size()).isEqualTo(2);
        assertThat(spec.at("/components/schemas/Bulk/properties/recipients/minItems").asInt()).isEqualTo(1);

        var news = paths.path("/api/market-news/providers/newsdata/latest").path("get");
        assertThat(news.at("/responses/200/content/application~1json/schema/$ref").asText())
                .endsWith("/NewsDataNewsResponse");

        var commodities = paths.path("/api/v1/market/commodities/{id}").path("get");
        assertThat(commodities.at("/responses/200/content/application~1json/schema/$ref").asText())
                .endsWith("/UpstoxCommodityQuote");
        assertThat(spec.at("/components/schemas/SpotMarketSnapshot/properties/quote/$ref").asText())
                .endsWith("/CoinDcxSpotQuote");
        assertThat(spec.at("/components/schemas/QuoteSnapshot/properties/quotes/items/$ref").asText())
                .endsWith("/UpstoxQuote");
    }

    private JsonNode apiDocs() throws Exception {
        var result = mvc.perform(get("/v3/api-docs")).andExpect(status().isOk()).andReturn();
        return JsonMapper.builder().build().readTree(result.getResponse().getContentAsString());
    }

    private HttpRequest marketRequest(String endpoint) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1/market/btc" + endpoint))
                .timeout(Duration.ofSeconds(5))
                .build();
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class TransportProbe {
        @Bean
        Filter virtualThreadProbe() {
            return (request, response, chain) -> {
                ((HttpServletResponse) response).setHeader("X-Test-Virtual-Thread",
                        Boolean.toString(Thread.currentThread().isVirtual()));
                chain.doFilter(request, response);
            };
        }
    }
}
