package com.markews.data_ingestion.upstox;

import static java.time.temporal.ChronoUnit.MINUTES;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;

final class UpstoxMarketState {
    static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    static final long FRESHNESS_MS = 90_000;
    private final List<Instrument> instruments;
    private final boolean mcxEnabled;
    private final Clock clock;
    private final Map<String, Price> prices = new HashMap<>();
    private final Map<String, Instant> receipts = new HashMap<>();
    private final Map<String, Session> sessions = new HashMap<>();
    private final Map<String, History> histories = new HashMap<>();
    private long revision = System.currentTimeMillis() * 1000;
    private Connection connection;
    private Map<String, Instrument> mcx = Map.of();
    private boolean mcxResolved;
    private boolean mcxScheduledClosed;

    UpstoxMarketState(List<Instrument> instruments, Connection connection) {
        this(instruments, connection, false, Clock.systemUTC());
    }

    UpstoxMarketState(List<Instrument> instruments, Connection connection, boolean mcxEnabled, Clock clock) {
        this.instruments = instruments;
        this.connection = connection;
        this.mcxEnabled = mcxEnabled;
        this.clock = clock;
    }

    synchronized boolean selectMcx(Map<String, Instrument> selected) {
        if (mcxResolved && mcx.equals(selected)) return false;
        mcx.forEach((id, instrument) -> {
            if (!instrument.equals(selected.get(id))) receipts.remove(instrument.cacheKey());
        });
        mcx = selected;
        mcxResolved = true;
        revision++;
        return true;
    }

    synchronized boolean mcxScheduledClosed(boolean closed) {
        if (mcxScheduledClosed == closed) return false;
        mcxScheduledClosed = closed;
        revision++;
        return true;
    }

    synchronized boolean connection(Connection next) {
        if (connection == next) return false;
        connection = next;
        revision++;
        return true;
    }

    synchronized boolean session(String segment, Market market, Instant observedAt) {
        Session old = sessions.get(segment);
        if (old != null && old.observedAt().isAfter(observedAt)) return false;
        sessions.put(segment, new Session(market, observedAt));
        if (old != null && old.market() == market) return false;
        revision++;
        return true;
    }

    synchronized Market market(Instrument instrument) {
        if (instrument.contract() != null && mcxScheduledClosed) return Market.CLOSED;
        Session session = instrument.global() ? null : sessions.get(instrument.segment());
        if ((instrument.contract() != null || UpstoxStocks.isEquity(instrument)) && session != null
                && !sessionDate(session.observedAt()).equals(sessionDate(clock.instant()))) return Market.UNKNOWN;
        return session == null ? Market.UNKNOWN : session.market();
    }

    synchronized Market market(String segment, Instant now) {
        Session session = sessions.get(segment);
        return session != null && sessionDate(session.observedAt()).equals(sessionDate(now))
                ? session.market() : Market.UNKNOWN;
    }

    synchronized boolean hasFreshStream(Instrument instrument, Instant now) {
        Price price = prices.get(instrument.cacheKey());
        return connection == Connection.CONNECTED && price != null && price.feed()
                && !now.isBefore(price.time()) && now.isBefore(price.time().plus(instrument.quoteFreshness()));
    }

    synchronized boolean price(Instrument instrument, Price next) {
        return price(instrument, next, null);
    }

    synchronized boolean price(Instrument instrument, Price next,
                               com.markews.data_ingestion.observability.FeedMetrics metrics) {
        if (instrument.contract() != null && !instrument.equals(mcx.get(instrument.id()))) return false;
        if (instrument.contract() != null && next.previousClose() != null
                && (market(instrument) == Market.CLOSED
                    || !sessionDate(next.time()).equals(sessionDate(next.observedAt())))) {
            // After the session Upstox can advance the reference price while the last trade
            // still belongs to the previous session. Keep only a baseline already verified for that trade date.
            next = new Price(next.last(), null, next.time(), next.observedAt(), next.feed(), next.unit());
        }
        Price old = prices.get(instrument.cacheKey());
        if (old != null) {
            int order = next.time().compareTo(old.time());
            if (order < 0) {
                if (metrics != null) metrics.outOfOrder();
                return false;
            }
            if (old.feed() && !next.feed() && (order == 0 || old.observedAt().isAfter(next.observedAt()))) {
                if (instrument.contract() == null || order != 0 || old.last().compareTo(next.last()) != 0
                        || old.previousClose() != null || next.previousClose() == null) return false;
                next = new Price(old.last(), next.previousClose(), old.time(), old.observedAt(), true, old.unit());
            }
            if (order == 0 && old.feed() == next.feed() && old.observedAt().isAfter(next.observedAt())) {
                if (metrics != null) metrics.outOfOrder();
                return false;
            }
            var previous = next.previousClose();
            if (previous == null && next.time().atZone(IST).toLocalDate().equals(old.time().atZone(IST).toLocalDate())) {
                previous = old.previousClose();
            }
            next = new Price(next.last(), previous, next.time(), next.observedAt(), next.feed(),
                    next.unit() == null ? old.unit() : next.unit());
        }
        prices.put(instrument.cacheKey(), next);
        if (instrument.index() || instrument.contract() != null) receipts.put(instrument.cacheKey(), clock.instant());
        if (old != null && next.feed() == old.feed()
                && next.time().equals(old.time()) && next.last().compareTo(old.last()) == 0
                && java.util.Objects.equals(next.previousClose(), old.previousClose())
                && java.util.Objects.equals(next.unit(), old.unit())) {
            if (metrics != null) metrics.duplicate();
            return false;
        }
        revision++;
        return true;
    }

    synchronized QuoteSnapshot quotes() {
        if (!mcxEnabled) return quotes(instruments);
        var now = clock.instant();
        var rows = new ArrayList<>(instruments.stream().map(instrument -> quote(instrument, now)).toList());
        for (var metal : UpstoxMcxContracts.Product.values()) {
            if (!metal.overviewMetal()) continue;
            var selected = mcx.get(metal.id);
            rows.add(selected != null ? quote(selected, now)
                    : new Quote(metal.id, null, "Upstox", metal.quoteUnit, null, null, null, null, null,
                            Market.UNKNOWN, UpstoxMcxContracts.FRESHNESS.toMillis(), null, null, null, null, null,
                            mcxResolved || connection == Connection.DISABLED || connection == Connection.UNAVAILABLE
                                    ? Freshness.UNAVAILABLE : Freshness.LOADING, List.of()));
        }
        return new QuoteSnapshot(revision, connection, FRESHNESS_MS, rows);
    }

    synchronized QuoteSnapshot quotes(List<Instrument> selected) {
        var now = clock.instant();
        return new QuoteSnapshot(revision, connection, FRESHNESS_MS, selected.stream()
                .filter(instrument -> instrument.contract() == null || instrument.equals(mcx.get(instrument.id())))
                .map(instrument -> quote(instrument, now)).toList());
    }

    private Quote quote(Instrument instrument, Instant now) {
        Price price = prices.get(instrument.cacheKey());
        BigDecimal previous = price == null ? null : price.previousClose();
        BigDecimal change = previous == null ? null : price.last().subtract(previous);
        BigDecimal percent = change == null ? null : change.movePointRight(2).divide(previous, 8, RoundingMode.HALF_UP);
        var market = market(instrument);
        var session = price == null || instrument.global() ? null : sessionDate(price.time());
        var contract = instrument.contract();
        return new Quote(instrument.id(), instrument.instrumentKey(), "Upstox",
                price == null || price.unit() == null ? instrument.unit() : price.unit(),
                price == null ? null : price.last(), previous, change, percent,
                price == null ? null : price.time().toEpochMilli(),
                market, instrument.quoteFreshness().toMillis(),
                price == null ? null : price.feed() ? Delivery.STREAM : Delivery.SNAPSHOT, session,
                contract == null ? null : contract.symbol(), contract == null ? null : contract.expiry(),
                contract == null ? null : contract.lotSize(),
                contract == null ? null : freshness(instrument, price, market, now),
                contract == null ? null : sparkline(instrument, session));
    }

    private Freshness freshness(Instrument instrument, Price price, Market market, Instant now) {
        if (price == null) return Freshness.UNAVAILABLE;
        if (market == Market.CLOSED) return Freshness.MARKET_CLOSED;
        if (price.time().isAfter(now.plusSeconds(5)) || !now.isBefore(price.time().plus(instrument.quoteFreshness()))
                || price.feed() && connection != Connection.CONNECTED) return Freshness.STALE;
        return price.feed() ? Freshness.LIVE : Freshness.SNAPSHOT;
    }

    private List<SparkPoint> sparkline(Instrument instrument, LocalDate session) {
        var history = histories.get(instrument.cacheKey());
        if (session == null || history == null || !session.equals(history.session)) return List.of();
        var bars = new ArrayList<>(history.sessions.get(session).values());
        int size = Math.min(bars.size(), 48);
        if (size < 2) return List.of();
        var points = new ArrayList<SparkPoint>(size);
        for (int i = 0; i < size; i++) {
            var candle = bars.get(i * (bars.size() - 1) / (size - 1)).candle();
            points.add(new SparkPoint(candle.start(), candle.close()));
        }
        return points;
    }

    synchronized CandleSnapshot mergeNiftyFeed(Instrument instrument, List<Bar> incoming, Instant observedAt) {
        Instant minute = observedAt.truncatedTo(MINUTES);
        Price price = prices.get(instrument.cacheKey());
        if (price == null || !price.feed() || price.time().isBefore(minute) || price.time().isAfter(observedAt)) {
            return merge(instrument, incoming, observedAt, false);
        }

        long start = minute.toEpochMilli();
        var history = histories.get(instrument.cacheKey());
        var sessionBars = history == null ? null : history.sessions.get(sessionDate(minute));
        var stored = sessionBars == null ? null : sessionBars.get(start);
        Candle previous = stored == null ? null : stored.candle();
        var provider = incoming.stream().filter(bar -> bar.start() == start).findFirst().orElse(null);
        // The feed can send the latest quote ahead of the provider's minute OHLC.
        BigDecimal open = provider != null ? provider.open() : previous != null ? previous.open() : price.last();
        BigDecimal high = previous == null ? price.last() : previous.high().max(price.last());
        BigDecimal low = previous == null ? price.last() : previous.low().min(price.last());
        Long volume = previous == null ? null : previous.volume();
        if (provider != null) {
            high = high.max(provider.high());
            low = low.min(provider.low());
            if (provider.volume() != null) volume = provider.volume();
        }
        var bars = new ArrayList<>(incoming);
        bars.removeIf(bar -> bar.start() == start);
        bars.add(new Bar(start, open, high, low, price.last(), volume));
        return merge(instrument, bars, observedAt, false);
    }

    synchronized CandleSnapshot merge(Instrument instrument, List<Bar> incoming, Instant observedAt, boolean rest) {
        History history = histories.computeIfAbsent(instrument.cacheKey(), id -> new History());
        LocalDate previousSession = history.session;
        var changed = new TreeMap<Long, Candle>();
        for (Bar bar : incoming) {
            Instant start = Instant.ofEpochMilli(bar.start());
            LocalDate session = start.atZone(IST).toLocalDate();
            if (start.isAfter(observedAt) || history.session != null && session.isBefore(history.session)) continue;
            if (rest && !session.equals(history.session)) {
                history.session = session;
                changed.clear();
            }
            var sessionBars = history.sessions.computeIfAbsent(session, date -> new TreeMap<>());
            StoredBar old = sessionBars.get(bar.start());
            // Give the provider time to settle completed minutes. An in-flight REST request may
            // fill gaps, but its open-minute snapshot cannot rewind a newer feed update.
            boolean finalRest = rest && !observedAt.isBefore(start.plusSeconds(70));
            if (old != null && old.finalRest() && !finalRest) continue;
            if (old != null && old.observedAt().isAfter(observedAt) && (!finalRest || old.finalRest())) continue;
            if (old != null && rest && !finalRest && !old.rest()) continue;
            boolean provisional = !finalRest;
            if (old != null && sameBar(old.candle(), bar, provisional)) {
                sessionBars.put(bar.start(), new StoredBar(old.candle(), observedAt, rest, finalRest));
            } else {
                Candle candle = new Candle(bar.start(), bar.open(), bar.high(), bar.low(), bar.close(),
                        bar.volume(), provisional, ++revision);
                sessionBars.put(bar.start(), new StoredBar(candle, observedAt, rest, finalRest));
                if (session.equals(history.session)) changed.put(bar.start(), candle);
            }
            // Two distinct feed minutes can establish a session when candle REST is delayed.
            if (!rest && sessionBars.size() >= 2 && !session.equals(history.session)) history.session = session;
        }
        pruneSessions(history);
        if (!java.util.Objects.equals(previousSession, history.session)) return candles(instrument);
        return snapshot(instrument.id(), instrument.cacheKey(), history, new ArrayList<>(changed.values()));
    }

    synchronized CandleSnapshot restore(Instrument instrument, CandleSnapshot saved, Instant now) {
        var session = saved.session();
        if (session == null || session.isAfter(sessionDate(now))) return null;
        var history = histories.computeIfAbsent(instrument.cacheKey(), id -> new History());
        if (history.session != null && session.isBefore(history.session)) return null;
        var savedBars = saved.candles().stream().filter(candle -> candle.start() <= now.toEpochMilli()
                && session.equals(sessionDate(Instant.ofEpochMilli(candle.start())))).toList();
        if (savedBars.size() < 2) return null;
        var bars = history.sessions.computeIfAbsent(session, date -> new TreeMap<>());
        boolean changed = !session.equals(history.session);
        history.session = session;
        for (var candle : savedBars) {
            var current = bars.get(candle.start());
            if (current != null && (candle.provisional() || current.finalRest())) continue;
            boolean settled = !candle.provisional();
            var restored = new Candle(candle.start(), candle.open(), candle.high(), candle.low(), candle.close(),
                    candle.volume(), candle.provisional(), ++revision);
            bars.put(candle.start(), new StoredBar(restored, Instant.ofEpochMilli(candle.start()), settled, settled));
            changed = true;
        }
        if (!session.equals(history.baselineSession) && saved.previousClose() != null) {
            history.baselineSession = session;
            history.previousClose = saved.previousClose();
            changed = true;
        }
        pruneSessions(history);
        return changed ? candles(instrument) : null;
    }

    private static void pruneSessions(History history) {
        if (!history.sessions.isEmpty()) {
            LocalDate newest = history.sessions.lastKey();
            history.sessions.keySet().removeIf(day -> !day.equals(history.session) && !day.equals(newest));
        }
    }

    static LocalDate sessionDate(Instant time) {
        return time.atZone(IST).toLocalDate();
    }

    synchronized LocalDate quoteSession(Instrument instrument) {
        Price price = prices.get(instrument.cacheKey());
        return price == null ? null : sessionDate(price.time());
    }

    // Read selection and price under the same lock. Never look up futures by product ID alone.
    record DeviceInput(Instrument instrument, Price price, BigDecimal baseline, Market market, Instant receivedAt) {}

    synchronized DeviceInput deviceInput(String id, String segment, Instant now) {
        var instrument = segment.equals(UpstoxMcxContracts.SEGMENT) ? mcx.get(id)
                : instruments.stream().filter(i -> i.id().equals(id) && i.segment().equals(segment))
                        .findFirst().orElse(null);
        var price = instrument == null ? null : prices.get(instrument.cacheKey());
        var history = instrument == null ? null : histories.get(instrument.cacheKey());
        var baseline = price != null && history != null && sessionDate(price.time()).equals(history.baselineSession)
                ? history.previousClose : null;
        return new DeviceInput(instrument, price, baseline, market(segment, now),
                instrument == null ? null : receipts.get(instrument.cacheKey()));
    }

    synchronized boolean needsMcxPreviousClose(Instrument instrument) {
        var price = prices.get(instrument.cacheKey());
        return price != null && price.previousClose() == null;
    }

    synchronized boolean mcxPreviousClose(Instrument instrument, LocalDate session, BigDecimal close) {
        var price = prices.get(instrument.cacheKey());
        if (close == null || close.signum() <= 0 || price == null || price.previousClose() != null
                || !session.equals(sessionDate(price.time())) || !instrument.equals(mcx.get(instrument.id()))) return false;
        prices.put(instrument.cacheKey(), new Price(price.last(), close, price.time(), price.observedAt(),
                price.feed(), price.unit()));
        revision++;
        return true;
    }

    synchronized CandleSnapshot previousClose(Instrument instrument, LocalDate session, BigDecimal close) {
        History history = histories.get(instrument.id());
        if (history == null || !session.equals(history.session) || close == null) return null;
        history.baselineSession = session;
        history.previousClose = close;
        return candles(instrument.id());
    }

    private static boolean sameBar(Candle a, Bar b, boolean provisional) {
        return a.open().compareTo(b.open()) == 0 && a.high().compareTo(b.high()) == 0
                && a.low().compareTo(b.low()) == 0 && a.close().compareTo(b.close()) == 0
                && java.util.Objects.equals(a.volume(), b.volume()) && a.provisional() == provisional;
    }

    synchronized CandleSnapshot candles(String id) {
        return candles(id, id);
    }

    synchronized CandleSnapshot candles(Instrument instrument) {
        return candles(instrument.id(), instrument.cacheKey());
    }

    private CandleSnapshot candles(String id, String key) {
        History history = histories.get(key);
        if (history == null || history.session == null) {
            return new CandleSnapshot(id, "1m", null, List.of(), null, null, null);
        }
        return snapshot(id, key, history, history.sessions.get(history.session).values().stream().map(StoredBar::candle).toList());
    }

    private CandleSnapshot snapshot(String id, String key, History history, List<Candle> candles) {
        if (history.session == null) return new CandleSnapshot(id, "1m", null, candles, null, null, null);
        Price quote = prices.get(key);
        BigDecimal baseline = history.session.equals(history.baselineSession) ? history.previousClose : null;
        if (quote != null && history.session.equals(sessionDate(quote.time())) && quote.previousClose() != null) {
            baseline = quote.previousClose();
        }
        var bars = history.sessions.get(history.session);
        return new CandleSnapshot(id, "1m", history.session, candles, bars.firstKey(), bars.lastKey(), baseline);
    }

    static boolean validBar(Bar bar) {
        return bar.start() > 0 && Instant.ofEpochMilli(bar.start()).truncatedTo(MINUTES).toEpochMilli() == bar.start()
                && bar.open() != null && bar.high() != null && bar.low() != null && bar.close() != null
                && bar.high().compareTo(bar.open().max(bar.close())) >= 0
                && bar.low().compareTo(bar.open().min(bar.close())) <= 0;
    }

    enum Connection {DISABLED, LOADING, CONNECTED, RECONNECTING, UNAVAILABLE}

    enum Market {PRE_OPEN, OPEN, CLOSED, UNKNOWN}

    enum Delivery {STREAM, SNAPSHOT}

    enum Freshness {LOADING, LIVE, MARKET_CLOSED, STALE, UNAVAILABLE, SNAPSHOT}

    record Price(BigDecimal last, BigDecimal previousClose, Instant time, Instant observedAt, boolean feed,
                 String unit) {
        Price(BigDecimal last, BigDecimal previousClose, Instant time, Instant observedAt, boolean feed) {
            this(last, previousClose, time, observedAt, feed, null);
        }
    }

    @Schema(name = "UpstoxQuote", description = "Upstox watchlist price, session state and freshness metadata.")
    record Quote(String id, String instrumentKey, String provider, String unit, BigDecimal value,
                 BigDecimal previousClose, BigDecimal sessionChange, BigDecimal sessionChangePercent,
                 Long timestamp, Market marketState, long freshnessMs, Delivery delivery, LocalDate session,
                 String contractSymbol, LocalDate expiry, Integer lotSize, Freshness freshness, List<SparkPoint> sparkline) {
    }

    record SparkPoint(long start, BigDecimal close) {}

    record QuoteSnapshot(long revision, Connection connection, long freshnessMs, List<Quote> quotes) {
    }

    record Bar(long start, BigDecimal open, BigDecimal high, BigDecimal low, BigDecimal close, Long volume) {
    }

    @Schema(name = "UpstoxIntradayCandle", description = "One-minute bar from the shared Upstox chart cache. The start is in Unix epoch milliseconds.")
    record Candle(long start, BigDecimal open, BigDecimal high, BigDecimal low, BigDecimal close, Long volume,
                  boolean provisional, long revision) {
    }

    record CandleSnapshot(String instrumentId, String interval, LocalDate session, List<Candle> candles,
                          Long firstCandleStart, Long lastCandleStart, BigDecimal previousClose,
                          @JsonInclude(JsonInclude.Include.NON_NULL) List<Candle> warmupCandles) {
        CandleSnapshot(String instrumentId, String interval, LocalDate session, List<Candle> candles,
                       Long firstCandleStart, Long lastCandleStart, BigDecimal previousClose) {
            this(instrumentId, interval, session, candles, firstCandleStart, lastCandleStart, previousClose, null);
        }

        CandleSnapshot withWarmup(List<Candle> warmup) {
            return new CandleSnapshot(instrumentId, interval, session, candles, firstCandleStart, lastCandleStart,
                    previousClose, warmup);
        }
    }

    private record Session(Market market, Instant observedAt) {
    }

    private record StoredBar(Candle candle, Instant observedAt, boolean rest, boolean finalRest) {
    }

    private static final class History {
        private LocalDate session;
        private LocalDate baselineSession;
        private BigDecimal previousClose;
        private final TreeMap<LocalDate, TreeMap<Long, StoredBar>> sessions = new TreeMap<>();
    }
}
