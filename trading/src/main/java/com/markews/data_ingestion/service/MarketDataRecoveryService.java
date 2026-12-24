package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import jakarta.annotation.PreDestroy;

import java.util.concurrent.*;

import com.markews.data_ingestion.persistence.MarketPersistenceService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.markews.data_ingestion.config.CoinDcxProperties;

@Service
public class MarketDataRecoveryService {
    private static final Logger log = LoggerFactory.getLogger(MarketDataRecoveryService.class);
    private final CoinDcxHistoricalDataService historical;
    private final MarketPersistenceService persistence;
    private final CoinDcxProperties properties;
    private final ThreadPoolExecutor reconnectRecovery = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(1), r -> {
        Thread t = new Thread(r, "market-reconnect-recovery");
        t.setDaemon(true);
        return t;
    }, new ThreadPoolExecutor.DiscardPolicy());

    public MarketDataRecoveryService(CoinDcxHistoricalDataService historical, MarketPersistenceService persistence, CoinDcxProperties properties) {
        this.historical = historical;
        this.persistence = persistence;
        this.properties = properties;
    }

    public void recoverAll() {
        if (!properties.history().persistenceEnabled()) return;
        try {
            persistence.ensureIndexes();
            historical.syncAll();
        } catch (Exception e) {
            log.warn("Market recovery postponed because persistence is unavailable: {}", e.getMessage());
        }
    }

    public void triggerRecovery() {
        try {
            TraceTasks.execute(reconnectRecovery, this::recoverAll);
        } catch (RejectedExecutionException ignored) {
        }
    }

    @Scheduled(fixedDelayString = "${coindcx.history.reconcile-delay-ms:300000}", initialDelayString = "${coindcx.history.reconcile-delay-ms:300000}")
    public void reconcile() {
        triggerRecovery();
    }

    @PreDestroy
    public void shutdown() {
        reconnectRecovery.shutdownNow();
    }
}
