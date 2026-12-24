package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.dto.MarketauxArticleDto;
import com.markews.data_ingestion.marketnews.mapper.MarketauxNewsMapper;
import com.markews.data_ingestion.marketnews.model.MarketNews;
import com.markews.data_ingestion.marketnews.model.MarketNewsIngestionRecord;
import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
public class MarketNewsIngestionService {
    private static final Logger log = LoggerFactory.getLogger(MarketNewsIngestionService.class);

    public record IngestionStats(long fetched, long inserted, long updated, long skipped, long failed,
                                 Instant startedAt, Instant completedAt, String status) {
    }

    private final MarketauxNewsService provider;
    private final MarketauxNewsMapper mapper;
    private final MarketNewsDeduplicationService dedupe;
    private final MarketNewsRepository repository;
    private final AtomicBoolean running = new AtomicBoolean();
    private volatile IngestionStats latest = new IngestionStats(0, 0, 0, 0, 0, null, null, "NEVER_RUN");

    public MarketNewsIngestionService(MarketauxNewsService provider, MarketauxNewsMapper mapper, MarketNewsDeduplicationService dedupe, MarketNewsRepository repository) {
        this.provider = provider;
        this.mapper = mapper;
        this.dedupe = dedupe;
        this.repository = repository;
        repository.latestIngestion().ifPresent(r -> latest = new IngestionStats(r.fetched(), r.inserted(), r.updated(), r.skipped(), r.failed(), r.startedAt(), r.completedAt(), r.status()));
    }

    public IngestionStats ingestNews() {
        return execute(provider::fetchLatestNews);
    }

    public IngestionStats ingestNews(List<MarketauxArticleDto> articles) {
        return execute(() -> articles);
    }

    public IngestionStats ingestNewsBySymbols(List<String> symbols) {
        return execute(() -> provider.fetchNewsBySymbols(symbols));
    }

    public IngestionStats ingestNewsByDateRange(Instant from, Instant to) {
        return execute(() -> provider.fetchNewsByDateRange(from, to));
    }

    private IngestionStats execute(java.util.function.Supplier<List<MarketauxArticleDto>> fetch) {
        if (!running.compareAndSet(false, true)) return latest;
        Instant started = Instant.now();
        long inserted = 0, updated = 0, skipped = 0, failed = 0;
        List<MarketauxArticleDto> articles = List.of();
        log.info("Market news ingestion started");
        try {
            articles = fetch.get();
            for (MarketauxArticleDto a : articles) {
                try {
                    MarketNews news = mapper.map(a);
                    if (news == null) {
                        skipped++;
                        continue;
                    }
                    if (dedupe.persist(news)) inserted++;
                    else updated++;
                } catch (Exception e) {
                    failed++;
                    log.warn("Market news persistence failed uuid={}", a == null ? null : a.uuid(), e);
                }
            }
            latest = new IngestionStats(articles.size(), inserted, updated, skipped, failed, started, Instant.now(), failed == 0 ? "SUCCESS" : "PARTIAL_FAILURE");
            saveStats(latest);
            return latest;
        } catch (Exception e) {
            latest = new IngestionStats(articles.size(), inserted, updated, skipped, failed + 1, started, Instant.now(), "FAILED");
            saveStats(latest);
            throw e;
        } finally {
            if (latest.startedAt() == started) {
            } else if (latest.startedAt() == null || !latest.startedAt().equals(started))
                latest = new IngestionStats(0, 0, 0, 0, 1, started, Instant.now(), "FAILED");
            running.set(false);
            log.info("Market news ingestion completed fetched={} inserted={} updated={} skipped={} failed={} durationMs={}", articles.size(), inserted, updated, skipped, failed, Instant.now().toEpochMilli() - started.toEpochMilli());
        }
    }

    public IngestionStats latestStats() {
        return latest;
    }

    private void saveStats(IngestionStats s) {
        try {
            repository.saveIngestion(new MarketNewsIngestionRecord("latest", s.fetched(), s.inserted(), s.updated(), s.skipped(), s.failed(), s.startedAt(), s.completedAt(), s.status()));
        } catch (Exception e) {
            log.error("Could not persist Marketaux ingestion statistics");
        }
    }
}
