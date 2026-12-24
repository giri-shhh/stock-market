package com.markews.data_ingestion.domain;

import java.math.BigDecimal;
import java.time.Instant;

public record BitcoinCandle(String symbol, String pair, String interval, Instant openTime,
                            Instant closeTime, BigDecimal open, BigDecimal high, BigDecimal low, BigDecimal close,
                            BigDecimal volume, BigDecimal quoteVolume, boolean completed) {
}
