package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.client.CoinDcxSocketClient;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

@Component
public class MarketDataInitializer {
    private static final Logger log = LoggerFactory.getLogger(MarketDataInitializer.class);
    private final BitcoinMarketService market;
    private final CoinDcxProperties properties;
    private final MarketPersistenceService persistence;
    private final CoinDcxMarketResolver resolver;
    private final BitcoinMarketCache cache;
    private final CoinDcxSocketClient socket;

    public MarketDataInitializer(BitcoinMarketService market, CoinDcxProperties properties, MarketPersistenceService persistence, CoinDcxMarketResolver resolver, BitcoinMarketCache cache, CoinDcxSocketClient socket) {
        this.market = market;
        this.properties = properties;
        this.persistence = persistence;
        this.resolver = resolver;
        this.cache = cache;
        this.socket = socket;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void loadHistory() {
        TraceTasks.startVirtual(socket::start);
        TraceTasks.startVirtual(this::warmCaches);
    }

    private void warmCaches() {
        boolean mongoReady = false;
        try {
            if (properties.history().persistenceEnabled()) {
                mongoReady = persistence.ping();
            }
        } catch (Exception e) {
            log.warn("MongoDB initialization failed; starting market feed in degraded mode: {}", e.getMessage());
        }
        try {
            var catalog = resolver.catalog();
            if (catalog.bitcoin() != null) try {
                market.refreshQuote();
            } catch (Exception e) {
                log.warn("Initial primary quote unavailable: {}", e.getMessage());
            }
            for (var pair : catalog.fullHistory()) {
                for (String interval : properties.history().intervals()) try {
                    if (mongoReady) {
                        persistence.candles(pair.pair(), interval, null, null, properties.cache().candles(), 0)
                                .forEach(cache::candle);
                    } else {
                        market.candles(pair, interval, properties.cache().candles());
                    }
                } catch (Exception e) {
                    log.warn("Could not warm {} {} candles: {}", pair.pair(), interval, e.getMessage());
                }
                if (!mongoReady) continue;
                try {
                    var trades = persistence.trades(pair.pair(), null, null, properties.cache().trades(), 0)
                            .stream().map(BitcoinMarketService::toTrade).toList();
                    cache.seedTrades(pair.pair(), trades);
                } catch (Exception e) {
                    log.warn("Could not restore recent {} trades: {}", pair.pair(), e.getMessage());
                }
            }
        } catch (Exception e) {
            log.warn("Market initialization is degraded; live socket will retry pair resolution: {}", e.getMessage());
        }
    }
}
