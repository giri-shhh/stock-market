package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.SpotMarketSnapshot;
import com.markews.data_ingestion.domain.SpotMarketSnapshot.Quote;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
public class SpotMarketService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(SpotMarketService.class);
    private final CoinDcxMarketResolver resolver;
    private final CoinDcxRestClient rest;
    private final BitcoinMarketStreamService stream;
    private final AtomicBoolean refreshing = new AtomicBoolean();
    private final Map<String, SpotMarketSnapshot> snapshots = new HashMap<>();
    private final long freshnessMs;
    private boolean connected;
    private long revision;

    public SpotMarketService(CoinDcxMarketResolver resolver, CoinDcxRestClient rest,
                                 BitcoinMarketStreamService stream, CoinDcxProperties properties) {
        this.resolver = resolver;
        this.rest = rest;
        this.stream = stream;
        long configured = properties.spot().freshnessMs();
        freshnessMs = configured > 0 ? configured : 90_000;
    }

    public synchronized SpotMarketSnapshot snapshot(CoinDcxMarket market) {
        if (market == null) return new SpotMarketSnapshot(null, null, null, null, false, freshnessMs, revision);
        var current = snapshots.get(market.pair());
        return current != null ? current : new SpotMarketSnapshot(
                market.symbol(), market.pair(), market.quoteCurrency(), null, connected, freshnessMs, revision);
    }

    public SpotMarketSnapshot ethereumSnapshot() {
        return snapshot(resolver.knownCatalog().ethereum());
    }

    public SseEmitter subscribe(CoinDcxMarket market) {
        return stream.subscribeSpotMarket(market.pair(), () -> List.of(snapshot(market)));
    }

    public SseEmitter subscribeTracked() {
        return stream.subscribeSpotMarket(null, () -> resolver.knownCatalog().tracked().stream()
                .map(this::snapshot).toList());
    }

    @EventListener(ApplicationReadyEvent.class)
    public void refreshAsync() {
        TraceTasks.startVirtual(this::refresh);
    }

    public synchronized void connection(boolean next) {
        if (connected == next) return;
        connected = next;
        for (var market : resolver.knownCatalog().tracked()) update(market, snapshot(market).quote());
    }

    public synchronized void socketPrice(CoinDcxMarket market, BigDecimal value, Instant timestamp, Instant received) {
        var feed = telemetry.coin;
        long started = feed.begin(timestamp);
        boolean accepted = false;
        try {
            if (!connected || value.signum() <= 0 || timestamp == null) return;
            Quote old = snapshot(market).quote();
            if (old != null && timestamp.isBefore(old.priceTimestamp())) {
                feed.outOfOrder();
                return;
            }
            if (old != null && timestamp.equals(old.priceTimestamp()) && "SOCKET".equals(old.source())) {
                feed.duplicate();
                return;
            }
            Quote next = new Quote(value, timestamp, received, "SOCKET",
                    old == null ? null : old.change24h(), old == null ? null : old.statisticsTimestamp(),
                    old == null ? null : old.volume24h());
            update(market, next);
            accepted = true;
        } finally {
            feed.finish(started, accepted);
        }
    }

    @Scheduled(fixedDelayString = "${coindcx.spot.refresh-ms:30000}", initialDelayString = "${coindcx.spot.refresh-ms:30000}")
    public void refresh() {
        if (!refreshing.compareAndSet(false, true)) return;
        try {
            var tracked = resolver.catalog().tracked();
            if (tracked.isEmpty()) return;
            Instant started = Instant.now();
            var tickers = rest.spotTickers();
            for (var market : tracked) {
                var ticker = CoinDcxRestClient.findTicker(tickers, market.symbol(), market.pair());
                if (ticker != null) acceptTicker(market, ticker, started);
            }
        } catch (RuntimeException error) {
            log.debug("CoinDCX spot ticker refresh unavailable", error);
        } finally {
            refreshing.set(false);
        }
    }

    private synchronized void acceptTicker(CoinDcxMarket market, CoinDcxRestClient.SpotTicker ticker, Instant started) {
        Quote old = snapshot(market).quote();
        Instant timestamp = ticker.timestamp();
        if (timestamp == null) return;
        boolean keepSocket = old != null && "SOCKET".equals(old.source())
                && (old.receivedAt().isAfter(started)
                    || (connected && old.priceTimestamp().plusMillis(freshnessMs).isAfter(started)));
        boolean takePrice = old == null || (!keepSocket && timestamp.isAfter(old.priceTimestamp()));
        BigDecimal change = old == null ? null : old.change24h();
        BigDecimal volume = old == null ? null : old.volume24h();
        Instant statisticsTime = old == null ? null : old.statisticsTimestamp();
        if ((ticker.change24h() != null || ticker.volume24h() != null)
                && (statisticsTime == null || timestamp.isAfter(statisticsTime))) {
            change = ticker.change24h();
            volume = ticker.volume24h();
            statisticsTime = timestamp;
        }
        Quote next = takePrice ? new Quote(ticker.lastPrice(), timestamp, ticker.receivedAt(), "REST", change, statisticsTime, volume)
                : new Quote(old.lastPrice(), old.priceTimestamp(), old.receivedAt(), old.source(), change, statisticsTime, volume);
        if (!Objects.equals(old, next)) update(market, next);
    }

    private void update(CoinDcxMarket market, Quote quote) {
        var snapshot = new SpotMarketSnapshot(market.symbol(), market.pair(), market.quoteCurrency(), quote,
                connected, freshnessMs, ++revision);
        snapshots.put(market.pair(), snapshot);
        stream.publishSpotMarket(snapshot);
        if (market.equals(resolver.knownCatalog().ethereum())) stream.publishEthereum(snapshot);
    }
}
