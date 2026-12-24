package com.markews.data_ingestion.upstox;

import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@ConfigurationProperties("device.market")
record DeviceMarketProperties(@DefaultValue("64") int maxConnections,
                              @DefaultValue("90s") Duration staleAfter,
                              Map<Symbol, Definition> instruments) {
    DeviceMarketProperties {
        instruments = instruments == null ? Map.of() : Map.copyOf(instruments);
        if (maxConnections < 1 || maxConnections > 1024 || !validThreshold(staleAfter)) {
            throw new IllegalArgumentException("Invalid device market settings");
        }
    }

    private static boolean validThreshold(Duration duration) {
        return duration.compareTo(Duration.ofSeconds(1)) >= 0 && duration.compareTo(Duration.ofDays(1)) <= 0;
    }

    enum Symbol {
        NIFTY50("nifty-50", "NIFTY 50", "NSE", null),
        SENSEX("sensex", "SENSEX", "BSE", null),
        GOLD("gold", "GOLD", "MCX", "10 g"),
        SILVER("silver", "SILVER", "MCX", "1 kg");

        final String id, label, exchange, unit;

        Symbol(String id, String label, String exchange, String unit) {
            this.id = id;
            this.label = label;
            this.exchange = exchange;
            this.unit = unit;
        }

        String segment() { return unit == null ? exchange + "_INDEX" : UpstoxMcxContracts.SEGMENT; }

        static List<Symbol> select(String symbols) {
            if (symbols == null) return List.of(values());
            if (symbols.length() <= 40) {
                var requested = Arrays.asList(symbols.split(",", -1));
                var ordered = Arrays.stream(values()).filter(s -> requested.contains(s.name())).toList();
                if (ordered.size() == requested.size()) return ordered;
            }
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid or duplicate device symbol");
        }
    }

    record Definition(String displayName, Integer decimalPlaces, Duration staleAfter, boolean delayed) {
        Definition {
            if (displayName != null && (displayName.isBlank() || displayName.length() > 10)
                    || decimalPlaces != null && (decimalPlaces < 0 || decimalPlaces > 2)
                    || staleAfter != null && !validThreshold(staleAfter)) {
                throw new IllegalArgumentException("Invalid device instrument");
            }
        }
    }

    Definition definition(Symbol symbol) {
        var d = instruments.getOrDefault(symbol, new Definition(null, null, null, false));
        return new Definition(d.displayName == null ? symbol.label : d.displayName,
                symbol.unit == null ? 2 : d.decimalPlaces == null ? 0 : d.decimalPlaces,
                d.staleAfter == null ? staleAfter : d.staleAfter, d.delayed);
    }
}
