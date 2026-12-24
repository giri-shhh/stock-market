package com.markews.data_ingestion.twelvedata;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.Duration;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

@Component
class TwelveDataClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        http = metrics.observe(http, metrics.twelveData);
    }

    private RestClient http;
    private final boolean enabled;

    TwelveDataClient(RestClient.Builder builder, @Value("${twelve-data.api-key}") String apiKey) {
        enabled = !apiKey.isBlank();
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(3));
        factory.setReadTimeout(Duration.ofSeconds(5));
        http = builder.baseUrl("https://api.twelvedata.com").requestFactory(factory)
                .defaultHeader(HttpHeaders.AUTHORIZATION, "apikey " + apiKey.trim()).build();
    }

    boolean enabled() {
        return enabled;
    }

    JsonNode quotes(List<String> symbols) {
        return http.get().uri("/quote?symbol={symbols}&interval=1day", String.join(",", symbols))
                .retrieve().body(JsonNode.class);
    }

    JsonNode history(String symbol, String exchange, String interval, int size) {
        return http.get().uri(uri -> {
            uri.path("/time_series").queryParam("symbol", "{symbol}")
                    .queryParam("interval", interval).queryParam("outputsize", size)
                    .queryParam("timezone", "UTC");
            if (!exchange.isEmpty()) uri.queryParam("exchange", "{exchange}");
            return exchange.isEmpty() ? uri.build(symbol) : uri.build(symbol, exchange);
        }).retrieve().body(JsonNode.class);
    }
}
