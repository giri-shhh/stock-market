package com.markews.data_ingestion.domain;

import java.math.BigDecimal;
import java.time.Instant;

public record BitcoinTrade(BigDecimal tradePrice, BigDecimal quantity, Instant tradeTimestamp,
                           Boolean maker, String symbol, Instant receivedAt, String tradeId) {
    public BitcoinTrade(BigDecimal tradePrice, BigDecimal quantity, Instant tradeTimestamp,
                        Boolean maker, String symbol, Instant receivedAt) {
        this(tradePrice, quantity, tradeTimestamp, maker, symbol, receivedAt, null);
    }
}
