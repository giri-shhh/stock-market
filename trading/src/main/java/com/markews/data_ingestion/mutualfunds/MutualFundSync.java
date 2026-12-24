package com.markews.data_ingestion.mutualfunds;

import com.markews.data_ingestion.observability.TraceTasks;

import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
@ConditionalOnProperty(name = "mutual-funds.sync-enabled", havingValue = "true")
class MutualFundSync {
    static final int OVERLAP_DAYS = 7;
    private static final Logger log = LoggerFactory.getLogger(MutualFundSync.class);
    private final MfNavClient client;
    private final MutualFundStore store;
    private final Clock clock;
    private final Duration interval;
    private final AtomicBoolean running = new AtomicBoolean();
    private volatile Instant nextSync = Instant.EPOCH;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(Thread.ofVirtual().name("mutual-funds-sync").factory());

    @Autowired
    MutualFundSync(MfNavClient client, MutualFundStore store, @Value("${mutual-funds.sync-interval}") Duration interval) {
        this(client, store, Clock.system(ZoneId.of("Asia/Kolkata")), interval);
    }

    MutualFundSync(MfNavClient client, MutualFundStore store, Clock clock, Duration interval) {
        this.client = client;
        this.store = store;
        this.clock = clock;
        this.interval = interval;
    }

    @Scheduled(initialDelayString = "${mutual-funds.initial-delay}", fixedDelayString = "PT1M")
    void schedule() {
        if (clock.instant().isBefore(nextSync) || !running.compareAndSet(false, true)) return;
        TraceTasks.execute(worker, () -> {
            try {
                sync();
                nextSync = clock.instant().plus(interval);
            } catch (RuntimeException failure) {
                log.warn("Mutual fund sync will retry ({})",
                    failure instanceof MfNavClient.Failure ? failure.getMessage() : failure.getClass().getSimpleName());
            } finally {
                running.set(false);
            }
        });
    }

    void sync() {
        store.ensureIndexes();
        LocalDate latest = client.latestDate();
        LocalDate recent = latest.minusDays(OVERLAP_DAYS - 1);
        LocalDate checkpoint = store.checkpoint();
        if (checkpoint != null && checkpoint.isAfter(latest)) return;
        LocalDate next = checkpoint == null ? recent : checkpoint.plusDays(1);
        LocalDate from = next.isBefore(recent) ? next : recent;
        for (LocalDate date = from; !date.isAfter(latest); date = date.plusDays(1)) {
            var listings = client.snapshot(date);
            if (date.equals(latest) && listings.isEmpty()) throw new MfNavClient.Failure("latest snapshot is empty");
            store.saveSnapshot(listings, true);
            if (checkpoint == null || date.isAfter(checkpoint)) store.advanceCheckpoint(date);
        }
        var today = LocalDate.now(clock);
        if (!today.equals(store.catalogSyncedOn())) {
            var categories = client.categories();
            for (var category : categories) {
                if (category.schemeCount() > 0) store.saveCatalog(client.categoryFunds(category));
            }
            store.completeCatalog(categories, today);
        }
        var baselineStart = recent.minusYears(1).minusDays(MutualFundAnalytics.BASELINE_LOOKBACK_DAYS);
        var baselineEnd = latest.minusYears(1);
        for (LocalDate date = baselineStart; !date.isAfter(baselineEnd); date = date.plusDays(1)) {
            if (store.hasBaseline(date)) continue;
            store.saveSnapshot(client.snapshot(date), false);
            store.completeBaseline(date);
        }
        store.cacheScreenerReturns(recent, latest);
        log.info("Mutual funds synced through {}", latest);
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }
}
