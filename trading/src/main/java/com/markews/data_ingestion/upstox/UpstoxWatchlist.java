package com.markews.data_ingestion.upstox;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.ConstructorBinding;
import org.springframework.boot.context.properties.bind.DefaultValue;

@ConfigurationProperties("upstox")
record UpstoxWatchlist(List<Instrument> watchlist, @DefaultValue("60s") Duration globalRefreshInterval,
                      Map<String, Commodity> commodities, Mcx mcx, @DefaultValue("500") int optionStreamKeys) {
    @ConstructorBinding
    UpstoxWatchlist {
        watchlist = List.copyOf(watchlist);
        commodities = commodities == null ? Map.of() : Map.copyOf(commodities);
        var all = new java.util.ArrayList<>(watchlist);
        commodities.forEach((id, commodity) -> {
            if (!id.matches("[a-z0-9-]+")) throw new IllegalArgumentException("Invalid Upstox commodity ID");
            all.add(commodity.instrument(id));
        });
        if (mcx != null && all.stream().anyMatch(instrument -> instrument.segment().equals(UpstoxMcxContracts.SEGMENT)
                || java.util.Arrays.stream(UpstoxMcxContracts.Product.values())
                .anyMatch(product -> product.overviewMetal() && product.id.equals(instrument.id())))
                || all.size() + (mcx == null ? 0 : java.util.Arrays.stream(UpstoxMcxContracts.Product.values())
                .filter(UpstoxMcxContracts.Product::overviewMetal).count()) > 500
                || all.stream().map(Instrument::id).distinct().count() != all.size()
                || all.stream().map(Instrument::instrumentKey).distinct().count() != all.size()) {
            throw new IllegalArgumentException("Invalid Upstox watchlist size or duplicate instrument");
        }
        if (globalRefreshInterval.compareTo(Duration.ofSeconds(20)) < 0
                || globalRefreshInterval.compareTo(Duration.ofMinutes(5)) > 0) {
            throw new IllegalArgumentException("Upstox global refresh interval must be between 20 seconds and 5 minutes");
        }
        if (optionStreamKeys < 0 || optionStreamKeys > 1000) {
            throw new IllegalArgumentException("Upstox option stream keys must be between 0 and 1000");
        }
    }

    UpstoxWatchlist(List<Instrument> watchlist, Duration globalRefreshInterval) {
        this(watchlist, globalRefreshInterval, Map.of());
    }

    UpstoxWatchlist(List<Instrument> watchlist, Duration globalRefreshInterval, Map<String, Commodity> commodities) {
        this(watchlist, globalRefreshInterval, commodities, null);
    }

    UpstoxWatchlist(List<Instrument> watchlist, Duration globalRefreshInterval, Map<String, Commodity> commodities, Mcx mcx) {
        this(watchlist, globalRefreshInterval, commodities, mcx, 500);
    }

    record Mcx(@DefaultValue("0") int rollTradingDays) {
        Mcx {
            if (rollTradingDays < 0 || rollTradingDays > 5) {
                throw new IllegalArgumentException("Upstox MCX roll trading days must be between 0 and 5");
            }
        }
    }

    record Commodity(@DefaultValue("true") boolean enabled, String instrumentKey, String symbol, String displayName,
                     String currency, String unit, @DefaultValue("20s") Duration providerRefreshInterval,
                     @DefaultValue("20s") Duration refreshInterval,
                     @DefaultValue("WEBSOCKET") UpstoxCommodityData.Transport preferredTransport,
                     @DefaultValue("true") boolean restFallbackEnabled,
                     @DefaultValue("90s") Duration staleThreshold,
                     @DefaultValue("90") int historicalBackfillDays,
                     @DefaultValue("400") int retentionDays) {
        Commodity {
            if (instrumentKey == null || !instrumentKey.matches("GLOBAL_INDICATOR\\|[^|,]+")
                    || symbol == null || symbol.isBlank() || displayName == null || displayName.isBlank()
                    || currency == null || !currency.matches("[A-Z]{3}") || unit == null || unit.isBlank()
                    || providerRefreshInterval.compareTo(Duration.ofSeconds(1)) < 0
                    || refreshInterval.compareTo(providerRefreshInterval) < 0
                    || refreshInterval.compareTo(Duration.ofSeconds(20)) < 0
                    || refreshInterval.compareTo(Duration.ofMinutes(5)) > 0
                    || staleThreshold.compareTo(providerRefreshInterval.multipliedBy(2)) < 0
                    || historicalBackfillDays < 1 || historicalBackfillDays > 366
                    || retentionDays < historicalBackfillDays || retentionDays > 3650) {
                throw new IllegalArgumentException("Invalid Upstox commodity configuration");
            }
        }

        Instrument instrument(String id) {
            return new Instrument(id, instrumentKey, currency + "/" + unit, false, true, staleThreshold);
        }
    }

    record Instrument(String id, String instrumentKey, String unit, boolean minuteCandles, boolean streamOnly,
                      @DefaultValue("90s") Duration quoteFreshness, boolean intradaySparkline,
                      UpstoxMcxContracts.Contract contract, String displayName) {
        @ConstructorBinding
        Instrument {}

        Instrument(String id, String instrumentKey, String unit, boolean minuteCandles, boolean streamOnly,
                   Duration quoteFreshness, boolean intradaySparkline, UpstoxMcxContracts.Contract contract) {
            this(id, instrumentKey, unit, minuteCandles, streamOnly, quoteFreshness, intradaySparkline, contract, null);
        }

        Instrument(String id, String instrumentKey, String unit, boolean minuteCandles, boolean streamOnly,
                   Duration quoteFreshness) {
            this(id, instrumentKey, unit, minuteCandles, streamOnly, quoteFreshness, false);
        }

        Instrument(String id, String instrumentKey, String unit, boolean minuteCandles, boolean streamOnly,
                   Duration quoteFreshness, boolean intradaySparkline) {
            this(id, instrumentKey, unit, minuteCandles, streamOnly, quoteFreshness, intradaySparkline, null);
        }

        String cacheKey() {
            return contract == null ? id : instrumentKey + "/" + contract.expiry();
        }

        String segment() {
            return instrumentKey.split("\\|", 2)[0];
        }

        boolean index() {
            return segment().endsWith("_INDEX");
        }

        boolean global() {
            return instrumentKey.startsWith("GLOBAL_");
        }
    }
}
