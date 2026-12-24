package com.markews.data_ingestion.eia;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientResponseException;

@Service
@ConditionalOnProperty(name = "eia.brent.sync-enabled", havingValue = "true")
class EiaBrentSync {
    private static final Logger log = LoggerFactory.getLogger(EiaBrentSync.class);
    static final int HISTORY_YEARS = 5;
    private static final int CORRECTION_DAYS = 30;
    private final EiaBrentClient client;
    private final EiaBrentStore store;

    EiaBrentSync(EiaBrentClient client, EiaBrentStore store) {
        this.client = client;
        this.store = store;
    }

    @Scheduled(fixedDelayString = "${eia.brent.refresh-ms}")
    void sync() {
        if (!client.enabled()) return;

        var startedAt = Instant.now();
        try {
            var today = LocalDate.ofInstant(startedAt, ZoneOffset.UTC);
            var lastSuccess = store.read().lastSuccessfulSyncAt();
            var prices = client.fetch(syncStart(today, lastSuccess), today);
            store.save(prices, startedAt, Instant.now());
            log.info("EIA Brent sync applied {} observations", prices.size());
        } catch (RuntimeException failure) {
            // The EIA request URL and the response's request echo can contain the key.
            if (failure instanceof RestClientResponseException response) {
                log.warn("EIA Brent sync failed with HTTP {}", response.getStatusCode().value());
            } else {
                log.warn("EIA Brent sync failed ({})", failure.getClass().getSimpleName());
            }
            try {
                store.markFailed(startedAt);
            } catch (RuntimeException storageFailure) {
                log.warn("EIA Brent sync status could not be saved ({})", storageFailure.getClass().getSimpleName());
            }
        }
    }

    static LocalDate syncStart(LocalDate today, Instant lastSuccess) {
        var earliest = today.minusYears(HISTORY_YEARS);
        if (lastSuccess == null) return earliest;
        var overlap = LocalDate.ofInstant(lastSuccess, ZoneOffset.UTC).minusDays(CORRECTION_DAYS);
        return overlap.isBefore(earliest) ? earliest : overlap;
    }
}
