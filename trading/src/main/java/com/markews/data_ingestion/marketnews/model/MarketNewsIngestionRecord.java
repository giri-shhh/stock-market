package com.markews.data_ingestion.marketnews.model;

import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("market_news_ingestion_stats")
public record MarketNewsIngestionRecord(@Id String id,
                                        long fetched,
                                        long inserted,
                                        long updated,
                                        long skipped,
                                        long failed,
                                        Instant startedAt,
                                        Instant completedAt,
                                        String status) {
}
