package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import tools.jackson.databind.JsonNode;

final class UpstoxMcxContracts {
    static final String SEGMENT = "MCX_FO";
    static final Duration FRESHNESS = Duration.ofSeconds(90);

    enum Product {
        GOLD("gold", "INR/10 g", 1),
        SILVER("silver", "INR/kg", 30),
        COPPER("copper", "INR/kg", 2500),
        CRUDEOIL("crude-oil", "INR/bbl", 100),
        NATURALGAS("natural-gas", "INR/MMBtu", 1250),
        ZINC("zinc", "INR/kg", 5),
        ALUMINIUM("aluminium", "INR/kg", 5);

        final String id;
        final String quoteUnit;
        final int lotSize;

        Product(String id, String quoteUnit, int lotSize) {
            this.id = id;
            this.quoteUnit = quoteUnit;
            this.lotSize = lotSize;
        }

        boolean overviewMetal() {
            return this == GOLD || this == SILVER || this == COPPER;
        }
    }

    record Contract(String symbol, LocalDate expiry, int lotSize, BigDecimal tickSize) {}

    record SessionWindow(Instant start, Instant end) {
        boolean contains(Instant time) {
            return !time.isBefore(start) && time.isBefore(end);
        }
    }

    static List<Instrument> parse(JsonNode master) throws IOException {
        if (!master.isArray()) throw new IOException("Invalid Upstox MCX instrument master");
        var instruments = new ArrayList<Instrument>();
        for (var row : master) {
            if (!"MCX".equals(row.path("exchange").asText()) || !SEGMENT.equals(row.path("segment").asText())
                    || !"FUT".equals(row.path("instrument_type").asText())
                    || !"COM".equals(row.path("underlying_type").asText())) continue;
            var key = row.path("instrument_key").asText();
            var symbol = row.path("trading_symbol").asText();
            var expiry = row.path("expiry");
            if (!key.matches("MCX_FO\\|[0-9]+") || symbol.isBlank() || !expiry.isIntegralNumber()
                    || !expiry.canConvertToLong() || expiry.asLong() <= 0) continue;
            for (var product : Product.values()) {
                if (!product.name().equals(row.path("underlying_symbol").asText())
                        || !symbol.startsWith(product.name() + " FUT ")
                        || product.lotSize != row.path("lot_size").asInt(-1)) continue;
                var date = Instant.ofEpochMilli(expiry.asLong()).atZone(IST).toLocalDate();
                var rawTick = row.path("tick_size");
                // The MCX BOD master publishes tick increments in paise.
                var tick = rawTick.isNumber() && rawTick.decimalValue().signum() > 0
                        ? rawTick.decimalValue().movePointLeft(2).stripTrailingZeros() : null;
                var rawUnit = row.path("price_quote_unit").asText("").strip();
                var unit = switch (rawUnit.toUpperCase(Locale.ROOT)) {
                    case "GRMS" -> product == Product.GOLD ? "INR/10 g" : "INR/g";
                    case "KGS" -> "INR/kg";
                    case "BBL" -> "INR/bbl";
                    case "MMBTU" -> "INR/MMBtu";
                    case "" -> product.quoteUnit;
                    default -> "INR/" + rawUnit;
                };
                instruments.add(new Instrument(product.id, key, unit, false, false, FRESHNESS,
                        false, new Contract(symbol, date, product.lotSize, tick)));
            }
        }
        instruments.sort(Comparator.comparing((Instrument i) -> i.contract().expiry())
                .thenComparing(Instrument::instrumentKey));
        return List.copyOf(instruments);
    }

    // A missing calendar day is unknown. An empty entry is a confirmed exchange closure.
    static LocalDate rollThrough(LocalDate today, int tradingDays, Map<LocalDate, List<SessionWindow>> calendar) {
        var through = today;
        for (int days = 0; days < tradingDays;) {
            var date = through.plusDays(1);
            var sessions = calendar.get(date);
            if (sessions == null) return today;
            through = date;
            if (!sessions.isEmpty()) days++;
        }
        return through;
    }

    static Map<String, Instrument> select(List<Instrument> catalog, LocalDate today, LocalDate rollThrough,
                                          boolean expirySessionEnded) {
        var selected = new HashMap<String, Instrument>();
        for (var instrument : catalog) {
            var expiry = instrument.contract().expiry();
            if (expiry.isBefore(today) || expiry.equals(today) && expirySessionEnded
                    || rollThrough.isAfter(today) && !expiry.isAfter(rollThrough)) continue;
            selected.putIfAbsent(instrument.id(), instrument);
        }
        return Map.copyOf(selected);
    }

    static List<Instrument> eligible(List<Instrument> catalog, LocalDate today, boolean expirySessionEnded) {
        return catalog.stream().filter(instrument -> {
            var expiry = instrument.contract().expiry();
            return expiry.isAfter(today) || expiry.equals(today) && !expirySessionEnded;
        }).distinct().toList();
    }
}
