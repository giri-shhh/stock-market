package com.markews.data_ingestion.marketnews.model;

import java.time.Instant;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("newsdata_provider_state")
public record NewsDataProviderState(@Id String id, Instant lastSuccess, Instant lastFailure, String lastError,
        long fetched, long inserted, long duplicates, int queryCursor, boolean halted) {}
