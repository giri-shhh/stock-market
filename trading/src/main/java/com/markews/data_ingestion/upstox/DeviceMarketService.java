package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol;
import com.markews.data_ingestion.upstox.UpstoxMarketState.DeviceInput;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMcxContracts.SessionWindow;
import io.micrometer.core.instrument.MeterRegistry;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Service;

@Service
@EnableConfigurationProperties(DeviceMarketProperties.class)
class DeviceMarketService {
    enum Status { PRE_OPEN, OPEN, CLOSED, HOLIDAY, HALTED, UNKNOWN }
    enum Freshness { FRESH, STALE, DELAYED, UNAVAILABLE, CACHED }
    @io.swagger.v3.oas.annotations.media.Schema(name = "DeviceContract")
    record Contract(String instrumentKey, String tradingSymbol, LocalDate expiry, int lotSize, String quoteUnit) {}
    @io.swagger.v3.oas.annotations.media.Schema(name = "DeviceQuote")
    record Quote(Symbol id, Symbol symbol, String displayName, String exchange, String instrumentType,
                 String currency, String unit, int decimalPlaces, BigDecimal currentPrice, BigDecimal previousClose,
                 BigDecimal change, BigDecimal changePercent, Status marketStatus, Freshness dataStatus,
                 OffsetDateTime lastUpdated, OffsetDateTime receivedAt, String source, LocalDate sessionDate,
                 Contract contract, long staleAfterMs) {}
    @io.swagger.v3.oas.annotations.media.Schema(name = "DeviceFrame")
    record Frame(String epoch, long sequence, OffsetDateTime serverTime, String timezone,
                 String providerStatus, List<Quote> instruments) {
        Frame only(List<Symbol> selected) {
            return new Frame(epoch, sequence, serverTime, timezone, providerStatus,
                    instruments.stream().filter(q -> selected.contains(q.symbol())).toList());
        }
    }

    private static final Logger LOG = LoggerFactory.getLogger(DeviceMarketService.class);
    private final String epoch = UUID.randomUUID().toString();
    private final UpstoxMarkets market;
    private final DeviceMarketProperties properties;
    private final Clock clock;
    private final MeterRegistry metrics;
    private final AtomicInteger stale;
    private Frame latest;

    @Autowired
    DeviceMarketService(UpstoxMarkets market, DeviceMarketProperties properties, MeterRegistry metrics) {
        this(market, properties, metrics, Clock.systemUTC());
    }

    DeviceMarketService(UpstoxMarkets market, DeviceMarketProperties properties, MeterRegistry metrics, Clock clock) {
        this.market = market;
        this.properties = properties;
        this.metrics = metrics;
        this.clock = clock;
        stale = metrics.gauge("device.market.data.stale", new AtomicInteger());
    }

    synchronized Frame snapshot() {
        var now = clock.instant();
        if (latest != null && latest.serverTime().toEpochSecond() == now.getEpochSecond()) return latest;
        var provider = market.authorizationRequired() ? "AUTH_REQUIRED" : market.providerConnection().name();
        var quotes = Arrays.stream(Symbol.values()).map(symbol -> {
            var input = market.deviceInput(symbol.id, symbol.segment(), now);
            var windows = market.deviceSessions(symbol.exchange, sessionDate(now));
            var status = status(now, input.market(), windows);
            if (market.halted(symbol.exchange, sessionDate(now)) && status != Status.HOLIDAY
                    && (windows == null || windows.stream().anyMatch(w -> w.contains(now)))) status = Status.HALTED;
            return quote(symbol, input, status, now, provider);
        }).toList();
        if (latest == null || !latest.providerStatus().equals(provider)) {
            LOG.info("Device market provider status={}", provider);
        }
        if (latest != null) {
            for (var quote : quotes) {
                var old = latest.instruments().get(quote.id().ordinal());
                if (old.contract() != null && quote.contract() != null && !old.contract().equals(quote.contract())) {
                    metrics.counter("device.market.contract.rollovers").increment();
                    LOG.info("Device contract changed symbol={} expiry={}", quote.id(), quote.contract().expiry());
                }
                if (old.dataStatus() != quote.dataStatus()) {
                    LOG.info("Device data status symbol={} status={}", quote.id(), quote.dataStatus());
                }
            }
        }
        stale.set((int) quotes.stream().filter(q -> q.dataStatus() == Freshness.STALE).count());
        latest = new Frame(epoch, latest == null ? 1 : latest.sequence() + 1, at(now), IST.getId(), provider, quotes);
        return latest;
    }

    static Status status(Instant now, Market reported, List<SessionWindow> windows) {
        if (windows == null) {
            if (reported == Market.UNKNOWN && sessionDate(now).getDayOfWeek().getValue() >= 6) return Status.CLOSED;
            return Status.valueOf(reported.name());
        }
        if (windows.isEmpty()) return sessionDate(now).getDayOfWeek().getValue() < 6 ? Status.HOLIDAY : Status.CLOSED;
        if (windows.stream().allMatch(w -> now.isBefore(w.start()))) {
            return reported == Market.PRE_OPEN ? Status.PRE_OPEN : Status.CLOSED;
        }
        if (windows.stream().noneMatch(w -> now.isBefore(w.end()))) return Status.CLOSED;
        if (windows.stream().noneMatch(w -> w.contains(now))) return Status.HALTED;
        return reported == Market.UNKNOWN ? Status.OPEN : Status.valueOf(reported.name());
    }

    static boolean valid(Symbol symbol, UpstoxWatchlist.Instrument instrument, LocalDate date) {
        if (instrument == null || !instrument.id().equals(symbol.id) || !instrument.segment().equals(symbol.segment())) return false;
        var c = instrument.contract();
        if (symbol.unit == null) return c == null;
        var product = UpstoxMcxContracts.Product.valueOf(symbol.name());
        return c != null && !c.expiry().isBefore(date) && c.lotSize() == product.lotSize
                && c.symbol().startsWith(symbol.name() + " FUT ") && product.quoteUnit.equals(instrument.unit());
    }

    Quote quote(Symbol symbol, DeviceInput input, Status status, Instant now, String provider) {
        var definition = properties.definition(symbol);
        var instrument = input.instrument();
        boolean eligible = valid(symbol, instrument, sessionDate(now));
        var c = eligible ? instrument.contract() : null;
        var contract = c == null ? null : new Contract(instrument.instrumentKey(), c.symbol(), c.expiry(), c.lotSize(), instrument.unit());
        var p = eligible ? input.price() : null;
        if (p != null && (!positive(p.last()) || p.time() == null || p.time().isAfter(now.plusSeconds(5)))) p = null;
        var current = p == null ? null : p.last();
        var previous = p == null ? null : positive(p.previousClose()) ? p.previousClose() : input.baseline();
        if (!positive(previous)) previous = null;
        var change = previous == null ? null : current.subtract(previous);
        var percent = change == null ? null : change.movePointRight(2).divide(previous, 2, RoundingMode.HALF_UP);
        var freshness = Freshness.UNAVAILABLE;
        if (p != null) {
            if (!Objects.equals(provider, "CONNECTED")) freshness = Freshness.STALE;
            else if (status != Status.OPEN) freshness = Freshness.CACHED;
            else if (!now.isBefore(p.time().plus(definition.staleAfter()))) freshness = Freshness.STALE;
            else freshness = definition.delayed() || !p.feed() ? Freshness.DELAYED : Freshness.FRESH;
        }
        return new Quote(symbol, symbol, definition.displayName(), symbol.exchange,
                symbol.unit == null ? "INDEX" : "FUTURES", "INR", symbol.unit, definition.decimalPlaces(),
                current, previous, change, percent, status, freshness, p == null ? null : at(p.time()),
                p == null || input.receivedAt() == null ? null : at(input.receivedAt()), "UPSTOX",
                p == null ? null : sessionDate(p.time()), contract, definition.staleAfter().toMillis());
    }

    static boolean positive(BigDecimal value) { return value != null && value.signum() > 0; }
    private static OffsetDateTime at(Instant instant) { return instant.atZone(IST).toOffsetDateTime(); }
}
