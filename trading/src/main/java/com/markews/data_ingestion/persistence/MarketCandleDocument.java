package com.markews.data_ingestion.persistence;

import java.math.BigDecimal;
import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("market_candles")
public record MarketCandleDocument(@Id String id,
                                   String exchange,
                                   String marketType,
                                   String symbol,
                                   String pair,
                                   String interval,
                                   Instant openTime,
                                   Instant closeTime,
                                   BigDecimal open,
                                   BigDecimal high,
                                   BigDecimal low,
                                   BigDecimal close,
                                   BigDecimal volume,
                                   BigDecimal quoteVolume,
                                   boolean completed,
                                   Instant createdAt,
                                   Instant updatedAt) {
}
