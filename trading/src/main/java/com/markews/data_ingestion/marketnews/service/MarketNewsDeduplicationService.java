package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.marketnews.model.MarketNews;
import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;
import org.springframework.stereotype.Service;

@Service
public class MarketNewsDeduplicationService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private final MarketNewsRepository repository;

    public MarketNewsDeduplicationService(MarketNewsRepository repository) {
        this.repository = repository;
    }

    public boolean persist(MarketNews news) {
        long started = System.nanoTime();
        telemetry.newsReceived.increment();
        try {
            boolean inserted = telemetry.flow("market.news.ingest").observe(() -> store(news));
            if (!inserted) telemetry.newsDuplicates.increment();
            return inserted;
        } finally {
            telemetry.newsIngestion.record(System.nanoTime() - started, java.util.concurrent.TimeUnit.NANOSECONDS);
        }
    }

    private boolean store(MarketNews news) {
        var crossProvider = repository.findCrossProviderDuplicate(news);
        if (crossProvider.isPresent()) {
            repository.attachProviderReference(crossProvider.get().id(), news);
            return false;
        }
        return repository.upsert(news);
    }
}
