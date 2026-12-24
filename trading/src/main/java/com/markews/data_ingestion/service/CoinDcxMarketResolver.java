package com.markews.data_ingestion.service;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.exception.MarketDataException;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
public class CoinDcxMarketResolver {
    private static final Logger log = LoggerFactory.getLogger(CoinDcxMarketResolver.class);

    public record Catalog(List<CoinDcxMarket> markets, List<CoinDcxMarket> tracked,
                          List<CoinDcxMarket> fullHistory, CoinDcxMarket bitcoin, CoinDcxMarket ethereum) {
        public CoinDcxMarket findTracked(String identifier) {
            return find(tracked, identifier);
        }
    }

    private final CoinDcxRestClient rest;
    private final CoinDcxProperties properties;
    private volatile Catalog catalog = new Catalog(List.of(), List.of(), List.of(), null, null);
    private Instant refreshAfter = Instant.EPOCH;

    public CoinDcxMarketResolver(CoinDcxRestClient rest, CoinDcxProperties properties) {
        this.rest = rest;
        this.properties = properties;
    }

    public synchronized Catalog catalog() {
        if (Instant.now().isBefore(refreshAfter)) return catalog;
        try {
            var markets = rest.markets().stream().filter(CoinDcxMarket::active).toList();
            var bitcoin = find(markets, properties.symbol());
            String ethSymbol = properties.ethereum().symbol();
            if (ethSymbol == null || ethSymbol.isBlank()) {
                ethSymbol = bitcoin == null || bitcoin.quoteCurrency() == null
                        ? null : "ETH" + bitcoin.quoteCurrency();
            }
            var ethereum = find(markets, ethSymbol);
            if (ethereum != null && (!"ETH".equalsIgnoreCase(ethereum.asset()) || ethereum.quoteCurrency() == null)) {
                ethereum = null;
            }
            var tracked = new LinkedHashSet<CoinDcxMarket>();
            var fullHistory = new LinkedHashSet<CoinDcxMarket>();
            if (bitcoin != null) tracked.add(bitcoin);
            if (bitcoin != null) fullHistory.add(bitcoin);
            if (ethereum != null) tracked.add(ethereum);
            var spot = properties.spot();
            if (spot != null) {
                addConfigured(markets, spot.additionalMarkets(), tracked);
                addConfigured(markets, spot.fullHistoryMarkets(), fullHistory);
            }
            tracked.addAll(fullHistory);
            catalog = new Catalog(markets, List.copyOf(tracked), List.copyOf(fullHistory), bitcoin, ethereum);
            refreshAfter = Instant.now().plusSeconds(300);
        } catch (MarketDataException error) {
            if (catalog.markets().isEmpty()) throw error;
            log.warn("Could not refresh CoinDCX market catalog: {}", error.getMessage());
            refreshAfter = Instant.now().plusSeconds(30);
        }
        return catalog;
    }

    public Catalog knownCatalog() {
        return catalog;
    }

    public CoinDcxMarket resolve() {
        var market = catalog().bitcoin();
        if (market == null) throw new MarketDataException("Active " + properties.symbol() + " market was not found");
        return market;
    }

    private static void addConfigured(List<CoinDcxMarket> markets, List<String> configured,
                                      LinkedHashSet<CoinDcxMarket> destination) {
        if (configured == null) return;
        for (String identifier : configured) {
            if (identifier.isBlank()) continue;
            var market = find(markets, identifier);
            if (market == null || market.asset() == null || market.quoteCurrency() == null) {
                log.warn("Configured CoinDCX spot market {} is unavailable", identifier);
            } else {
                destination.add(market);
            }
        }
    }

    private static CoinDcxMarket find(List<CoinDcxMarket> markets, String identifier) {
        if (identifier == null) return null;
        String key = identifier.trim();
        return markets.stream()
                .filter(market -> key.equalsIgnoreCase(market.symbol()) || key.equalsIgnoreCase(market.pair()))
                .findFirst().orElse(null);
    }
}
