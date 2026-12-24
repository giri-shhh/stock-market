package com.markews.data_ingestion.delta;

import java.time.Instant;
import java.util.List;

final class DeltaMarketData {
    static final String VENUE = "delta-india";
    static final String CALL = "call_options";
    static final String PUT = "put_options";
    static final String PERPETUAL = "perpetual_futures";
    static final String FUTURE = "futures";
    static final String OPTIONS = CALL + "," + PUT;
    static final String FUTURES = PERPETUAL + "," + FUTURE;

    record Product(long id, String symbol, String underlying, String type, Instant expiry, Double strike,
                   String quoteCurrency, Double tickSize, Double contractSize, String contractUnit, Integer fundingIntervalSeconds,
                   String referenceIndex) {
        boolean option() { return CALL.equals(type) || PUT.equals(type); }
        boolean perpetual() { return PERPETUAL.equals(type); }
        boolean active(Instant now) { return perpetual() || expiry != null && expiry.isAfter(now); }
    }

    record Greeks(Double delta, Double gamma, Double rho, Double theta, Double vega) {}
    record Prices(Long timestampMicros, Double last, Double mark, Double index, Double bid, Double ask,
                  Double ivPercent, Double oiContracts, Greeks greeks) {}
    record Volume(Long timestampMicros, Double contracts, Double underlyingUnits, String unit) {}
    record Funding(Long timestampMicros, Double percent, Integer intervalSeconds) {}
    record Quote(long productId, String symbol, Prices prices, Volume volume, Funding funding) {
        Quote merge(Quote next) {
            return new Quote(productId, symbol,
                newer(prices, prices == null ? null : prices.timestampMicros(), next.prices,
                    next.prices == null ? null : next.prices.timestampMicros()),
                newer(volume, volume == null ? null : volume.timestampMicros(), next.volume,
                    next.volume == null ? null : next.volume.timestampMicros()),
                newer(funding, funding == null ? null : funding.timestampMicros(), next.funding,
                    next.funding == null ? null : next.funding.timestampMicros()));
        }

        private static <T> T newer(T prior, Long priorTime, T next, Long nextTime) {
            if (next == null || priorTime != null && (nextTime == null || nextTime <= priorTime)) return prior;
            return next;
        }
    }

    record Candle(long start, double open, double high, double low, double close, Double volume,
                  Long timestampMicros) {}
    record Catalog(String venue, String underlying, List<Instant> expiries, boolean futures, Instant updatedAt,
                   boolean stale) {}
    record Selection(String venue, String underlying, String kind, Instant expiry, Long productId, String resolution) {
        boolean options() { return "options".equals(kind); }
        boolean chart() { return "chart".equals(kind); }
    }
    record Snapshot(Selection selection, String status, Instant updatedAt, List<Product> products,
                    List<Quote> quotes, List<Candle> candles) {}
    record CandleUpdate(Selection selection, Candle candle, Instant updatedAt) {}
}
