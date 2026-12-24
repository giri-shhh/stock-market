package com.markews.data_ingestion.delta;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.delta.DeltaMarketData.*;

import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.databind.JsonNode;

@Component
class DeltaClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        rest = metrics.observe(rest, metrics.deltaApi);
    }

    private static final String BASE = "https://api.india.delta.exchange";
    private static final DateTimeFormatter EXPIRY_DATE = DateTimeFormatter.ofPattern("dd-MM-uuuu").withZone(ZoneOffset.UTC);
    static final Map<String, Integer> SECONDS = Map.of("1m", 60, "5m", 300, "15m", 900, "30m", 1800, "1d", 86400);
    private RestClient rest;

    DeltaClient() {
        var transport = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        var requests = new JdkClientHttpRequestFactory(transport);
        requests.setReadTimeout(Duration.ofSeconds(8));
        rest = RestClient.builder().requestFactory(requests).build();
    }

    List<Product> products() {
        var products = new LinkedHashMap<Long, Product>();
        var cursors = new HashSet<String>();
        String after = null;
        do {
            var uri = endpoint("/v2/products").queryParam("states", "live")
                .queryParam("contract_types", OPTIONS + "," + FUTURES).queryParam("page_size", 1000);
            if (after != null) uri.queryParam("after", "{after}");
            var page = read(after == null ? uri.build().toUri() : uri.encode().buildAndExpand(after).toUri());
            if (page.path("result").isEmpty()) break;
            for (var row : page.path("result")) {
                var type = text(row.path("contract_type"));
                if (!"live".equals(text(row.path("state"))) || type == null
                    || !List.of(CALL, PUT, PERPETUAL, FUTURE).contains(type)) continue;
                var product = product(row, type);
                if (product.id() <= 0 || product.symbol() == null || product.underlying() == null) {
                    throw new IllegalStateException("Invalid Delta product identity");
                }
                products.put(product.id(), product);
            }
            after = text(page.path("meta").path("after"));
            if (after != null && (!cursors.add(after) || cursors.size() > 25)) {
                throw new IllegalStateException("Invalid Delta catalog pagination");
            }
        } while (after != null);
        return List.copyOf(products.values());
    }

    private static Product product(JsonNode row, String type) {
        var settlement = text(row.path("settlement_time"));
        return new Product(row.path("id").asLong(), text(row.path("symbol")),
            text(row.path("underlying_asset").path("symbol")), type,
            settlement == null ? null : Instant.parse(settlement), number(row.path("strike_price")),
            text(row.path("quoting_asset").path("symbol")), number(row.path("tick_size")), number(row.path("contract_value")),
            text(row.path("contract_unit_currency")), positiveInt(row.path("product_specs").path("rate_exchange_interval")),
            text(row.path("spot_index").path("symbol")));
    }

    List<Quote> tickers(Selection key, Map<Long, Product> listed) {
        var request = endpoint("/v2/tickers").queryParam("contract_types", key.options() ? OPTIONS : FUTURES)
            .queryParam("underlying_asset_symbols", key.underlying());
        if (key.options()) request.queryParam("expiry_date", EXPIRY_DATE.format(key.expiry()));
        var quotes = new ArrayList<Quote>();
        for (var row : read(request.build().toUri()).path("result")) {
            var product = listed.get(row.path("product_id").asLong());
            if (product != null && product.symbol().equals(text(row.path("symbol")))) quotes.add(restQuote(row, product));
        }
        return quotes;
    }

    static Quote restQuote(JsonNode row, Product product) {
        var ts = positiveLong(row.path("timestamp"));
        var quotes = row.path("quotes");
        var g = row.path("greeks");
        var prices = new Prices(ts, number(row.path("close")), number(row.path("mark_price")),
            number(row.path("spot_price")), number(quotes.path("best_bid")), number(quotes.path("best_ask")),
            product.option() ? ivPercent(quotes.path("mark_iv"), row.path("mark_vol")) : null,
            number(row.path("oi_contracts")), !g.isObject() ? null : new Greeks(number(g.path("delta")),
                number(g.path("gamma")), number(g.path("rho")), number(g.path("theta")), number(g.path("vega"))));
        // Live samples satisfy size * contract_value == volume. The compact ticker omits both fields.
        var volume = new Volume(ts, number(row.path("size")), number(row.path("volume")), product.contractUnit());
        var funding = product.perpetual()
            ? new Funding(ts, number(row.path("funding_rate")), product.fundingIntervalSeconds()) : null;
        return new Quote(product.id(), product.symbol(), prices, volume, funding);
    }

    static Quote socketQuote(JsonNode row, JsonNode message, Product product) {
        var ts = positiveLong(message.path("ts"));
        if (ts == null) return null;
        var q = row.path("q");
        var g = row.path("g");
        var prices = new Prices(ts, number(row.path("ohlc").path(3)), number(row.path("m")), number(message.path("sp")),
            number(q.path(2)), number(q.path(0)), product.option() ? ivPercent(row.path("qiv").path(2)) : null,
            number(row.path("oi").path(0)), !product.option() || !g.isArray() ? null : new Greeks(number(g.path(0)),
                number(g.path(1)), number(g.path(2)), number(g.path(3)), number(g.path(4))));
        return new Quote(product.id(), product.symbol(), prices, null, null);
    }

    static Quote socketFunding(JsonNode message, Product product) {
        var ts = positiveLong(message.path("ts"));
        if (ts == null) return null;
        var interval = positiveInt(message.path("fi"));
        return new Quote(product.id(), product.symbol(), null, null, new Funding(ts, number(message.path("fr")),
            interval == null ? product.fundingIntervalSeconds() : interval));
    }

    List<Candle> history(Product product, String resolution, Instant now) {
        int seconds = SECONDS.get(resolution);
        long end = now.getEpochSecond();
        var uri = endpoint("/v2/history/candles").queryParam("symbol", "{symbol}").queryParam("resolution", resolution)
            .queryParam("start", end - 750L * seconds).queryParam("end", end).encode().buildAndExpand(product.symbol()).toUri();
        var candles = new ArrayList<Candle>();
        for (var row : read(uri).path("result")) {
            Long start = positiveLong(row.path("time"));
            if (start == null) continue;
            var candle = candle(start * 1000, null, row.path("open"), row.path("high"), row.path("low"),
                row.path("close"), row.path("volume"));
            if (candle != null) candles.add(candle);
        }
        candles.sort(Comparator.comparingLong(Candle::start));
        return candles;
    }

    static Candle socketCandle(JsonNode row) {
        Long start = positiveLong(row.path("cst"));
        Long ts = positiveLong(row.path("ts"));
        return start == null || ts == null ? null : candle(start / 1000, ts, row.path("o"), row.path("h"),
            row.path("l"), row.path("c"), row.path("v"));
    }

    private static Candle candle(long start, Long ts, JsonNode open, JsonNode high, JsonNode low, JsonNode close, JsonNode volume) {
        var o = number(open);
        var h = number(high);
        var l = number(low);
        var c = number(close);
        return o == null || h == null || l == null || c == null ? null : new Candle(start, o, h, l, c, number(volume), ts);
    }

    private static Double ivPercent(JsonNode... values) {
        for (var value : values) {
            var number = number(value);
            if (number != null) return number * 100;
        }
        return null;
    }

    private static UriComponentsBuilder endpoint(String path) {
        return UriComponentsBuilder.fromUriString(BASE).path(path);
    }

    private JsonNode read(URI uri) {
        var response = rest.get().uri(uri).header("Accept", "application/json").retrieve().body(JsonNode.class);
        if (response == null || !response.path("success").asBoolean() || !response.path("result").isArray()) {
            throw new IllegalStateException("Delta market data unavailable");
        }
        return response;
    }

    static String text(JsonNode value) {
        return value.isString() && !value.asString().isBlank() ? value.asString() : null;
    }

    private static Double number(JsonNode value) {
        try {
            if (!value.isNumber() && !value.isString()) return null;
            var result = new BigDecimal(value.asString()).doubleValue();
            return Double.isFinite(result) ? result : null;
        } catch (NumberFormatException invalid) {
            return null;
        }
    }

    private static Integer positiveInt(JsonNode value) {
        var result = positiveLong(value);
        return result == null || result > Integer.MAX_VALUE ? null : result.intValue();
    }

    private static Long positiveLong(JsonNode value) {
        long result = value.asLong(0);
        return result > 0 ? result : null;
    }
}
