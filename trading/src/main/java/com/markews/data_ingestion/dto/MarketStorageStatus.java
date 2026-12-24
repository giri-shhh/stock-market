package com.markews.data_ingestion.dto;

import java.time.Instant;
import java.util.Map;

public record MarketStorageStatus(boolean mongoAvailable, String exchange, String symbol, String pair,
                                  Map<String, IntervalStatus> intervals, Instant latestQuotePersistedAt,
                                  long tradeCount) {
    public record IntervalStatus(long totalCandles, Instant earliest, Instant latest, String syncStatus,
                                 Instant lastSuccessfulSyncAt, Instant lastPersistedCandleTime, String lastError) {
    }
}
