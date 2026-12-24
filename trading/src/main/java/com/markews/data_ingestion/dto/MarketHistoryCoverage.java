package com.markews.data_ingestion.dto;

import java.time.Instant;
import java.util.Map;

public record MarketHistoryCoverage(String symbol, String exchange, Map<String, IntervalCoverage> intervals) {
    public record IntervalCoverage(Instant earliest, Instant latest, long totalCandles, String status) {
    }
}
