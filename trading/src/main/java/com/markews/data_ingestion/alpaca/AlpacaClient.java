package com.markews.data_ingestion.alpaca;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.util.UriComponentsBuilder;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Component
class AlpacaClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        telemetry = metrics;
        http = metrics.webClient(http).build();
    }
    MarketMetrics telemetry = MarketMetrics.OFF;

    final AlpacaProperties config;
    final MeterRegistry metrics;
    final Counter received, dropped;
    final Timer marketLatency;
    final ObjectMapper json;
    private WebClient http;
    private final String key, secret;
    private final AtomicLong next = new AtomicLong(), paused = new AtomicLong();
    volatile boolean rejected, verified;
    volatile String error = "";

    AlpacaClient(AlpacaProperties config, MeterRegistry metrics, ObjectMapper json,
            @Value("${ALPACA_API_KEY:}") String key, @Value("${ALPACA_API_SECRET:}") String secret) {
        this.config = config;
        this.metrics = metrics;
        received = metrics.counter("alpaca.websocket.messages.received");
        dropped = metrics.counter("alpaca.websocket.messages.dropped");
        marketLatency = metrics.timer("alpaca.market.data.latency");
        this.json = json;
        this.key = key.trim();
        this.secret = secret.trim();
        http = WebClient.builder().codecs(c -> c.defaultCodecs().maxInMemorySize(24 * 1024 * 1024)).build();
    }

    boolean available() {
        return config.isEnabled() && !key.isBlank() && !secret.isBlank() && !rejected;
    }

    String authentication() {
        return json.writeValueAsString(Map.of("action","auth","key",key,"secret",secret));
    }

    private Mono<Long> permit() {
        return Mono.defer(() -> {
            long now = System.currentTimeMillis();
            long slot = next.getAndUpdate(t -> Math.max(Math.max(now, paused.get()), t)
                    + (long) Math.ceil(60000d / Math.max(1, config.getHistory().getRequestsPerMinute())));
            return Mono.delay(Duration.ofMillis(Math.max(0, Math.max(slot, paused.get()) - now)))
                    .flatMap(n -> System.currentTimeMillis() < paused.get() ? permit() : Mono.just(n));
        });
    }

    static long retryAt(HttpHeaders headers) {
        long now = System.currentTimeMillis();
        String after = headers.getFirst("Retry-After");
        long wait = 0;
        if (after != null) {
            try { wait = now + Long.parseLong(after) * 1000; }
            catch (NumberFormatException e) {
                try { wait = ZonedDateTime.parse(after, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli(); }
                catch (DateTimeException ignored) { }
            }
        }
        try { return Math.max(wait, Long.parseLong(headers.getFirst("X-RateLimit-Reset")) * 1000); }
        catch (NumberFormatException e) { return wait; }
    }

    private static class Permanent extends RuntimeException { }

    private Mono<JsonNode> get(String path, Map<String, ?> params, boolean account, int attempt) {
        return permit().flatMap(n -> {
            if (!available()) return Mono.error(new Permanent());
            var uri = UriComponentsBuilder.fromUriString((account ? config.getAccountBaseUrl()
                    : config.getDataBaseUrl()) + "/v2/" + path);
            if (!account) uri.queryParam("feed", config.getFeed());
            params.forEach((k,v) -> uri.queryParam(k, "{" + k + "}"));
            if (attempt > 0) telemetry.alpacaApi.retry();
            metrics.counter("alpaca.rest.requests").increment();
            return telemetry.alpacaApi.attempt(status -> http.get().uri(uri.encode().buildAndExpand(params).toUri())
                    .header("APCA-API-KEY-ID", key).header("APCA-API-SECRET-KEY", secret)
                    .exchangeToMono(response -> {
                        int code = response.statusCode().value();
                        status.accept(code);
                        var headers = response.headers().asHttpHeaders();
                        if (code == 429 || "0".equals(headers.getFirst("X-RateLimit-Remaining")) || code == 503) {
                            paused.accumulateAndGet(retryAt(headers), Math::max);
                            if (code == 429) metrics.counter("alpaca.rest.rate.limit").increment();
                        }
                        if (code == 200) {
                            if (!account) verified = true;
                            return response.bodyToMono(byte[].class).map(bytes -> json.readTree(bytes))
                                    .switchIfEmpty(Mono.error(new IllegalStateException()));
                        }
                        if (!account && (code == 401 || code == 403)) rejected = true;
                        error = (account ? "Metadata" : "Market data") + " HTTP " + code;
                        return Mono.<JsonNode>error(code == 429 || code >= 500 || code == 408
                                ? new IllegalStateException() : new Permanent());
                    }).timeout(config.getTimeout()));
        }).onErrorResume(e -> {
            metrics.counter("alpaca.rest.errors").increment();
            if (e instanceof Permanent || attempt >= 3) {
                if (!(e instanceof Permanent)) error = "Provider unavailable";
                return Mono.error(new IllegalStateException("Alpaca request unavailable"));
            }
            return Mono.delay(Duration.ofMillis((500L << attempt) + ThreadLocalRandom.current().nextLong(500)))
                    .then(get(path, params, account, attempt + 1));
        });
    }

    Mono<JsonNode> assets() {
        return get("assets", Map.of("status","active","asset_class","us_equity"), true, 0);
    }

    Mono<JsonNode> calendar(LocalDate start, LocalDate end) {
        return get("calendar", Map.of("start",start,"end",end), true, 0);
    }

    Mono<JsonNode> snapshots(Collection<String> symbols) { return latest("snapshots", symbols); }
    Mono<JsonNode> snapshot(String symbol) { return get("stocks/" + symbol + "/snapshot", Map.of(), false, 0); }
    Mono<JsonNode> latest(String resource, Collection<String> symbols) {
        if (!Set.of("snapshots","bars/latest","trades/latest","quotes/latest").contains(resource))
            return Mono.error(new IllegalArgumentException());
        return get("stocks/" + resource, Map.of("symbols",String.join(",", symbols)), false, 0);
    }

    Flux<JsonNode> pages(Collection<String> symbols, String frame, String adjustment, Instant start, Instant end) {
        var params = new HashMap<String,Object>();
        params.put("symbols", String.join(",", symbols));
        params.put("timeframe", frame);
        params.put("start", start);
        params.put("end", end.minusMillis(1));
        params.put("limit", Math.clamp(config.getHistory().getPageSize(),1,10000));
        params.put("adjustment", adjustment);
        params.put("sort","asc");
        return telemetry.alpacaApi.pagination(Flux.defer(() -> {
            var query = new HashMap<>(params);
            return get("stocks/bars", query, false, 0).expand(page -> {
                String token = page.path("next_page_token").asString("");
                if (token.isBlank()) return Mono.empty();
                if (token.equals(query.put("page_token",token))) return Mono.error(new IllegalStateException());
                return get("stocks/bars", query, false, 0);
            }, 1).map(page -> {
                if (!page.has("bars")) throw new IllegalArgumentException();
                return page.path("bars");
            });
        }));
    }
}
