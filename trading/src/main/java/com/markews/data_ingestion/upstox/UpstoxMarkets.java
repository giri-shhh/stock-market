package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.MarketMetrics;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.stream.Collectors;

import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion;
import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxClient.StockPoint;
import com.markews.data_ingestion.upstox.UpstoxClient.StockRange;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Candle;
import com.markews.data_ingestion.upstox.UpstoxMarketState.CandleSnapshot;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Connection;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Price;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.FeedResponse;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.Type;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
@EnableConfigurationProperties(UpstoxWatchlist.class)
class UpstoxMarkets {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger LOG = LoggerFactory.getLogger(UpstoxMarkets.class);
    private final UpstoxClient client;
    private final BitcoinMarketStreamService stream;
    private final Clock clock;
    private final UpstoxCandleStore candleStore;
    private final UpstoxCommodities commodities;
    private final MarketEventExpiryIngestion expiryIngestion;
    private final List<Instrument> instruments;
    private final List<Instrument> configuredStreams;
    private final List<Instrument> configuredSnapshots;
    private final UpstoxWatchlist.Mcx mcx;
    private final Map<LocalDate, List<UpstoxMcxContracts.SessionWindow>> mcxCalendar = new ConcurrentHashMap<>();
    private List<Instrument> mcxCatalog = List.of();
    private volatile List<Instrument> mcxSelected = List.of();
    private volatile boolean mcxMasterLoaded;
    private volatile McxCatalog mcxFuturesCatalog = new McxCatalog(List.of(), Map.of());
    private final Object mcxQuoteLock = new Object();
    private McxQuoteCache mcxQuoteCache;
    private final Map<McxHistoryKey, McxHistoryCache> mcxHistories = new ConcurrentHashMap<>();
    private List<Instrument> streamInstruments;
    private final Duration fallbackRefreshInterval;
    private final List<Instrument> chartInstruments;
    private final List<Instrument> checkpointInstruments;
    private final List<Instrument> sparklineInstruments;
    private Map<String, Instrument> byKey;
    private final List<String> statusSegments;
    private final UpstoxMarketState state;
    private final UpstoxOptionStream optionStream;
    private final UpstoxDepthStream depthStream;
    private final UpstoxDepthStore depthStore;
    private final UpstoxMcxFutures mcxFutures;
    private final Map<Instrument, Integer> stockViewers = new ConcurrentHashMap<>();
    private final Map<String, UpstoxStocks.Book> stockBooks = new ConcurrentHashMap<>();
    private final Map<String, UpstoxStocks.Book> pendingBooks = new ConcurrentHashMap<>();
    private final Set<String> restored = new HashSet<>();
    private final Map<String, CandleSnapshot> saved = new HashMap<>();
    private final Map<StockHistoryKey, StockHistory> stockHistories = new ConcurrentHashMap<>();
    private final Object warmupLock = new Object();
    private WarmupHistory niftyWarmup;
    private WarmupHistory equityWarmup;
    private boolean candleIndexesReady;
    private final ScheduledExecutorService worker = Executors.newScheduledThreadPool(2, r -> {
        var thread = new Thread(r, "upstox-market-data");
        thread.setDaemon(true);
        return thread;
    });
    private UpstoxSocket socket;
    private Instant connectedSince;
    private Instant nextConnect = Instant.EPOCH;
    private long connectDelay = 2;
    private Instant nextSeed = Instant.EPOCH;
    private Instant nextQuoteRefresh = Instant.EPOCH;
    private Instant nextStatus = Instant.EPOCH;
    private Instant nextHistory = Instant.EPOCH;
    private Instant nextSparkline = Instant.EPOCH;
    private Instant nextMcxSparkline = Instant.EPOCH;
    private Instant nextMcxMaster = Instant.EPOCH;
    private Instant nextMcxCalendar = Instant.EPOCH;
    private Instant nextHeartbeat = Instant.EPOCH;
    private volatile Instant rateLimitedUntil = Instant.EPOCH;
    private boolean historyWasActive;
    private boolean seedOnReconnect;
    private volatile boolean rejected;
    private volatile java.util.function.Consumer<MarketWarsTick> marketWars = tick -> {};

    @Autowired
    UpstoxMarkets(UpstoxClient client, UpstoxWatchlist config, BitcoinMarketStreamService stream,
                  UpstoxCandleStore candleStore, UpstoxCommodities commodities, MarketEventExpiryIngestion expiryIngestion,
                  UpstoxDepthStore depthStore) {
        this(client, config, stream, Clock.systemUTC(), candleStore, commodities, expiryIngestion, depthStore);
    }

    UpstoxMarkets(UpstoxClient client, UpstoxWatchlist config, BitcoinMarketStreamService stream, Clock clock) {
        this(client, config, stream, clock, null);
    }

    UpstoxMarkets(UpstoxClient client, UpstoxWatchlist config, BitcoinMarketStreamService stream, Clock clock,
                  UpstoxCandleStore candleStore) {
        this(client, config, stream, clock, candleStore, null);
    }

    UpstoxMarkets(UpstoxClient client, UpstoxWatchlist config, BitcoinMarketStreamService stream, Clock clock,
                  UpstoxCandleStore candleStore, UpstoxCommodities commodities) {
        this(client, config, stream, clock, candleStore, commodities, null, null);
    }

    private UpstoxMarkets(UpstoxClient client, UpstoxWatchlist config, BitcoinMarketStreamService stream, Clock clock,
                  UpstoxCandleStore candleStore, UpstoxCommodities commodities, MarketEventExpiryIngestion expiryIngestion,
                  UpstoxDepthStore depthStore) {
        this.client = client;
        this.stream = stream;
        this.clock = clock;
        optionStream = new UpstoxOptionStream(stream, config.optionStreamKeys());
        this.depthStore = depthStore;
        depthStream = new UpstoxDepthStream(stream, depthStore == null ? ignored -> {} : depthStore::offer);
        mcxFutures = new UpstoxMcxFutures(stream);
        this.candleStore = candleStore;
        this.commodities = commodities;
        this.expiryIngestion = expiryIngestion;
        mcx = config.mcx();
        instruments = config.watchlist();
        var subscribed = new ArrayList<>(instruments);
        if (commodities != null) subscribed.addAll(commodities.subscriptions());
        configuredStreams = List.copyOf(subscribed);
        setSubscriptions(configuredStreams);
        configuredSnapshots = instruments.stream().filter(instrument -> !instrument.streamOnly()).toList();
        fallbackRefreshInterval = config.globalRefreshInterval();
        chartInstruments = instruments.stream().filter(Instrument::minuteCandles).toList();
        checkpointInstruments = instruments.stream()
                .filter(i -> i.minuteCandles() || "sensex".equals(i.id()) && i.index()).toList();
        sparklineInstruments = instruments.stream().filter(Instrument::intradaySparkline).toList();
        var segments = new ArrayList<>(instruments.stream().map(Instrument::segment)
                .map(segment -> segment.endsWith("_EQ") ? segment.replace("_EQ", "_INDEX") : segment)
                .filter(segment -> List.of("NSE_INDEX", "BSE_INDEX").contains(segment)).distinct().toList());
        if (mcx != null) segments.add(UpstoxMcxContracts.SEGMENT);
        statusSegments = List.copyOf(segments);
        state = new UpstoxMarketState(instruments, enabled() ? Connection.LOADING : Connection.DISABLED,
                mcx != null, clock);
    }

    private boolean enabled() {
        return client.enabled() && (mcx != null || !configuredStreams.isEmpty()
                || commodities != null && commodities.hasAssets());
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        telemetry.session(MarketMetrics.Session.NSE, () -> sessionValue("NSE_INDEX"));
        telemetry.session(MarketMetrics.Session.BSE, () -> sessionValue("BSE_INDEX"));
        if (depthStore != null) worker.scheduleWithFixedDelay(depthStore::flush, 1, 1, TimeUnit.SECONDS);
        worker.scheduleWithFixedDelay(this::cycle, 0, 1, TimeUnit.SECONDS);
        worker.scheduleWithFixedDelay(this::flushDerivativeStreams, 0, 150, TimeUnit.MILLISECONDS);
        if (enabled() && candleStore != null && (!checkpointInstruments.isEmpty() || mcx != null)) {
            worker.scheduleWithFixedDelay(this::checkpointCandles, 0, 30, TimeUnit.SECONDS);
        }
        if (commodities != null && commodities.hasAssets()) {
            worker.scheduleWithFixedDelay(() -> commodities.historyCycle(this::requestsAllowed, this::providerFailure),
                    0, 1, TimeUnit.SECONDS);
        }
    }

    UpstoxMarketState.QuoteSnapshot quotes() {
        return state.quotes();
    }

    UpstoxMarketState.DeviceInput deviceInput(String id, String segment, Instant now) {
        return state.deviceInput(id, segment, now);
    }

    CandleSnapshot deviceCandles(Instrument instrument) {
        return state.candles(instrument);
    }

    LocalDate completedIndexSession(Instrument instrument) {
        return sessionActive(instrument, clock.instant()) ? null : state.quoteSession(instrument);
    }

    void rememberIndexMinutes(Instrument instrument, List<Bar> bars, Instant started) {
        if (bars.size() >= 2) state.merge(instrument, bars, started, true);
    }

    boolean authorizationRequired() {
        return rejected;
    }

    boolean halted(String exchange, LocalDate date) {
        return client.halted(exchange, date);
    }

    List<UpstoxMcxContracts.SessionWindow> deviceSessions(String exchange, LocalDate date) {
        return "MCX".equals(exchange) ? mcxCalendar.get(date) : client.cachedSessions(exchange, date);
    }

    UpstoxMarketState.CandleSnapshot candles(String id) {
        return state.candles(id);
    }

    CandleSnapshot candles(String id, boolean warmup) {
        var snapshot = candles(id);
        if (!warmup || !"nifty-50".equals(id) || snapshot.session() == null || !enabled()) return snapshot;
        var instrument = marketWarsInstrument();
        return instrument == null ? snapshot : withWarmup(instrument, snapshot);
    }

    CandleSnapshot withWarmup(Instrument instrument, CandleSnapshot snapshot) {
        if (snapshot.session() == null || !enabled()) return snapshot;
        synchronized (warmupLock) {
            var session = snapshot.session();
            boolean nifty = "nifty-50".equals(instrument.id());
            var cached = nifty ? niftyWarmup : equityWarmup;
            if (cached == null || !cached.instrumentKey().equals(instrument.instrumentKey()) || !cached.session().equals(session)) {
                var bars = new TreeMap<Long, Candle>();
                if (requestsAllowed() && request("chart warm-up candles", () -> {
                    for (var bar : client.previousMinutes(instrument, session)) {
                        bars.put(bar.start(), new Candle(bar.start(), bar.open(), bar.high(), bar.low(), bar.close(),
                                bar.volume(), false, 0));
                    }
                }, false)) {
                    cached = new WarmupHistory(instrument.instrumentKey(), session, List.copyOf(bars.values()));
                    if (nifty) niftyWarmup = cached;
                    else equityWarmup = cached;
                } else {
                    return snapshot;
                }
            }
            return snapshot.withWarmup(cached.candles());
        }
    }

    private record WarmupHistory(String instrumentKey, LocalDate session, List<Candle> candles) {}

    Instrument marketWarsInstrument() {
        return instruments.stream().filter(item -> item.id().equals("nifty-50") && item.segment().equals("NSE_INDEX"))
                .findFirst().orElse(null);
    }

    private double sessionValue(String segment) {
        return switch (state.market(segment, clock.instant())) {
            case OPEN -> 1;
            case CLOSED, PRE_OPEN -> 0;
            case UNKNOWN -> Double.NaN;
        };
    }

    Market niftyMarket(Instant now) {
        return state.market("NSE_INDEX", now);
    }

    Connection marketWarsConnection() {
        return providerConnection();
    }

    Connection providerConnection() {
        return state.quotes(List.of()).connection();
    }

    void observeMarketWars(java.util.function.Consumer<MarketWarsTick> observer) {
        marketWars = observer;
    }

    record MarketWarsTick(Instant time, Instant receivedAt, BigDecimal price) {}

    List<StockPoint> stockHistory(String id, StockRange range) {
        var instrument = instruments.stream()
                .filter(item -> item.id().equals(id) && UpstoxStocks.isEquity(item)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (!enabled()) return List.of();
        return stockHistories.compute(new StockHistoryKey(id, range), (key, cached) -> {
            var now = clock.instant();
            if (cached != null && now.isBefore(cached.expiresAt())) return cached;
            var previous = cached == null ? List.<StockPoint>of() : cached.points();
            if (requestsAllowed()) {
                try {
                    var points = client.stockHistory(instrument, range, now);
                    return new StockHistory(now.plusSeconds(range == StockRange.DAY ? 60 : 300), points);
                } catch (UpstoxClient.ProviderResponse response) {
                    if (response.status == 429) providerFailure(response);
                    LOG.warn("Upstox stock history returned HTTP {}", response.status);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                } catch (IOException failure) {
                    LOG.warn("Upstox stock history failed");
                }
            }
            return new StockHistory(now.plusSeconds(30), previous);
        }).points();
    }

    private record StockHistoryKey(String id, StockRange range) {}

    private record StockHistory(Instant expiresAt, List<StockPoint> points) {}

    SseEmitter subscribe() {
        return commodities == null ? stream.subscribeUpstox(state::quotes)
                : stream.subscribeUpstox(state::quotes, UpstoxCommodities.STATUS_EVENT, commodities::quotes);
    }

    UpstoxOptionStream.Quote optionQuote(String key) {
        return optionStream.latest(key);
    }

    SseEmitter subscribeOptions(UpstoxOptionChains.StreamSelection selection) {
        return optionStream.subscribe(selection);
    }

    SseEmitter subscribeDepth(UpstoxIndices.Contract contract) {
        return depthStream.subscribe(contract);
    }

    private record McxCatalog(List<Instrument> contracts, Map<String, Instrument> defaults) {}
    private record McxQuoteCache(McxCatalog catalog, Instant expiresAt, List<UpstoxMcxFutures.Quote> quotes) {}
    private record McxHistoryKey(Instrument instrument, String range) {}
    private record McxHistoryCache(Instant expiresAt, UpstoxMcxFutures.History history) {}

    List<UpstoxMcxFutures.Contract> mcxContracts() {
        var catalog = mcxFuturesCatalog;
        if (catalog.contracts().isEmpty() && !mcxMasterLoaded) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Upstox MCX catalog unavailable.");
        }
        return catalog.contracts().stream()
                .map(instrument -> UpstoxMcxFutures.Contract.from(instrument, catalog.defaults().get(instrument.id()))).toList();
    }

    Instrument mcxContract(String instrumentKey, LocalDate expiry) {
        return mcxFuturesCatalog.contracts().stream().filter(instrument -> instrument.instrumentKey().equals(instrumentKey)
                && instrument.contract().expiry().equals(expiry)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "MCX futures contract unavailable."));
    }

    UpstoxMcxFutures.Quotes mcxQuotes() {
        var catalog = mcxFuturesCatalog;
        if (catalog.contracts().isEmpty()) return new UpstoxMcxFutures.Quotes(List.of(), Market.UNKNOWN);
        var market = state.market(catalog.contracts().getFirst());
        synchronized (mcxQuoteLock) {
            var now = clock.instant();
            if (mcxQuoteCache == null || !mcxQuoteCache.catalog().equals(catalog) || !now.isBefore(mcxQuoteCache.expiresAt())) {
                if (!enabled() || !requestsAllowed() || !request("MCX futures quotes", () -> {
                    var data = client.quotes(catalog.contracts());
                    var quotes = catalog.contracts().stream().map(instrument -> UpstoxMcxFutures.snapshot(data, instrument, now, market))
                            .filter(java.util.Objects::nonNull).toList();
                    mcxQuoteCache = new McxQuoteCache(catalog, now.plusSeconds(25), quotes);
                }, false)) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Upstox MCX quotes unavailable.");
            }
            return new UpstoxMcxFutures.Quotes(mcxQuoteCache.quotes(), market);
        }
    }

    UpstoxMcxFutures.History mcxHistory(String instrumentKey, LocalDate expiry, String range) {
        var instrument = mcxContract(instrumentKey, expiry);
        var key = new McxHistoryKey(instrument, range);
        var result = mcxHistories.compute(key, (ignored, cached) -> {
            var now = clock.instant();
            if (cached != null && now.isBefore(cached.expiresAt())) return cached;
            if (!enabled() || !requestsAllowed()) return null;
            var today = UpstoxMarketState.sessionDate(now);
            boolean daily = !range.equals("minute");
            int days = range.equals("week") ? 7 : daily ? 365 : 7;
            var from = today.minusDays(days - 1);
            var windows = mcxCalendar.get(today);
            boolean includeIntraday = windows == null || windows.stream().anyMatch(window -> !now.isBefore(window.start()));
            var bars = new ArrayList<Bar>();
            if (!request("MCX futures history", () -> bars.addAll(client.mcxHistory(instrument, from, today, daily)),
                    false)) return null;
            boolean partial = includeIntraday && (!requestsAllowed() || !request("MCX futures intraday history",
                    () -> bars.addAll(client.mcxIntraday(instrument, today, daily)), false));
            var sessions = new HashMap<LocalDate, List<UpstoxMcxFutures.Window>>();
            if (!daily) {
                bars.stream().map(bar -> UpstoxMarketState.sessionDate(Instant.ofEpochMilli(bar.start()))).distinct().forEach(date -> {
                    if (!mcxCalendar.containsKey(date) && requestsAllowed()) {
                        request("MCX history session", () -> mcxCalendar.put(date, client.mcxSessions(date)), false);
                    }
                    var session = mcxCalendar.get(date);
                    if (session != null) sessions.put(date, session.stream().map(window ->
                            new UpstoxMcxFutures.Window(window.start().toEpochMilli(), window.end().toEpochMilli())).toList());
                });
            }
            var unique = new TreeMap<Long, Bar>();
            for (var bar : bars) {
                if (bar.start() > now.toEpochMilli()) continue;
                var day = UpstoxMarketState.sessionDate(Instant.ofEpochMilli(bar.start()));
                var session = sessions.get(day);
                if (session != null && session.stream().noneMatch(window -> bar.start() >= window.start()
                        && bar.start() < window.end())) continue;
                long start = daily ? day.atStartOfDay(IST).toInstant().toEpochMilli() : bar.start();
                unique.put(start, new Bar(start, bar.open(), bar.high(), bar.low(), bar.close(), bar.volume()));
            }
            if (windows != null) sessions.putIfAbsent(today, windows.stream().map(window ->
                    new UpstoxMcxFutures.Window(window.start().toEpochMilli(), window.end().toEpochMilli())).toList());
            return new McxHistoryCache(now.plusSeconds(range.equals("week") ? 300 : 35),
                    new UpstoxMcxFutures.History(instrumentKey, expiry, now.toEpochMilli(), List.copyOf(unique.values()),
                            Map.copyOf(sessions), partial));
        });
        if (result == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Upstox MCX history unavailable.");
        return result.history();
    }

    SseEmitter subscribeMcx(String instrumentKey, LocalDate expiry) {
        return mcxFutures.subscribe(mcxContract(instrumentKey, expiry));
    }

    synchronized void flushDerivativeStreams() {
        try {
            var now = clock.instant();
            var market = state.market("NSE_FO", now);
            boolean available = enabled() && !rejected;
            boolean connected = socket != null && connectedSince != null && socket.healthy();
            var options = optionStream.flush(now, market, available, connected);
            var catalog = mcxFuturesCatalog.contracts();
            var mcxMarket = catalog.isEmpty() ? Market.UNKNOWN : state.market(catalog.getFirst());
            var depth = depthStream.flush(now, segment -> {
                if (segment.equals("MCX_FO")) return mcxMarket;
                var session = state.market(segment, now);
                return session != Market.UNKNOWN ? session : state.market(segment.substring(0, 3) + "_INDEX", now);
            }, available, connected);
            var mcxKeys = mcxFutures.flush(now, mcxMarket, connected, catalog);
            if (socket != null) {
                var full = new HashSet<>(depth);
                full.addAll(options);
                full.addAll(mcxKeys);
                socket.marketDepth(full);
            }
        } catch (RuntimeException failure) {
            LOG.warn("Upstox derivative stream update failed");
        }
    }

    UpstoxMarketState.QuoteSnapshot stockQuote(Instrument instrument) {
        return state.quotes(List.of(instrument));
    }

    void refreshStockQuote(Instrument instrument) {
        if (!enabled() || !requestsAllowed() || state.hasFreshStream(instrument, clock.instant())) return;
        request("selected equity snapshot", () -> refreshQuotes(List.of(instrument)), false);
    }

    UpstoxMarketState.QuoteSnapshot stockQuotes(List<Instrument> instruments) {
        return state.quotes(instruments);
    }

    synchronized SseEmitter subscribeStock(Instrument instrument) {
        stockViewers.merge(instrument, 1, Integer::sum);
        var released = new java.util.concurrent.atomic.AtomicBoolean();
        return stream.subscribeUpstoxStock(instrument.id(), () -> stockQuote(instrument), () -> {
            if (released.compareAndSet(false, true)) releaseStock(instrument);
        });
    }

    private synchronized void releaseStock(Instrument instrument) {
        if (stockViewers.computeIfPresent(instrument, (key, count) -> count == 1 ? null : count - 1) == null) {
            stockBooks.remove(instrument.id());
            pendingBooks.remove(instrument.id());
        }
    }

    UpstoxStocks.Book stockBook(Instrument instrument) {
        return stockBooks.get(instrument.id());
    }

    void backfillStock(Instrument instrument) {
        if (!enabled() || !requestsAllowed()) return;
        var now = clock.instant();
        var date = UpstoxMarketState.sessionDate(now);
        var quoteSession = state.quoteSession(instrument);
        boolean active = sessionActive(instrument, now);
        var intradaySession = active ? date : quoteSession;
        if (intradaySession != null && intradaySession.equals(date)) {
            request("equity intraday candles", () -> loadIntraday(instrument, intradaySession, 1), false);
        }
        if (requestsAllowed() && needsBackfill(instrument, intradaySession == null ? date : intradaySession, now)) {
            request("equity historical candles", () -> {
                var started = clock.instant();
                mergeCandles(instrument, client.historical(instrument, date), started);
            }, false);
        }
    }

    void cycle() {
        try {
            var now = clock.instant();
            pendingBooks.forEach((id, book) -> {
                if (pendingBooks.remove(id, book)) stream.publishUpstoxStock(id, "depth", book);
            });
            if (!now.isBefore(nextHeartbeat)) {
                publishQuotes();
                if (commodities != null) {
                    commodities.quotes().forEach(quote -> stream.publishUpstox(UpstoxCommodities.STATUS_EVENT, quote));
                }
                nextHeartbeat = now.plusSeconds(15);
            }
            if (!enabled()) return;
            if (mcx != null) refreshMcx(now);
            if (rejected) return;
            if (!streamInstruments.isEmpty()) checkSocket(now);
            synchronized (this) {
                if (socket != null) socket.equityFullMode(stockViewers.keySet().stream()
                        .filter(instrument -> !instrument.minuteCandles()).map(Instrument::instrumentKey)
                        .filter(byKey::containsKey)
                        .collect(Collectors.toUnmodifiableSet()));
            }
            if (!requestsAllowed()) return;
            if (commodities != null) commodities.refresh(now, this::requestsAllowed, this::providerFailure);
            if (!requestsAllowed()) return;

            var snapshotInstruments = new ArrayList<>(configuredSnapshots);
            snapshotInstruments.addAll(mcxSelected);
            if (!snapshotInstruments.isEmpty() && !now.isBefore(nextSeed)) {
                nextSeed = now.plusSeconds(60);
                if (request("quote snapshot", () -> refreshQuotes(snapshotInstruments))) {
                    nextSeed = Instant.MAX;
                    nextQuoteRefresh = clock.instant().plus(fallbackRefreshInterval);
                }
            } else if (!now.isBefore(nextQuoteRefresh)) {
                var poll = snapshotInstruments.stream()
                        .filter(instrument -> instrument.global() || (instrument.contract() != null
                                ? state.market(instrument) != Market.CLOSED || state.quoteSession(instrument) == null
                                : sessionActive(instrument, now)))
                        .filter(instrument -> !state.hasFreshStream(instrument, now)).toList();
                if (!poll.isEmpty()) request("fallback quote snapshot", () -> refreshQuotes(poll));
                nextQuoteRefresh = clock.instant().plus(fallbackRefreshInterval);
            }
            if (!now.isBefore(nextStatus) && requestsAllowed()) {
                nextStatus = now.plusSeconds(60);
                for (String segment : statusSegments) {
                    if (!requestsAllowed()) break;
                    request("exchange status", () -> refreshStatus(segment));
                }
            }
            boolean active = chartInstruments.stream().anyMatch(instrument -> sessionActive(instrument, now));
            if ((active != historyWasActive || !now.isBefore(nextHistory)) && requestsAllowed()) {
                historyWasActive = active;
                nextHistory = now.plusSeconds(active ? 60 : 300);
                for (Instrument instrument : chartInstruments) {
                    if (!requestsAllowed()) break;
                    recover(instrument, now);
                }
            }
            if (!now.isBefore(nextSparkline) && requestsAllowed()) {
                nextSparkline = now.plus(fallbackRefreshInterval);
                for (Instrument instrument : sparklineInstruments) {
                    if (!requestsAllowed()) break;
                    refreshSparkline(instrument, now);
                }
            }
            if (!mcxSelected.isEmpty() && !now.isBefore(nextMcxSparkline) && requestsAllowed()) {
                boolean mcxOpen = state.market(mcxSelected.getFirst()) != Market.CLOSED;
                nextMcxSparkline = now.plus(mcxOpen ? fallbackRefreshInterval : Duration.ofMinutes(5));
                for (var instrument : mcxSelected) {
                    if (!requestsAllowed()) break;
                    if (state.needsMcxPreviousClose(instrument)) {
                        request("MCX previous session close", () -> loadMcxPreviousClose(instrument), false);
                    }
                    if (!requestsAllowed()) break;
                    loadMcxSparkline(instrument, mcxOpen);
                    var session = state.quoteSession(instrument);
                    if (!mcxOpen && session != null && !session.equals(state.candles(instrument).session())) {
                        nextMcxSparkline = now.plus(fallbackRefreshInterval);
                    }
                }
            }
        } catch (RuntimeException unexpected) {
            LOG.warn("Upstox market-data cycle failed");
        }
    }

    private void setSubscriptions(List<Instrument> subscribed) {
        streamInstruments = List.copyOf(subscribed);
        byKey = streamInstruments.stream()
                .collect(Collectors.toUnmodifiableMap(Instrument::instrumentKey, Function.identity()));
    }

    private void refreshMcx(Instant now) {
        if (!now.isBefore(nextMcxMaster) && requestsAllowed()) {
            nextMcxMaster = now.plusSeconds(60);
            if (request("MCX instrument master", () -> mcxCatalog = client.mcxInstruments(), false)) {
                mcxMasterLoaded = true;
                nextMcxMaster = now.plus(Duration.ofHours(1));
                if (expiryIngestion != null) {
                    expiryIngestion.apply(MarketEventExpiryIngestion.Exchange.MCX, mcxCatalog.stream()
                        .filter(instrument -> isOverviewMcx(instrument.id())).map(instrument -> new MarketEventExpiryIngestion.Contract(
                        instrument.instrumentKey(), instrument.contract().symbol(), instrument.id().toUpperCase(Locale.ROOT),
                        instrument.contract().expiry(), null)).toList(), now);
                }
            } else if (expiryIngestion != null) {
                expiryIngestion.failed(MarketEventExpiryIngestion.Exchange.MCX, now);
            }
        }
        var today = UpstoxMarketState.sessionDate(now);
        if (!now.isBefore(nextMcxCalendar) && requestsAllowed()) {
            nextMcxCalendar = now.plusSeconds(60);
            mcxCalendar.keySet().removeIf(date -> date.isBefore(today.minusDays(14)));
            int remaining = mcx.rollTradingDays();
            for (var date = today; !date.isAfter(today.plusDays(14)) && requestsAllowed(); date = date.plusDays(1)) {
                var day = date;
                if (!mcxCalendar.containsKey(day) && !request("MCX trading calendar",
                        () -> mcxCalendar.put(day, client.mcxSessions(day)), false)) break;
                if (!day.equals(today) && !mcxCalendar.get(day).isEmpty()) remaining--;
                if (remaining == 0) break;
            }
        }

        var windows = mcxCalendar.get(today);
        boolean closed = windows != null && windows.stream().noneMatch(window -> window.contains(now));
        var normalClose = ZoneId.of("America/New_York").getRules().isDaylightSavings(now)
                ? LocalTime.of(23, 30) : LocalTime.of(23, 55);
        boolean expirySessionEnded = windows != null ? windows.stream().noneMatch(window -> now.isBefore(window.end()))
                : !now.atZone(IST).toLocalTime().isBefore(normalClose);
        var rollThrough = UpstoxMcxContracts.rollThrough(today, mcx.rollTradingDays(), mcxCalendar);
        var selected = UpstoxMcxContracts.select(mcxCatalog, today, rollThrough, expirySessionEnded);
        var eligible = UpstoxMcxContracts.eligible(mcxCatalog, today, expirySessionEnded);
        if (!mcxFuturesCatalog.contracts().equals(eligible)) {
            mcxHistories.keySet().removeIf(key -> !eligible.contains(key.instrument()));
        }
        mcxFuturesCatalog = new McxCatalog(eligible, selected);
        var overview = new HashMap<>(selected);
        overview.keySet().removeIf(id -> !isOverviewMcx(id));
        updateMcxSelection(overview, closed, now);
    }

    private static boolean isOverviewMcx(String id) {
        return java.util.Arrays.stream(UpstoxMcxContracts.Product.values())
                .anyMatch(product -> product.overviewMetal() && product.id.equals(id));
    }

    private synchronized void updateMcxSelection(Map<String, Instrument> selected, boolean closed, Instant now) {
        boolean changed = state.mcxScheduledClosed(closed);
        if (changed) {
            nextStatus = Instant.EPOCH;
            if (closed) nextSeed = Instant.EPOCH;
            nextMcxSparkline = Instant.EPOCH;
        }
        if (state.selectMcx(selected)) {
            var next = java.util.Arrays.stream(UpstoxMcxContracts.Product.values()).map(metal -> selected.get(metal.id))
                    .filter(java.util.Objects::nonNull).toList();
            if (!mcxSelected.equals(next)) {
                mcxSelected = next;
                var subscribed = new ArrayList<>(configuredStreams);
                subscribed.addAll(next);
                setSubscriptions(subscribed);
                if (socket != null) {
                    closeSocket();
                    state.connection(Connection.RECONNECTING);
                    nextConnect = now;
                }
                nextSeed = Instant.EPOCH;
                nextMcxSparkline = Instant.EPOCH;
            }
            changed = true;
        }
        if (changed) publishQuotes();
    }

    private void loadMcxPreviousClose(Instrument instrument) throws IOException, InterruptedException {
        var session = state.quoteSession(instrument);
        for (var day = session.minusDays(1); !day.isBefore(session.minusDays(7)); day = day.minusDays(1)) {
            var windows = mcxCalendar.get(day);
            if (windows == null) {
                windows = client.mcxSessions(day);
                mcxCalendar.put(day, windows);
            }
            if (windows.isEmpty()) continue;
            if (state.mcxPreviousClose(instrument, session, client.mcxPreviousClose(instrument, day))) {
                stream.publishUpstox("quote-update", state.quotes(List.of(instrument)));
            }
            return;
        }
    }

    private void loadMcxSparkline(Instrument instrument, boolean active) {
        var started = clock.instant();
        var session = state.quoteSession(instrument);
        var today = UpstoxMarketState.sessionDate(started);
        var cached = state.candles(instrument);
        boolean needsHistory = cached.candles().isEmpty() || session != null && session.isAfter(cached.session());
        if (!active && !needsHistory) return;
        var target = active || session == null ? today : session;
        request("MCX intraday sparkline", () -> mergeMcxSparkline(instrument, client.intraday(instrument, target), started), false);
        if (needsHistory && !target.equals(state.candles(instrument).session()) && requestsAllowed()
                && !Thread.currentThread().isInterrupted()) {
            request("MCX historical sparkline", () -> mergeMcxSparkline(instrument, client.historical(instrument, target), started), false);
        }
    }

    private void mergeMcxSparkline(Instrument instrument, List<Bar> bars, Instant started) {
        if (bars.stream().map(Bar::start).distinct().limit(2).count() < 2) return;
        var update = state.merge(instrument, bars, started, true);
        if (!update.candles().isEmpty()) stream.publishUpstox("quote-update", state.quotes(List.of(instrument)));
    }

    void checkpointCandles() {
        try {
            var tracked = new ArrayList<>(checkpointInstruments);
            mcxSelected.stream().filter(i -> i.id().equals("gold") || i.id().equals("silver")).forEach(tracked::add);
            var keys = tracked.stream().map(Instrument::cacheKey).collect(Collectors.toSet());
            restored.retainAll(keys);
            saved.keySet().retainAll(keys);
            for (var instrument : tracked) {
                var key = instrument.cacheKey();
                if (!restored.contains(key)) {
                    var stored = candleStore.load(instrument, UpstoxMarketState.sessionDate(clock.instant()));
                    if (stored != null) {
                        saved.put(key, stored);
                        var update = state.restore(instrument, stored, clock.instant());
                        if (update != null && instrument.minuteCandles()) publishCandles(update);
                    }
                    restored.add(key);
                }
                var chart = state.candles(instrument);
                if (chart.candles().size() >= 2 && !chart.equals(saved.get(key))) {
                    candleStore.save(instrument, chart);
                    saved.put(key, chart);
                }
            }
            if (!candleIndexesReady) {
                candleStore.ensureIndexes();
                candleIndexesReady = true;
            }
        } catch (RuntimeException failure) {
            LOG.warn("Upstox candle checkpoint failed");
        }
    }

    boolean sessionActive(Instrument instrument, Instant now) {
        var market = state.market(instrument);
        if (market != Market.UNKNOWN) return market == Market.OPEN;
        var local = now.atZone(IST);
        return local.getDayOfWeek().getValue() <= 5
                && !local.toLocalTime().isBefore(LocalTime.of(9, 15))
                && local.toLocalTime().isBefore(LocalTime.of(15, 30));
    }

    private void checkSocket(Instant now) {
        UpstoxSocket attempt;
        synchronized (this) {
            if (socket != null && socket.healthy()) return;
            if (socket != null) {
                if (connectedSince != null && !now.isBefore(connectedSince.plusSeconds(30))) connectDelay = 2;
                closeSocket();
                scheduleRetry(now);
            }
            if (now.isBefore(nextConnect) || !requestsAllowed()) return;
            attempt = new UpstoxSocket(streamInstruments, this::frame, telemetry.upstox);
            socket = attempt;
        }
        if (request("feed connection", () -> client.connect(attempt))) {
            if (seedOnReconnect) nextSeed = Instant.EPOCH;
            if (seedOnReconnect && commodities != null) commodities.reconnect();
            seedOnReconnect = true;
            nextStatus = Instant.EPOCH;
            nextHistory = Instant.EPOCH;
        } else {
            telemetry.upstox.error();
            closeSocket();
            if (!rejected) scheduleRetry(clock.instant());
        }
    }

    private synchronized void scheduleRetry(Instant now) {
        nextConnect = now.plusSeconds(connectDelay);
        connectDelay = Math.min(60, connectDelay * 2);
        if (state.connection(Connection.RECONNECTING)) publishQuotes();
    }

    private void refreshQuotes(List<Instrument> selected) throws IOException, InterruptedException {
        var started = clock.instant();
        LOG.debug("Upstox REST requested keys={}", selected.stream().map(Instrument::instrumentKey).toList());
        var data = client.quotes(selected);
        var changed = new ArrayList<Instrument>();
        var missing = new ArrayList<String>();
        var unusable = new ArrayList<String>();
        for (Instrument instrument : selected) {
            var price = UpstoxClient.quote(data, instrument, started);
            if (price == null) {
                var failures = UpstoxClient.quoteRow(data, instrument).isMissingNode() ? missing : unusable;
                failures.add(instrument.instrumentKey());
                continue;
            }
            LOG.debug("Upstox REST quote {} source time={}", instrument.instrumentKey(), price.time());
            if (state.price(instrument, price)) changed.add(instrument);
        }
        LOG.debug("Upstox REST returned keys={}, missing={}, unusable={}", data.propertyNames(), missing, unusable);
        if (!changed.isEmpty()) publishQuoteUpdates(changed);
    }

    private void refreshStatus(String segment) throws IOException, InterruptedException {
        var started = clock.instant();
        var status = client.market(segment.substring(0, segment.indexOf('_')));
        if (status == Market.UNKNOWN) return;
        var changed = state.session(segment, status, started);
        if ("NSE_INDEX".equals(segment)) {
            if (changed) nextHistory = Instant.EPOCH;
        }
        changed |= state.session(segment.replace("_INDEX", "_EQ"), status, started);
        if (changed) publishQuotes();
    }

    private void recover(Instrument instrument, Instant now) {
        var today = now.atZone(IST).toLocalDate();
        boolean active = sessionActive(instrument, now);
        var quoteSession = state.quoteSession(instrument);
        if (active) {
            request("intraday candles", () -> loadIntraday(instrument, today, 1));
        }
        if (requestsAllowed() && (!active || needsBackfill(instrument, today, now))) {
            request("historical candles", () -> {
                var started = clock.instant();
                mergeCandles(instrument, client.historical(instrument, today), started);
            });
        }
        // The historical archive can lag after close. The intraday endpoint can still have
        // the latest quote's session, but a lone end-of-day bar cannot select it.
        if (!active && quoteSession != null && !quoteSession.isAfter(today) && requestsAllowed()
                && needsBackfill(instrument, quoteSession, now)) {
            request("completed intraday candles", () -> loadIntraday(instrument, quoteSession, 2));
        }
        var chart = state.candles(instrument.id());
        if (chart.session() != null && chart.previousClose() == null && requestsAllowed()) {
            request("chart previous close", () -> {
                var updated = state.previousClose(instrument, chart.session(), client.previousClose(instrument, chart.session()));
                if (updated != null) publishCandles(updated);
            });
        }
    }

    private boolean needsBackfill(Instrument instrument, LocalDate session, Instant now) {
        var chart = state.candles(instrument.id());
        if (!session.equals(chart.session()) || chart.candles().size() < 2) return true;
        long span = (chart.lastCandleStart() - chart.firstCandleStart()) / 60_000 + 1;
        if (chart.candles().size() < span) return true;
        var start = session.atTime(9, 15).atZone(IST).toInstant().toEpochMilli();
        var close = session.atTime(15, 30).atZone(IST).toInstant().toEpochMilli();
        long expected = Math.min(now.toEpochMilli(), close);
        return chart.firstCandleStart() > start || chart.lastCandleStart() < expected - 120_000
                || chart.candles().stream().anyMatch(bar -> bar.provisional() && bar.start() <= expected - 120_000);
    }

    private void refreshSparkline(Instrument instrument, Instant now) {
        var today = UpstoxMarketState.sessionDate(now);
        request("intraday sparkline", () -> loadIntraday(instrument, today, 2), false);
        var cached = state.candles(instrument);
        var quoteSession = state.quoteSession(instrument);
        if (requestsAllowed() && (cached.session() == null || quoteSession != null
                && !quoteSession.isAfter(today) && quoteSession.isAfter(cached.session()))) {
            request("historical sparkline", () -> {
                var started = clock.instant();
                mergeCandles(instrument, client.historical(instrument, today), started);
            }, false);
        }
    }

    private void loadIntraday(Instrument instrument, LocalDate session, int minimumBars) throws IOException, InterruptedException {
        var started = clock.instant();
        var bars = client.intraday(instrument, session);
        if (bars.stream().map(Bar::start).distinct().limit(minimumBars).count() == minimumBars) {
            mergeCandles(instrument, bars, started);
        }
    }

    private void mergeCandles(Instrument instrument, List<Bar> bars, Instant started) {
        var update = telemetry.flow("market.candle.generate").observe(() -> state.merge(instrument, bars, started, true));
        var cached = state.candles(instrument.id());
        LOG.debug("Upstox candles {}: session={}, received={}, cached={}, SSE={}",
                instrument.id(), cached.session(), bars.size(), cached.candles().size(), update.candles().size());
        publishCandles(update);
    }

    private synchronized void frame(UpstoxSocket source, FeedResponse frame) {
        if (socket != source || rejected) return;
        boolean statusChanged = state.connection(Connection.CONNECTED);
        if (statusChanged) {
            connectedSince = clock.instant();
            if (commodities != null) commodities.socketConnected(true);
            LOG.info("Upstox market-data feed connected for {} instruments", streamInstruments.size());
        }
        var priceChanges = new ArrayList<Instrument>();
        Instant observedAt = frame.getCurrentTs() > 0 ? Instant.ofEpochMilli(frame.getCurrentTs()) : clock.instant();
        if (frame.hasMarketInfo()) {
            for (var entry : frame.getMarketInfo().getSegmentStatusMap().entrySet()) {
                if (entry.getValue() == com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketStatus.UNRECOGNIZED) continue;
                var market = switch (entry.getValue().name()) {
                    case "NORMAL_OPEN" -> Market.OPEN;
                    case "PRE_OPEN_START", "PRE_OPEN_END" -> Market.PRE_OPEN;
                    default -> Market.CLOSED;
                };
                if (commodities != null && "GLOBAL_INDICATOR".equals(entry.getKey())) commodities.feedMarket(market, observedAt);
                statusChanged |= state.session(entry.getKey(), market, observedAt);
            }
        }
        var receivedAt = clock.instant();
        for (var entry : frame.getFeedsMap().entrySet()) {
            var feed = entry.getValue();
            var full = feed.getFullFeed();
            var tick = feed.hasLtpc() ? feed.getLtpc() : full.hasIndexFF()
                    ? full.getIndexFF().getLtpc() : full.getMarketFF().getLtpc();
            if (frame.getType() == Type.live_feed) {
                var marketFeed = full.getMarketFF();
                optionStream.tick(entry.getKey(), tick, marketFeed.hasOi() ? marketFeed.getOi() : null,
                        observedAt, receivedAt);
            }
            if (frame.getCurrentTs() > 0 && full.hasMarketFF()) depthStream.tick(entry.getKey(), full.getMarketFF(), observedAt, receivedAt,
                    frame.getType() == Type.live_feed);
            if (full.hasMarketFF() && entry.getKey().startsWith("MCX_FO|")) {
                var catalog = mcxFuturesCatalog.contracts();
                if (!catalog.isEmpty()) {
                    mcxFutures.tick(entry.getKey(), full.getMarketFF(), observedAt, receivedAt, state.market(catalog.getFirst()),
                            mcxCalendar.get(UpstoxMarketState.sessionDate(receivedAt)));
                }
            }
            var instrument = byKey.get(entry.getKey());
            if (instrument == null) continue;
            var last = decimal(tick.getLtp());
            if (last != null && tick.getLtt() > 0) {
                var time = Instant.ofEpochMilli(tick.getLtt());
                if (instrument.contract() != null && time.isAfter(clock.instant().plusSeconds(60))) continue;
                if (commodities != null && commodities.feed(instrument, last, decimal(tick.getCp()), time, clock.instant())) continue;
                boolean live = frame.getType() == Type.live_feed;
                if (live && "nifty-50".equals(instrument.id()) && instrument.segment().equals("NSE_INDEX")) {
                    marketWars.accept(new MarketWarsTick(time, receivedAt, last));
                }
                long started = live ? telemetry.upstox.begin(time) : 0;
                boolean changed = state.price(instrument, new Price(last, decimal(tick.getCp()), time, observedAt, live),
                        live ? telemetry.upstox : null);
                if (live) {
                    telemetry.benchmark(instrument.id());
                    telemetry.upstox.finish(started, changed);
                }
                if (changed) {
                    LOG.debug("Upstox feed quote {} source time={}", instrument.instrumentKey(), time);
                    priceChanges.add(instrument);
                }
            }
            boolean watchedStock = stockViewers.containsKey(instrument);
            if (watchedStock && full.hasMarketFF() && observedAt.isBefore(clock.instant().plusSeconds(20))) {
                var book = UpstoxStocks.streamBook(instrument, full.getMarketFF(), observedAt,
                        frame.getType() == Type.live_feed);
                if (book != null) {
                    var previous = stockBooks.get(instrument.id());
                    if (previous == null || book.timestamp() >= previous.timestamp()) {
                        stockBooks.put(instrument.id(), book);
                        pendingBooks.put(instrument.id(), book);
                    }
                }
            }
            boolean liveNifty = instrument.minuteCandles() && "nifty-50".equals(instrument.id())
                    && frame.getType() == Type.live_feed;
            if ((instrument.minuteCandles() || watchedStock) && (feed.hasFullFeed() || liveNifty)
                    && sessionActive(instrument, observedAt)) {
                var ohlc = full.hasIndexFF() ? full.getIndexFF().getMarketOHLC() : full.getMarketFF().getMarketOHLC();
                var bars = ohlc.getOhlcList().stream().filter(row -> "I1".equals(row.getInterval()))
                        .map(row -> new Bar(row.getTs(), decimal(row.getOpen()), decimal(row.getHigh()),
                                decimal(row.getLow()), decimal(row.getClose()),
                                row.hasVol() ? UpstoxClient.candleVolume(instrument, row.getVol()) : null))
                        .filter(UpstoxMarketState::validBar)
                        .filter(bar -> UpstoxMarketState.sessionDate(Instant.ofEpochMilli(bar.start()))
                                .equals(UpstoxMarketState.sessionDate(observedAt))).toList();
                if (liveNifty) publishCandles(state.mergeNiftyFeed(instrument, bars, observedAt));
                else if (!bars.isEmpty()) publishCandles(state.merge(instrument, bars, observedAt, false));
            }
        }
        if (statusChanged) publishQuotes();
        else if (!priceChanges.isEmpty()) publishQuoteUpdates(priceChanges);
    }

    private static BigDecimal decimal(double number) {
        return Double.isFinite(number) && number > 0 ? BigDecimal.valueOf(number) : null;
    }

    boolean requestsAllowed() {
        return !rejected && !clock.instant().isBefore(rateLimitedUntil) && !Thread.currentThread().isInterrupted();
    }

    private boolean request(String operation, ProviderCall call) {
        return request(operation, call, true);
    }

    private boolean request(String operation, ProviderCall call, boolean rejectForbidden) {
        try {
            call.run();
            return true;
        } catch (UpstoxClient.ProviderResponse response) {
            if (rejectForbidden || response.status != 403) providerFailure(response);
            LOG.warn("Upstox {} returned HTTP {}", operation, response.status);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException | RuntimeException error) {
            // HTTP and socket exceptions can include the upstream address or response body.
            LOG.warn("Upstox {} failed", operation);
        }
        return false;
    }

    synchronized void providerFailure(UpstoxClient.ProviderResponse response) {
        if (response.status == 401 || response.status == 403) {
            rejected = true;
            closeSocket();
            if (commodities != null) commodities.authorizationRequired();
            if (state.connection(Connection.UNAVAILABLE)) publishQuotes();
        } else if (response.status == 429) {
            var retryAt = clock.instant().plusSeconds(Math.max(60, response.retryAfter));
            if (retryAt.isAfter(rateLimitedUntil)) rateLimitedUntil = retryAt;
            if (commodities != null) commodities.rateLimited();
        }
    }

    private void publishQuotes() {
        stream.publishUpstox("quotes", state.quotes());
        stockViewers.keySet().forEach(instrument ->
                stream.publishUpstoxStock(instrument.id(), "quotes", stockQuote(instrument)));
    }

    private void publishQuoteUpdates(List<Instrument> changed) {
        stream.publishUpstox("quote-update", state.quotes(changed));
        changed.stream().filter(stockViewers::containsKey).forEach(instrument ->
                stream.publishUpstoxStock(instrument.id(), "quote-update", stockQuote(instrument)));
    }

    private void publishCandles(UpstoxMarketState.CandleSnapshot candles) {
        if (candles.candles().isEmpty()) return;
        if (instruments.stream().anyMatch(instrument -> instrument.id().equals(candles.instrumentId())
                && UpstoxStocks.isEquity(instrument))) {
            stream.publishUpstoxStock(candles.instrumentId(), "candles", candles);
        } else {
            stream.publishUpstox("candles", candles);
        }
    }

    private synchronized void closeSocket() {
        if (socket != null) {
            socket.abort();
            socket = null;
            connectedSince = null;
            optionStream.disconnected();
            if (commodities != null) commodities.socketConnected(false);
        }
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
        closeSocket();
    }

    @FunctionalInterface
    private interface ProviderCall {
        void run() throws IOException, InterruptedException;
    }
}
