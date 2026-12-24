package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;
import static com.markews.data_ingestion.portfolio.PortfolioData.IST;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@Component
class OrderMarket {
    private final UpstoxPortfolioFeed feed;
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();
    private record Cached(Instant until, Instrument instrument) {}

    OrderMarket(UpstoxPortfolioFeed feed) { this.feed = feed; }

    Instrument instrument(String key) {
        check(key.matches("(NSE|BSE|MCX)_(EQ|FO)\\|[A-Z0-9]{1,24}"), "Unsupported instrument.");
        var now = Instant.now();
        var item = cache.get(key);
        if (item != null && now.isBefore(item.until())) return item.instrument();
        var row = feed.instrument(key);
        check(key.equals(row.path("instrument_key").asString("")), "Instrument master unavailable.");
        var asset = parse(key, row);
        if (cache.size() >= 4096) cache.clear();
        cache.put(key, new Cached(now.plusSeconds(900), asset));
        return asset;
    }

    static Instrument parse(String key, JsonNode row) {
        long expiry = row.path("expiry").asLong(0);
        var type = row.path("instrument_type").asString("");
        var tick = number(row, "tick_size");
        var lot = number(row, "lot_size");
        return new Instrument(key, row.path("trading_symbol").asString(""), key.split("_")[0],
                expiry > 0 ? Instant.ofEpochMilli(expiry).atZone(IST).toLocalDate() : null,
                number(row, "strike_price"), type.equals("CE") || type.equals("PE") ? type : null,
                row.path("underlying_symbol").asString(null), "INR", key.startsWith("MCX") ? null : BigDecimal.ONE,
                lot, tick == null ? null : tick.movePointLeft(2).stripTrailingZeros(), "UNITS", number(row, "freeze_quantity"));
    }

    static BigDecimal number(JsonNode row, String field) {
        return row.path(field).isNumber() ? row.path(field).decimalValue() : null;
    }

    Map<String, PortfolioData.Quote> quotes(Set<String> keys) {
        try {
            return feed.orderQuotes(keys);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Market prices unavailable.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Price request interrupted.");
        }
    }
}
