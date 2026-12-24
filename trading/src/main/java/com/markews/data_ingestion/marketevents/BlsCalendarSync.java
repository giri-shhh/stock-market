package com.markews.data_ingestion.marketevents;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

@Service
class BlsCalendarSync {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        client = metrics.observe(client, metrics.bls);
    }

    private static final Logger log = LoggerFactory.getLogger(BlsCalendarSync.class);
    static final String FEED_URL = "https://www.bls.gov/schedule/news_release/bls.ics";
    private RestClient client;
    private final MarketEventRepository repository;
    private final String cron;

    BlsCalendarSync(@Qualifier("blsRestClient") RestClient client, MarketEventRepository repository,
                    @Value("${market-events.bls.cron}") String cron) {
        this.client = client;
        this.repository = repository;
        this.cron = cron;
    }

    @Scheduled(initialDelay = 0)
    void syncOnStartup() {
        if (!Scheduled.CRON_DISABLED.equals(cron.trim())) sync();
    }

    @Scheduled(cron = "${market-events.bls.cron}", zone = "${market-events.bls.zone}")
    void sync() {
        Instant verifiedAt = Instant.now();
        try {
            String feed = client.get().uri(FEED_URL).header("Accept", "text/calendar").retrieve().body(String.class);
            var events = BlsCalendarParser.parse(feed, verifiedAt);
            repository.apply(events, verifiedAt);
            log.info("BLS calendar sync applied {} events", events.size());
        } catch (RestClientResponseException e) {
            log.warn("BLS calendar request failed with HTTP {}", e.getStatusCode().value());
            recordFailure(verifiedAt);
        } catch (RuntimeException e) {
            log.warn("BLS calendar sync failed: {}", e.getMessage());
            recordFailure(verifiedAt);
        }
    }

    private void recordFailure(Instant attemptedAt) {
        try {
            repository.recordFailure(MarketEvent.Source.BLS, attemptedAt);
        } catch (RuntimeException e) {
            log.warn("Could not record BLS calendar sync status");
        }
    }
}
