package com.markews.data_ingestion.domain;

import java.time.Instant;

public record MarketConnectionStatus(String exchange, String symbol, String pair,
                                     String connectionStatus, Instant connectedAt, Instant lastMessageAt,
                                     Instant lastPriceUpdateAt, String lastError) {
}
