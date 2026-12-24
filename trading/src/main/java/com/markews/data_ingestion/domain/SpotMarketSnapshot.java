package com.markews.data_ingestion.domain;

import io.swagger.v3.oas.annotations.media.Schema;
import java.math.BigDecimal;
import java.time.Instant;

public record SpotMarketSnapshot(String symbol, String pair, String quoteCurrency, Quote quote,
                                 boolean connected, long freshnessMs, long revision) {
    @Schema(name = "CoinDcxSpotQuote", description = "The latest known CoinDCX spot price and independently timed 24-hour ticker statistics.")
    public record Quote(BigDecimal lastPrice, Instant priceTimestamp, Instant receivedAt, String source,
                        BigDecimal change24h, Instant statisticsTimestamp, BigDecimal volume24h) {
    }
}
