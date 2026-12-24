package com.markews.data_ingestion.domain;

import java.math.BigDecimal;
import java.time.Instant;

public record BitcoinQuote(String symbol, String pair, BigDecimal lastPrice, BigDecimal bidPrice,
                           BigDecimal askPrice, BigDecimal high24h, BigDecimal low24h, BigDecimal volume24h,
                           BigDecimal change24h, Instant exchangeTimestamp, Instant receivedAt, String source) {
}
