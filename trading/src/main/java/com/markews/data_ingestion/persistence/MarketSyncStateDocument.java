package com.markews.data_ingestion.persistence;

import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("market_sync_state")
public record MarketSyncStateDocument(@Id String id,
                                      String exchange,
                                      String marketType,
                                      String symbol,
                                      String pair,
                                      String interval,
                                      Instant lastSuccessfulSyncAt,
                                      Instant lastPersistedCandleTime,
                                      Instant lastRequestedStartTime,
                                      Instant lastRequestedEndTime,
                                      String syncStatus,
                                      String lastError,
                                      Instant updatedAt) {
}
