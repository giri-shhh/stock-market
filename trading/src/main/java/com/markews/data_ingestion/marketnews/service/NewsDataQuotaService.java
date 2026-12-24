package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.config.NewsDataProperties;
import com.markews.data_ingestion.marketnews.model.NewsDataQuotaRecord;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;

import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.stereotype.Service;

@Service
public class NewsDataQuotaService {
    private final MongoTemplate mongo;
    private final NewsDataProperties properties;

    public NewsDataQuotaService(MongoTemplate mongo, NewsDataProperties properties) {
        this.mongo = mongo;
        this.properties = properties;
    }

    public synchronized boolean canCall() {
        NewsDataQuotaRecord r = current();
        return r.estimatedCredits() < properties.quota().dailyCreditBudget() && (r.remainingCredits() == null || r.remainingCredits() > 0);
    }

    public synchronized void record(boolean success, int results) {
        NewsDataQuotaRecord r = current();
        long calls = r.calls() + 1, successes = r.successfulCalls() + (success ? 1 : 0), fails = r.failedCalls() + (success ? 0 : 1);
        long estimated = r.estimatedCredits() + (success && results > 0 ? 1 : 0);
        mongo.save(new NewsDataQuotaRecord("daily", r.day(), calls, successes, fails, estimated, r.remainingCredits(),
                LocalDate.parse(r.day()).plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant(), Instant.now()));
    }

    public NewsDataQuotaRecord current() {
        String today = LocalDate.now(ZoneOffset.UTC).toString();
        NewsDataQuotaRecord r = mongo.findById("daily", NewsDataQuotaRecord.class);
        return r != null && today.equals(r.day()) ? r : new NewsDataQuotaRecord("daily", today, 0, 0, 0, 0, null,
                LocalDate.now(ZoneOffset.UTC).plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant(), Instant.now());
    }

    public long budget() {
        return properties.quota().dailyCreditBudget();
    }
}
