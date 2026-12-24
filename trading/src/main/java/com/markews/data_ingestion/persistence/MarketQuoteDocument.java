package com.markews.data_ingestion.persistence;

import java.math.BigDecimal;
import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("market_quotes")
public record MarketQuoteDocument(@Id String id,
                                  String exchange,
                                  String marketType,
                                  String symbol,
                                  String pair,
                                  BigDecimal lastPrice,
                                  BigDecimal bidPrice,
                                  BigDecimal askPrice,
                                  BigDecimal high24h,
                                  BigDecimal low24h,
                                  BigDecimal volume24h,
                                  BigDecimal change24h,
                                  Instant exchangeTimestamp,
                                  Instant receivedAt,
                                  Instant updatedAt) {
}
