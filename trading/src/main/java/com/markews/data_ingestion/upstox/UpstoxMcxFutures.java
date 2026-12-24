package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.validBar;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketFullFeed;
import io.swagger.v3.oas.annotations.media.Schema;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.JsonNode;

final class UpstoxMcxFutures {
    @Schema(name = "McxFuturesContract")
    record Contract(String product, String instrumentKey, LocalDate expiry, String symbol, String unit,
                    BigDecimal tickSize, int lotSize, boolean frontMonth) {
        static Contract from(Instrument instrument, Instrument frontMonth) {
            var contract = instrument.contract();
            return new Contract(instrument.id(), instrument.instrumentKey(), contract.expiry(), contract.symbol(),
                    instrument.unit(), contract.tickSize(), contract.lotSize(), instrument.equals(frontMonth));
        }
    }

    @Schema(name = "McxFuturesQuote")
    record Quote(String instrumentKey, LocalDate expiry, BigDecimal value, BigDecimal previousClose,
                 BigDecimal changePercent, Long volume, BigDecimal openInterest, long timestamp,
                 long observedAt, Market marketState) {}
    @Schema(name = "McxFuturesQuotes")
    record Quotes(List<Quote> quotes, Market marketState) {}
    record Window(long start, long end) {}
    @Schema(name = "McxFuturesHistory")
    record History(String instrumentKey, LocalDate expiry, long observedAt, List<Bar> candles,
                   Map<LocalDate, List<Window>> sessions, boolean partial) {}
    record Update(String instrumentKey, LocalDate expiry, long observedAt, Market marketState, boolean streaming,
                  Quote quote, List<Bar> minute, List<Bar> daily) {}

    private final BitcoinMarketStreamService stream;
    private final Map<String, Viewers> viewers = new HashMap<>();

    UpstoxMcxFutures(BitcoinMarketStreamService stream) {
        this.stream = stream;
    }

    static Quote snapshot(JsonNode data, Instrument instrument, Instant now, Market market) {
        var price = UpstoxClient.quote(data, instrument, now);
        if (price == null) return null;
        var row = UpstoxClient.quoteRow(data, instrument);
        var change = row.path("net_change");
        var baseline = price.previousClose();
        if (change.isNumber() && (baseline == null || market == Market.CLOSED
                || !sessionDate(price.time()).equals(sessionDate(now)))) {
            // The full quote documents net_change relative to the previous close for this trade.
            var implied = price.last().subtract(change.decimalValue());
            if (implied.signum() > 0) baseline = implied;
        }
        var volume = row.path("volume");
        return quote(instrument, price.last(), baseline, volume.isIntegralNumber() && volume.canConvertToLong()
                        && volume.asLong() >= 0 ? volume.asLong() : null, nonNegative(row.path("oi")),
                price.time().toEpochMilli(), now, market);
    }

    private static BigDecimal nonNegative(JsonNode value) {
        return value.isNumber() && value.decimalValue().signum() >= 0 ? value.decimalValue() : null;
    }

    private static Quote quote(Instrument instrument, BigDecimal value, BigDecimal baseline, Long volume,
                               BigDecimal oi, long time, Instant observedAt, Market market) {
        var change = baseline == null ? null : value.subtract(baseline).movePointRight(2)
                .divide(baseline, MathContext.DECIMAL64);
        return new Quote(instrument.instrumentKey(), instrument.contract().expiry(), value, baseline, change,
                volume, oi, time, observedAt.toEpochMilli(), market);
    }

    synchronized SseEmitter subscribe(Instrument instrument) {
        var topic = topic(instrument);
        var entry = viewers.computeIfAbsent(topic, key -> new Viewers(instrument));
        entry.count++;
        var released = new AtomicBoolean();
        return stream.subscribeUpstoxStock(topic, () -> snapshot(entry), () -> {
            if (released.compareAndSet(false, true)) release(topic, entry);
        });
    }

    private synchronized Update snapshot(Viewers entry) {
        return entry.status == null ? new Update(entry.instrument.instrumentKey(), entry.instrument.contract().expiry(),
                0, Market.UNKNOWN, false, null, List.of(), List.of()) : entry.status;
    }

    private synchronized void release(String topic, Viewers entry) {
        if (--entry.count == 0) viewers.remove(topic, entry);
    }

    synchronized Set<String> flush(Instant now, Market market, boolean connected, List<Instrument> eligible) {
        var keys = new java.util.HashSet<String>();
        viewers.values().forEach(entry -> {
            boolean active = connected && market != Market.CLOSED && market != Market.PRE_OPEN
                    && eligible.stream().anyMatch(contract -> contract.cacheKey().equals(entry.instrument.cacheKey()));
            entry.active = active;
            if (active) keys.add(entry.instrument.instrumentKey());
            if (entry.status == null || entry.status.streaming() != active || entry.status.marketState() != market
                    || !now.isBefore(entry.nextHeartbeat)) {
                entry.status = update(entry.instrument, now, market, active, null, List.of(), List.of());
                entry.nextHeartbeat = now.plusSeconds(10);
                stream.publishUpstoxStock(topic(entry.instrument), "mcx-update", entry.status);
            }
            if (active && entry.pending != null) {
                stream.publishUpstoxStock(topic(entry.instrument), "mcx-update", entry.pending);
            }
            entry.pending = null;
        });
        return keys;
    }

    synchronized void tick(String key, MarketFullFeed feed, Instant observedAt, Instant now, Market market,
                           List<UpstoxMcxContracts.SessionWindow> windows) {
        if (observedAt.isAfter(now.plusSeconds(30)) || observedAt.isBefore(now.minusSeconds(90))
                || market == Market.CLOSED || market == Market.PRE_OPEN
                || windows != null && windows.stream().noneMatch(window -> window.contains(observedAt))) return;
        for (var entry : viewers.values()) {
            if (!entry.active || !entry.instrument.instrumentKey().equals(key)
                    || entry.lastObservation.isAfter(observedAt)) continue;
            var instrument = entry.instrument;
            var tick = feed.getLtpc();
            var last = positive(tick.getLtp());
            var trade = Instant.ofEpochMilli(tick.getLtt());
            var day = sessionDate(now);
            var price = last != null && tick.getLtt() > 0 && !trade.isAfter(now.plusSeconds(30))
                    && sessionDate(trade).equals(day)
                    ? quote(instrument, last, positive(tick.getCp()), feed.hasVtt() && feed.getVtt() >= 0
                            ? feed.getVtt() : null, feed.hasOi() && Double.isFinite(feed.getOi()) && feed.getOi() >= 0
                            ? BigDecimal.valueOf(feed.getOi()) : null, tick.getLtt(), observedAt, market) : null;
            var minute = streamBars(feed, "I1", day, windows, observedAt);
            var daily = streamBars(feed, "1d", day, null, observedAt);
            if (price != null || !minute.isEmpty() || !daily.isEmpty()) {
                entry.lastObservation = observedAt;
                entry.pending = update(instrument, observedAt, market, true, price, minute, daily);
            }
        }
    }

    private static List<Bar> streamBars(MarketFullFeed feed, String interval, LocalDate day,
                                       List<UpstoxMcxContracts.SessionWindow> windows, Instant observedAt) {
        return feed.getMarketOHLC().getOhlcList().stream()
                .filter(row -> interval.equals(row.getInterval()) && row.getTs() > 0)
                .filter(row -> {
                    var start = Instant.ofEpochMilli(row.getTs());
                    return !start.isAfter(observedAt) && sessionDate(start).equals(day)
                            && (windows == null || windows.stream().anyMatch(window -> window.contains(start)));
                }).map(row -> new Bar(interval.equals("1d") ? day.atStartOfDay(IST).toInstant().toEpochMilli() : row.getTs(),
                        positive(row.getOpen()), positive(row.getHigh()), positive(row.getLow()), positive(row.getClose()),
                        row.hasVol() && row.getVol() >= 0 ? row.getVol() : null))
                .filter(UpstoxMarketState::validBar).toList();
    }

    private static Update update(Instrument instrument, Instant observedAt, Market market, boolean active, Quote quote,
                                 List<Bar> minute, List<Bar> daily) {
        return new Update(instrument.instrumentKey(), instrument.contract().expiry(), observedAt.toEpochMilli(),
                market, active, quote, minute, daily);
    }

    private static BigDecimal positive(double value) {
        return Double.isFinite(value) && value > 0 ? BigDecimal.valueOf(value) : null;
    }

    private static String topic(Instrument instrument) {
        return "mcx:" + instrument.cacheKey();
    }

    private static final class Viewers {
        final Instrument instrument;
        int count;
        boolean active;
        Instant lastObservation = Instant.EPOCH;
        Instant nextHeartbeat = Instant.EPOCH;
        Update status;
        Update pending;

        Viewers(Instrument instrument) {
            this.instrument = instrument;
        }
    }
}
