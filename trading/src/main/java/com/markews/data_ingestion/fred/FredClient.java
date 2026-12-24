package com.markews.data_ingestion.fred;

import com.markews.data_ingestion.observability.MarketMetrics;

import com.markews.data_ingestion.fred.FredSeries.Observation;
import io.micrometer.observation.ObservationRegistry;
import java.math.BigDecimal;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.TreeMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

@Component
@ConditionalOnProperty(name = "fred.enabled", havingValue = "true")
class FredClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        http = metrics.observe(http, metrics.fred);
    }

    private static final String BASE_URL = "https://api.stlouisfed.org";
    private RestClient http;
    private final String apiKey;

    @Autowired
    FredClient(@Value("${fred.api-key}") String apiKey) {
        this(httpBuilder(), apiKey);
    }

    FredClient(RestClient.Builder builder, String apiKey) {
        this.apiKey = apiKey.trim();
        if (this.apiKey.isEmpty()) throw new IllegalStateException("FRED_API_KEY is required when FRED_ENABLED is true");
        // Use a dedicated client to keep the credential-bearing URL out of HTTP observations and spans.
        http = builder.baseUrl(BASE_URL).observationRegistry(ObservationRegistry.NOOP).build();
    }

    private static RestClient.Builder httpBuilder() {
        var transport = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5))
            .followRedirects(HttpClient.Redirect.NEVER).build();
        var factory = new JdkClientHttpRequestFactory(transport);
        factory.setReadTimeout(Duration.ofSeconds(15));
        return RestClient.builder().requestFactory(factory);
    }

    List<Observation> fetch(FredSeries series, LocalDate from) {
        try {
            var body = http.get().uri("/fred/series/observations?series_id={series}&api_key={key}"
                    + "&file_type=json&observation_start={from}&sort_order=asc", series.name(), apiKey, from)
                .accept(MediaType.APPLICATION_JSON)
                .exchange((request, response) -> {
                    if (!response.getStatusCode().is2xxSuccessful()) {
                        throw new RequestFailure("FRED returned HTTP " + response.getStatusCode().value());
                    }
                    return response.bodyTo(JsonNode.class);
                });
            return parse(body, from);
        } catch (RequestFailure failure) {
            throw failure;
        } catch (RuntimeException failure) {
            // Transport and decoder exceptions can include the URL or response body. Discard the cause.
            throw new RequestFailure("FRED request or response could not be processed");
        }
    }

    private static List<Observation> parse(JsonNode body, LocalDate from) {
        var rows = body == null ? null : body.get("observations");
        if (rows == null || !rows.isArray() || body.path("count").asInt(-1) != rows.size()) {
            throw new RequestFailure("Invalid or incomplete FRED observations response");
        }
        var observations = new TreeMap<LocalDate, BigDecimal>();
        for (JsonNode row : rows) {
            var date = LocalDate.parse(row.path("date").asString());
            if (date.isBefore(from)) throw new RequestFailure("FRED returned an observation before the requested date");
            var raw = row.path("value").asString();
            if (".".equals(raw)) continue;
            var value = new BigDecimal(raw);
            var previous = observations.putIfAbsent(date, value);
            if (previous != null && previous.compareTo(value) != 0) {
                throw new RequestFailure("FRED returned conflicting observations for one date");
            }
        }
        return observations.entrySet().stream().map(entry -> new Observation(entry.getKey(), entry.getValue())).toList();
    }

    static final class RequestFailure extends RuntimeException {
        private RequestFailure(String message) {
            super(message);
        }
    }
}
