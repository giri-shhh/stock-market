package com.markews.data_ingestion.marketevents;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
public class MarketEventExpiryIngestion {
    private static final Logger log = LoggerFactory.getLogger(MarketEventExpiryIngestion.class);
    private static final String SOURCE_URL = "https://upstox.com/developer/api-documentation/instruments/";
    private final MarketEventRepository repository;

    public MarketEventExpiryIngestion(MarketEventRepository repository) {
        this.repository = repository;
    }

    public void apply(Exchange exchange, List<Contract> contracts, Instant verifiedAt) {
        if (contracts.isEmpty()) {
            failed(exchange, verifiedAt);
            return;
        }
        try {
            repository.apply(contracts.stream().distinct().map(contract -> event(exchange, contract, verifiedAt)).toList(), verifiedAt);
        } catch (RuntimeException e) {
            log.warn("Could not store {} calendar expiries", exchange);
            failed(exchange, verifiedAt);
        }
    }

    public void failed(Exchange exchange, Instant attemptedAt) {
        try {
            repository.recordFailure(exchange.source, attemptedAt);
        } catch (RuntimeException e) {
            log.warn("Could not record {} calendar sync status", exchange);
        }
    }

    static MarketEvent event(Exchange exchange, Contract contract, Instant verifiedAt) {
        String date = contract.expiry().toString();
        return new MarketEvent(exchange.source + ":" + contract.instrumentKey(), exchange.source, contract.instrumentKey(),
            contract.symbol() + " expiry", MarketEvent.Country.IN, MarketEvent.Category.EXPIRY, null, date, null,
            MarketEvent.IST.getId(), MarketEvent.Status.SCHEDULED, SOURCE_URL, verifiedAt, date,
            MarketEvent.Timing.TIME_TBD, null, null, MarketEvent.Impact.UNKNOWN, exchange.name(), contract.ticker(),
            contract.underlyingKey() == null ? List.of(contract.instrumentKey()) : List.of(contract.instrumentKey(), contract.underlyingKey()), null);
    }

    public enum Exchange {
        NSE(MarketEvent.Source.UPSTOX_NSE), BSE(MarketEvent.Source.UPSTOX_BSE), MCX(MarketEvent.Source.UPSTOX_MCX);
        private final MarketEvent.Source source;
        Exchange(MarketEvent.Source source) { this.source = source; }
    }

    public record Contract(String instrumentKey, String symbol, String ticker, LocalDate expiry, String underlyingKey) {}
}
