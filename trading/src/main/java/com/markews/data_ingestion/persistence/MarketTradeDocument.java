package com.markews.data_ingestion.persistence;

import java.math.BigDecimal;
import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("market_trades")
public record MarketTradeDocument(@Id String id,
                                  String exchange,
                                  String marketType,
                                  String symbol,
                                  String pair,
                                  String tradeId,
                                  BigDecimal tradePrice,
                                  BigDecimal quantity,
                                  Instant tradeTimestamp,
                                  Boolean maker,
                                  Instant receivedAt,
                                  Instant createdAt) {
}
