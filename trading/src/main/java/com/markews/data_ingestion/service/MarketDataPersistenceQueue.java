package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.*;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;

import java.util.List;
import java.util.concurrent.*;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

@Component
public class MarketDataPersistenceQueue {
    private static final Logger log = LoggerFactory.getLogger(MarketDataPersistenceQueue.class);
    private final ThreadPoolExecutor executor;
    private final MarketPersistenceService persistence;
    private final MeterRegistry metrics;
    private final BitcoinMarketCache cache;
    private final CoinDcxProperties properties;

    public MarketDataPersistenceQueue(CoinDcxProperties p, MarketPersistenceService persistence, MeterRegistry metrics, BitcoinMarketCache cache) {
        this.properties = p;
        this.persistence = persistence;
        this.metrics = metrics;
        this.cache = cache;
        executor = new ThreadPoolExecutor(2, 2, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(p.history().asyncQueueCapacity()), r -> {
            Thread t = new Thread(r, "market-persistence");
            t.setDaemon(true);
            return t;
        }, new ThreadPoolExecutor.AbortPolicy());
        metrics.gauge("market_data_persistence_queue_size", executor, e -> e.getQueue().size());
    }

    public void candle(BitcoinCandle candle) {
        if (candle.completed()) submit("candle", () -> persistence.persistCandles(List.of(candle)));
    }

    public void quote(BitcoinQuote quote) {
        submit("quote", () -> persistence.persistQuote(quote));
    }

    public void trade(BitcoinTrade trade, String pair) {
        submit("trade", () -> persistence.persistTrade(trade, pair));
    }

    public void candles(List<BitcoinCandle> values) {
        if (!values.isEmpty()) submit("candle", () -> persistence.persistCandles(values));
    }

    private void submit(String kind, Runnable task) {
        if (!persistenceEnabled()) return;
        try {
            TraceTasks.execute(executor, () -> {
                int retries = 0;
                while (true) try {
                    persistence.ensureIndexes();
                    task.run();
                    return;
                } catch (Exception e) {
                    if (retries++ >= properties.history().maxRetries()) {
                        log.warn("MongoDB {} persistence failed after retries: {}", kind, e.getMessage());
                        return;
                    }
                    try {
                        Thread.sleep(properties.history().retryBaseDelayMs() * (1L << Math.min(retries - 1, 10)));
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            });
        } catch (RejectedExecutionException e) {
            metrics.counter("market_data_persistence_failure_total", "kind", kind, "reason", "queue_full").increment();
            log.warn("MongoDB {} persistence queue is full; update skipped", kind);
        }
    }

    private boolean persistenceEnabled() {
        return properties.history().persistenceEnabled();
    }

    @PreDestroy
    public void shutdown() {
        executor.shutdown();
        try {
            if (!executor.awaitTermination(5, TimeUnit.SECONDS)) executor.shutdownNow();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            executor.shutdownNow();
        }
    }
}
