package com.markews.data_ingestion.marketnews.model;

import java.time.Instant;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("newsdata_quota")
public record NewsDataQuotaRecord(@Id String id, String day, long calls, long successfulCalls, long failedCalls,
        long estimatedCredits, Long remainingCredits, Instant resetAt, Instant updatedAt) {}
