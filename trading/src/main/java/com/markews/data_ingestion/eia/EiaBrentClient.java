package com.markews.data_ingestion.eia;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.TreeMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

@Component
class EiaBrentClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        http = metrics.observe(http, metrics.eia);
    }

    static final String SERIES = "RBRTE";
    static final int MAX_ROWS = 5_000;
    private RestClient http;
    private final String apiKey;

    EiaBrentClient(RestClient.Builder builder, @Value("${eia.brent.api-key}") String apiKey) {
        this.apiKey = apiKey.trim();
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(15));
        http = builder.baseUrl("https://api.eia.gov").requestFactory(factory).build();
    }

    boolean enabled() {
        return !apiKey.isEmpty();
    }

    List<Observation> fetch(LocalDate from, LocalDate through) {
        JsonNode body = http.get().uri(uri -> uri.path("/v2/petroleum/pri/spt/data/")
            .queryParam("api_key", "{key}")
            .queryParam("frequency", "daily")
            .queryParam("data[0]", "value")
            .queryParam("facets[series][]", SERIES)
            .queryParam("sort[0][column]", "period")
            .queryParam("sort[0][direction]", "asc")
            .queryParam("start", from)
            .queryParam("end", through)
            .queryParam("length", MAX_ROWS)
            .build(apiKey)).retrieve().body(JsonNode.class);
        return parse(body, from, through);
    }

    static List<Observation> parse(JsonNode body, LocalDate from, LocalDate through) {
        if (body == null) throw new IllegalArgumentException("Missing EIA response");
        var response = body.path("response");
        var rows = response.path("data");
        if (!rows.isArray() || !"daily".equals(response.path("frequency").asText())
                || Integer.parseInt(response.path("total").asText()) != rows.size()) {
            throw new IllegalArgumentException("Incomplete EIA daily response");
        }
        var observations = new TreeMap<LocalDate, BigDecimal>();
        for (JsonNode row : rows) {
            var date = LocalDate.parse(row.path("period").asText());
            if (!SERIES.equals(row.path("series").asText()) || date.isBefore(from) || date.isAfter(through)) {
                throw new IllegalArgumentException("Unexpected EIA observation");
            }
            var raw = row.get("value");
            if (raw == null) throw new IllegalArgumentException("Missing EIA value field");
            if (raw.isNull() || (raw.isString() && raw.asText().isBlank())) continue;
            if (!raw.isNumber() && !raw.isString()) throw new IllegalArgumentException("Invalid EIA price");
            var price = new BigDecimal(raw.asText());
            var previous = observations.putIfAbsent(date, price);
            if (previous != null && previous.compareTo(price) != 0) {
                throw new IllegalArgumentException("Conflicting EIA observations for one date");
            }
        }
        if (observations.isEmpty()) throw new IllegalArgumentException("No usable EIA observations");
        return observations.entrySet().stream().map(entry -> new Observation(entry.getKey(), entry.getValue())).toList();
    }

    record Observation(LocalDate date, BigDecimal value) {}
}
