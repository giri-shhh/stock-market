package com.markews.data_ingestion.fred;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Clock;
import java.time.LocalDate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
@ConditionalOnProperty(name = "fred.enabled", havingValue = "true")
class FredSync {
    private static final Logger log = LoggerFactory.getLogger(FredSync.class);
    private final FredClient client;
    private final FredStore store;
    private final FredProperties properties;
    private final MeterRegistry metrics;
    private final Clock clock;

    @Autowired
    FredSync(FredClient client, FredStore store, FredProperties properties, MeterRegistry metrics) {
        this(client, store, properties, metrics, Clock.systemUTC());
    }

    FredSync(FredClient client, FredStore store, FredProperties properties, MeterRegistry metrics, Clock clock) {
        this.client = client;
        this.store = store;
        this.properties = properties;
        this.metrics = metrics;
        this.clock = clock;
    }

    @Scheduled(initialDelay = 0)
    void syncOnStartup() {
        if (!Scheduled.CRON_DISABLED.equals(properties.cron())) sync();
    }

    @Scheduled(cron = "${fred.cron}", zone = FredProperties.ZONE)
    void sync() {
        for (var series : FredSeries.values()) sync(series);
    }

    private void sync(FredSeries series) {
        var started = clock.instant();
        var sample = Timer.start(metrics);
        var outcome = "failure";
        try {
            var saved = store.read(series).observations();
            var from = saved.isEmpty()
                ? LocalDate.ofInstant(started, FredProperties.NEW_YORK).minusMonths(properties.backfillMonths())
                : saved.getLast().date().minusDays(properties.overlapDays());
            var observations = client.fetch(series, from);
            store.save(series, observations, started, clock.instant());
            outcome = "success";
            log.info("FRED {} sync applied {} observations", series, observations.size());
        } catch (RuntimeException failure) {
            var reason = failure instanceof FredClient.RequestFailure ? failure.getMessage() : failure.getClass().getSimpleName();
            log.warn("FRED {} sync failed ({})", series, reason);
            try {
                store.markFailed(series, started);
            } catch (RuntimeException storageFailure) {
                log.warn("FRED {} sync status could not be saved ({})", series, storageFailure.getClass().getSimpleName());
            }
        } finally {
            sample.stop(metrics.timer("fred.treasury.sync", "series", series.name(), "outcome", outcome));
        }
    }
}
