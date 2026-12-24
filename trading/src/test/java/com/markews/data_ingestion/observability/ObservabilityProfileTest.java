package com.markews.data_ingestion.observability;

import com.markews.data_ingestion.service.BitcoinMarketCache;
import io.micrometer.core.instrument.MeterRegistry;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.web.reactive.function.client.WebClient;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.client.RestClient;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(classes = ObservabilityProfileTest.Server.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"management.server.port=0", "management.health.mongodb.enabled=false",
                "market.log.dir=build/test-logs",
                "management.tracing.sampling.probability=1", "management.tracing.export.otlp.enabled=${MARKET_TEST_OTLP:false}"})
@ActiveProfiles("observability")
class ObservabilityProfileTest {
    private static final String TOKEN = UUID.randomUUID().toString();

    @Configuration(proxyBeanMethods = false)
    @EnableAutoConfiguration
    @EnableScheduling
    @Import({ObservabilityConfiguration.class, BitcoinMarketCache.class})
    @RestController
    static class Server {
        @Scheduled(fixedDelay = 100)
        void poll() {}

        @GetMapping("/example/{id}")
        String sample(jakarta.servlet.http.HttpServletResponse response) {
            response.setHeader("X-Test-Trace", io.opentelemetry.api.trace.Span.current().getSpanContext().getTraceId());
            org.slf4j.LoggerFactory.getLogger(Server.class).info("HTTP observation completed");
            return "ok";
        }
    }

    @DynamicPropertySource
    static void credentials(DynamicPropertyRegistry properties) {
        properties.add("MARKET_METRICS_TOKEN", () -> TOKEN);
    }

    @Autowired io.micrometer.tracing.Tracer tracer;
    @Autowired MarketMetrics telemetry;
    @Autowired MeterRegistry registry;
    @Autowired BitcoinMarketCache cache;
    @LocalServerPort int port;
    @LocalManagementPort int management;

    @Test
    void separatesAndProtectsManagementEndpoints() throws Exception {
        try (var client = HttpClient.newHttpClient()) {
            assertThat(get(client, port, "/example/secret-value", null).statusCode()).isEqualTo(200);
            assertThat(get(client, port, "/actuator/prometheus", null).statusCode()).isEqualTo(404);
            assertThat(get(client, management, "/actuator/health/liveness", null).statusCode()).isEqualTo(200);
            assertThat(get(client, management, "/actuator/health/readiness", null).statusCode()).isEqualTo(200);
            assertThat(get(client, management, "/actuator/info", null).statusCode()).isEqualTo(401);
            assertThat(get(client, management, "/actuator/info", TOKEN).statusCode()).isEqualTo(200);
            assertThat(get(client, management, "/actuator/env", TOKEN).statusCode()).isEqualTo(404);
            assertThat(get(client, management, "/actuator/prometheus", "wrong").statusCode()).isEqualTo(401);
            cache.quote();
            registry.counter("legacy", "pair", "sensitive-pair").increment();
            var rest = telemetry.observe(RestClient.builder().baseUrl("http://127.0.0.1:" + port).build(), telemetry.coinApi);
            rest.get().uri("/example/secret-value?token=private-parameter").retrieve().toBodilessEntity();
            telemetry.session(MarketMetrics.Session.NSE, () -> 1);
            var scrape = get(client, management, "/actuator/prometheus", TOKEN);
            assertThat(scrape.statusCode()).isEqualTo(200);
            assertThat(scrape.body()).contains("jvm_memory_used_bytes", "http_server_requests_seconds_bucket",
                    "application=\"", "environment=\"", "service=\"", "version=\"")
                    .contains("market_job_executions_total", "market_ticks_received_total",
                            "market_cache_misses_total", "market_benchmark_age_seconds", "http_client_requests_seconds_bucket")
                    .contains("market_session_open", "market_provider_last_success_timestamp_seconds",
                            "market_database_operation_seconds_bucket", "market_broadcast_duration_seconds_bucket",
                            "market_data_sse_events_dropped_total", "interval=\"1m\"")
                    .doesNotContain("secret-value", TOKEN, "private-parameter", "sensitive-pair");
            var openMetrics = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + management + "/actuator/prometheus"))
                    .header("Authorization", "Bearer " + TOKEN).header("Accept", "application/openmetrics-text").build();
            assertThat(client.send(openMetrics, HttpResponse.BodyHandlers.ofString()).body()).contains("trace_id=");
            assertThat(telemetry.misses.count()).isOne();
            assertThat(registry.get("market.provider.requests").tag("provider", "coindcx").counter().count()).isOne();
        }
    }

    @Test
    void propagatesToWebClientAndPreservesTemplatedServerMetrics() {
        var client = telemetry.observe(WebClient.builder().clientConnector(new JdkClientHttpConnector())
                .baseUrl("http://127.0.0.1:" + port).build(), telemetry.alpacaApi);
        telemetry.flow("market.history.sync").observe(() -> {
            var response = client.get().uri("/example/{id}", "sensitive-value")
                    .retrieve().toBodilessEntity().block();
            assertThat(response.getHeaders().getFirst("X-Test-Trace")).isEqualTo(tracer.currentSpan().context().traceId());
        });
        assertThat(registry.get("market.provider.requests").tag("provider", "alpaca").counter().count()).isOne();
    }

    @Test
    void propagatesThroughVirtualThreadsFuturesAndReactor() {
        try (var executor = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
            telemetry.flow("market.history.sync").observe(() -> {
                String trace = tracer.currentSpan().context().traceId();
                var future = java.util.concurrent.CompletableFuture.supplyAsync(() ->
                        tracer.currentSpan().context().traceId(), TraceTasks.propagating(executor));
                assertThat(future.join()).isEqualTo(trace);
                var reactive = telemetry.batch(reactor.core.publisher.Mono.just("batch")
                        .publishOn(reactor.core.scheduler.Schedulers.parallel())
                        .map(value -> tracer.currentSpan().context().traceId()));
                assertThat(reactive.block()).isEqualTo(trace);
            });
        }
    }

    private HttpResponse<String> get(HttpClient client, int port, String path, String token) throws Exception {
        var builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path));
        if (token != null) builder.header("Authorization", "Bearer " + token);
        return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }
}
