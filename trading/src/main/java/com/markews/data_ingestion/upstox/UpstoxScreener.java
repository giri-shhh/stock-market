package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.upstox.UpstoxClient.positive;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class UpstoxScreener {
    private static final Logger LOG = LoggerFactory.getLogger(UpstoxScreener.class);
    private static final Duration REFRESH = Duration.ofSeconds(25);
    private static final Duration RETENTION = REFRESH.multipliedBy(4);
    private static final MathContext PRECISION = MathContext.DECIMAL64;
    private static final BigDecimal NEAR_EXTREME = BigDecimal.valueOf(2);
    private static final int BASELINE_SESSIONS = 20;
    // Keep the encoded equity keys and request path below 8 KiB.
    private static final int BATCH_SIZE = 300;
    private final ExecutorService quoteWorkers = Executors.newFixedThreadPool(4,
            Thread.ofPlatform().name("screener-quotes-", 0).factory());
    private final ExecutorService loaders = Executors.newVirtualThreadPerTaskExecutor();
    private final Map<Universe, Snapshot> snapshots = new EnumMap<>(Universe.class);
    private static final String UNCLASSIFIED = "Unclassified";
    private static final Comparator<Row> STOCK_ORDER =
            Comparator.comparing((Row row) -> row.stock().symbol()).thenComparing(row -> row.stock().id());
    private final UpstoxStocks stocks;
    private final UpstoxMarkets market;
    private final UpstoxIndices indices;
    private final UpstoxClient client;
    private final UpstoxScreenerHistory history;
    private final UpstoxIndices.Cache<List<String>, Map<String, CashQuote>> batches = new UpstoxIndices.Cache<>();
    private final Map<String, SessionRanges> ranges = new ConcurrentHashMap<>();

    UpstoxScreener(UpstoxStocks stocks, UpstoxMarkets market, UpstoxIndices indices, UpstoxClient client,
                   UpstoxScreenerHistory history) {
        this.stocks = stocks;
        this.market = market;
        this.indices = indices;
        this.client = client;
        this.history = history;
    }

    @PreDestroy
    void close() {
        loaders.close();
        quoteWorkers.close();
    }

    Page screen(Query query) {
        return screen(query, Instant.now());
    }

    Page screen(Query query, Instant now) {
        var batch = batch(query.universe(), now);
        return page(query, batch.rows(), batch.fifty(), batch.broad(), batch.date(), batch.refreshing());
    }

    record Batch(List<Row> rows, boolean fifty, boolean broad, LocalDate date, boolean refreshing) {}

    Batch batch(Universe universe, Instant now) {
        var snapshot = snapshot(universe, now);
        var data = snapshot.data();
        if (data == null || !now.isBefore(data.completedAt().plus(RETENTION))) {
            if (!snapshot.refreshing()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
            return new Batch(List.of(), false, false, null, true);
        }
        var sessions = history.snapshot(now);
        var cached = market.stockQuotes(data.listings().stream().map(UpstoxStocks.ScreenListing::instrument).toList());
        var quotes = cached.quotes().stream().collect(Collectors.toMap(UpstoxMarketState.Quote::instrumentKey, Function.identity()));
        var cutoff = now.minus(RETENTION);
        var rows = data.listings().stream().map(listing -> {
            var key = listing.instrument().instrumentKey();
            var rest = data.quotes().get(key);
            if (rest != null && rest.price().observedAt().isBefore(cutoff)) rest = null;
            return row(listing, quotes.get(key), rest, sessions, ranges.get(key), now,
                    data.marketCaps().value(listing.listing()));
        }).toList();
        return new Batch(rows, data.fifty(), data.broad(), data.marketCaps().date(), snapshot.refreshing());
    }

    // Only the three universe keys can start loaders. Filters, pages and previews share their snapshot.
    private synchronized Snapshot snapshot(Universe universe, Instant now) {
        var current = snapshots.get(universe);
        if (current != null && (current.refreshing() || now.isBefore(current.retryAt()))) return current;
        var previous = current == null ? null : current.data();
        var pending = new Snapshot(previous, true, Instant.EPOCH);
        snapshots.put(universe, pending);
        TraceTasks.execute(loaders, () -> {
            Snapshot next;
            try {
                var data = loadUniverse(universe);
                next = new Snapshot(data, false, data.completedAt().plus(REFRESH));
            } catch (RuntimeException failure) {
                LOG.warn("Screener refresh failed for {}", universe, failure);
                next = new Snapshot(previous, false, Instant.now().plusSeconds(20));
            }
            synchronized (this) {
                snapshots.put(universe, next);
            }
        });
        return pending;
    }

    private UniverseData loadUniverse(Universe universe) {
        var directory = stocks.screenDirectory();
        var list = directory.all().stream().filter(row -> switch (universe) {
            case ALL -> true;
            case NIFTY50 -> directory.nifty50().contains(row.instrument().instrumentKey());
            case NIFTY500 -> directory.nifty500().contains(row.instrument().instrumentKey());
        }).toList();
        var now = Instant.now();
        history.snapshot(now);
        var instruments = list.stream().filter(row -> "SUPPORTED".equals(row.listing().status()))
                .map(UpstoxStocks.ScreenListing::instrument).toList();
        var pending = new ArrayList<CompletableFuture<Map<String, CashQuote>>>();
        for (int offset = 0; offset < instruments.size(); offset += BATCH_SIZE) {
            var chunk = instruments.subList(offset, Math.min(offset + BATCH_SIZE, instruments.size()));
            var keys = chunk.stream().map(UpstoxWatchlist.Instrument::instrumentKey).toList();
            pending.add(CompletableFuture.supplyAsync(() ->
                    indices.provider(batches, keys, REFRESH, Map.of(), () -> load(chunk)), TraceTasks.propagating(quoteWorkers)));
        }
        var marketCaps = history.marketCaps(now);
        var quoteDetails = new LinkedHashMap<String, CashQuote>();
        for (var batch : pending) quoteDetails.putAll(batch.join());
        return new UniverseData(list, !directory.nifty50().isEmpty(), !directory.nifty500().isEmpty(),
                Map.copyOf(quoteDetails), marketCaps, Instant.now());
    }

    private record UniverseData(List<UpstoxStocks.ScreenListing> listings, boolean fifty, boolean broad,
                                Map<String, CashQuote> quotes, UpstoxScreenerHistory.MarketCaps marketCaps,
                                Instant completedAt) {}
    private record Snapshot(UniverseData data, boolean refreshing, Instant retryAt) {}

    private Map<String, CashQuote> load(List<UpstoxWatchlist.Instrument> instruments)
            throws IOException, InterruptedException {
        var data = client.quotes(instruments);
        var now = Instant.now();
        var quotes = new LinkedHashMap<String, CashQuote>();
        for (var instrument : instruments) {
            var price = UpstoxClient.quote(data, instrument, now);
            if (price == null || price.time().isAfter(now.plusSeconds(20))) continue;
            var raw = UpstoxClient.quoteRow(data, instrument);
            var stats = UpstoxStocks.parseStats(raw, now);
            var average = positive(raw.path("average_price"));
            var amount = average == null || stats.volume() == null ? null : average.multiply(BigDecimal.valueOf(stats.volume()));
            var session = sessionDate(price.time());
            var key = instrument.instrumentKey();
            if (stats.yearLow() != null && stats.yearHigh() != null && stats.yearLow().compareTo(stats.yearHigh()) <= 0) {
                var range = new ObservedRange(session, stats.yearLow(), stats.yearHigh());
                ranges.compute(key, (ignored, previous) -> observe(previous, range));
            }
            quotes.put(key, new CashQuote(price, stats, amount));
        }
        if (quotes.isEmpty()) throw new IOException("No usable Upstox equity quotes");
        return Map.copyOf(quotes);
    }

    static SessionRanges observe(SessionRanges ranges, ObservedRange observed) {
        if (ranges == null) return new SessionRanges(observed, null);
        if (observed.session().isBefore(ranges.current().session())) return ranges;
        return new SessionRanges(observed, observed.session().equals(ranges.current().session()) ? ranges.prior() : ranges.current());
    }

    static Row row(UpstoxStocks.ScreenListing listing, UpstoxMarketState.Quote cached, CashQuote rest,
                   List<UpstoxScreenerHistory.Session> sessions, SessionRanges ranges, Instant now,
                   BigDecimal marketCap) {
        var key = listing.instrument().instrumentKey();
        var snapshot = rest == null ? null : rest.price();
        boolean useCache = cached != null && cached.value() != null && cached.timestamp() != null
                && (snapshot == null || cached.timestamp() >= snapshot.time().toEpochMilli());
        var last = useCache ? cached.value() : snapshot == null ? null : snapshot.last();
        var time = useCache ? cached.timestamp() : snapshot == null ? null : Long.valueOf(snapshot.time().toEpochMilli());
        var date = time == null ? null : sessionDate(Instant.ofEpochMilli(time));
        var change = useCache ? cached.sessionChangePercent()
                : snapshot == null || snapshot.previousClose() == null ? null
                : percent(snapshot.last().subtract(snapshot.previousClose()), snapshot.previousClose());
        var state = cached == null ? UpstoxMarketState.Market.UNKNOWN : cached.marketState();
        boolean outdatedSession = date != null && key.startsWith("NSE_EQ|") && !sessions.isEmpty()
                && date.isBefore(sessions.getLast().date());
        boolean stale = time != null && (outdatedSession || state != UpstoxMarketState.Market.CLOSED
                && (now.toEpochMilli() - time >= listing.instrument().quoteFreshness().toMillis() || time > now.toEpochMilli() + 5000));
        var stats = rest != null && date != null && date.equals(sessionDate(rest.price().time())) ? rest.stats() : null;
        var volume = stats == null ? null : stats.volume();
        var low = stats == null ? null : stats.yearLow();
        var high = stats == null ? null : stats.yearHigh();
        if (low != null && high != null && low.compareTo(high) > 0) {
            low = null;
            high = null;
        }
        var priorSessions = sessions.stream().filter(session -> date != null && session.date().isBefore(date)).toList();
        var previousSession = priorSessions.isEmpty() ? null : priorSessions.getLast().date();
        var previousClose = useCache ? cached.previousClose() : snapshot == null ? null : snapshot.previousClose();
        var archived = priorSessions.isEmpty() ? null : priorSessions.getLast().equities().get(key);
        boolean baselineAligned = archived != null && previousClose != null && archived.price().compareTo(previousClose) == 0
                && !previousSession.isBefore(date.minusDays(7));
        var average = baselineAligned ? averageVolume(priorSessions, key) : null;
        var relative = average == null || volume == null ? null : BigDecimal.valueOf(volume).divide(average, PRECISION);
        var closes = sessions.subList(Math.max(0, sessions.size() - 5), sessions.size()).stream()
                .filter(session -> session.equities().containsKey(key))
                .map(session -> new Point(session.date(), session.equities().get(key).price())).toList();
        var dayLow = stats == null ? null : stats.low();
        var dayHigh = stats == null ? null : stats.high();
        var prior = baselineAligned && ranges != null && date.equals(ranges.current().session())
                && ranges.prior() != null && ranges.prior().session().equals(previousSession)
                && state != UpstoxMarketState.Market.PRE_OPEN && !stale ? ranges.prior() : null;
        var highDistance = distance(last, high);
        var lowDistance = distance(last, low);
        return new Row(listing.listing(), key.substring(key.indexOf('|') + 1), listing.sector(), null, null, marketCap, last, change, volume,
                stats == null ? null : rest.tradedValue(), low, high, dayLow, dayHigh,
                highDistance, lowDistance, extreme(highDistance, high, dayHigh, prior == null ? null : prior.high().max(archived.high()), true),
                extreme(lowDistance, low, dayLow, prior == null ? null : prior.low().min(archived.low()), false),
                average, relative, closes, time, state, stale);
    }

    static Row row(UpstoxStocks.ScreenListing listing, UpstoxMarketState.Quote cached, CashQuote rest,
                   List<UpstoxScreenerHistory.Session> sessions, SessionRanges ranges, Instant now) {
        return row(listing, cached, rest, sessions, ranges, now, null);
    }

    private static BigDecimal averageVolume(List<UpstoxScreenerHistory.Session> sessions, String key) {
        if (sessions.size() < BASELINE_SESSIONS) return null;
        var values = sessions.subList(sessions.size() - BASELINE_SESSIONS, sessions.size()).stream()
                .map(session -> session.equities().get(key)).toList();
        if (values.stream().anyMatch(Objects::isNull)) return null;
        var total = values.stream().map(value -> BigDecimal.valueOf(value.volume())).reduce(BigDecimal.ZERO, BigDecimal::add);
        return total.signum() == 0 ? null : total.divide(BigDecimal.valueOf(BASELINE_SESSIONS), PRECISION);
    }

    private static BigDecimal percent(BigDecimal difference, BigDecimal reference) {
        return difference.movePointRight(2).divide(reference, PRECISION);
    }

    private static BigDecimal distance(BigDecimal last, BigDecimal extreme) {
        return last == null || extreme == null ? null : percent(last.subtract(extreme).abs(), extreme);
    }

    private static String extreme(BigDecimal distance, BigDecimal level, BigDecimal day, BigDecimal prior, boolean high) {
        if (distance == null) return null;
        if (day != null && prior != null && day.compareTo(level) == 0
                && Integer.signum(day.compareTo(prior)) == (high ? 1 : -1)) return "NEW";
        if (distance.signum() == 0) return "AT";
        return distance.compareTo(NEAR_EXTREME) <= 0 ? "NEAR" : null;
    }

    static Page page(Query query, List<Row> universe, boolean fifty, boolean broad, LocalDate marketCapDate,
                     boolean refreshing) {
        var activeSort = universe.stream().anyMatch(row -> row.tradedValue() != null) ? Sort.VALUE : Sort.VOLUME;
        var defaultSort = switch (query.scan()) {
            case ALL -> Sort.STOCK;
            case GAINERS, LOSERS -> Sort.CHANGE;
            case HIGH -> Sort.HIGH;
            case LOW -> Sort.LOW;
            case ACTIVE -> activeSort;
            case BREAKOUT -> Sort.RELATIVE;
        };
        var sort = query.sort() == null ? defaultSort : query.sort();
        var direction = query.direction() != null ? query.direction() : switch (query.scan()) {
            case GAINERS, ACTIVE, BREAKOUT -> Direction.DESC;
            default -> Direction.ASC;
        };
        var order = comparator(sort, direction);
        var matching = universe.stream().filter(query::matches).sorted(order).toList();
        Map<String, Integer> counts = new LinkedHashMap<>();
        if (query.group() != Group.NONE) {
            matching = matching.stream().sorted(Comparator.comparing(query.group()::name,
                    Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER))).toList();
            matching.forEach(row -> counts.merge(groupName(query.group(), row), 1, Integer::sum));
        }
        var start = Math.min(query.page() * query.size(), matching.size());
        var end = Math.min(start + query.size(), matching.size());
        var supported = java.util.Arrays.stream(Sort.values())
                .filter(field -> field == Sort.STOCK || universe.stream().anyMatch(row -> field.metric.apply(row) != null))
                .toList();
        var sectors = universe.stream().map(Row::sector).filter(Objects::nonNull).distinct().sorted().toList();
        var buckets = universe.stream().map(Row::capBucket).filter(Objects::nonNull).distinct().sorted().toList();
        var industries = universe.stream().anyMatch(row -> row.industry() != null);
        var coverage = new Coverage(fifty, broad, sectors, buckets, industries, supported, activeSort,
                universe.stream().filter(row -> row.ltp() != null).count(), universe.size(),
                universe.stream().anyMatch(Row::stale), universe.stream().map(Row::timestamp).filter(Objects::nonNull)
                        .max(Long::compareTo).orElse(null), marketCapDate);
        boolean selectedMatches = query.selectedId() != null
                && matching.stream().anyMatch(row -> row.stock().id().equals(query.selectedId()));
        return new Page(matching.subList(start, end), selectedMatches, refreshing,
                counts, matching.size(), sort, direction, coverage);
    }

    private static Comparator<Row> comparator(Sort sort, Direction direction) {
        if (sort == Sort.STOCK) return direction == Direction.ASC ? STOCK_ORDER
                : Comparator.comparing((Row row) -> row.stock().symbol(), Comparator.reverseOrder())
                        .thenComparing(row -> row.stock().id());
        Comparator<BigDecimal> metric = direction == Direction.ASC ? Comparator.naturalOrder() : Comparator.reverseOrder();
        return Comparator.comparing(sort.metric, Comparator.nullsLast(metric)).thenComparing(STOCK_ORDER);
    }

    private static String groupName(Group group, Row row) {
        var name = group.name(row);
        return name == null ? UNCLASSIFIED : name;
    }

    enum Universe { ALL, NIFTY50, NIFTY500 }
    enum Scan { ALL, GAINERS, LOSERS, HIGH, LOW, ACTIVE, BREAKOUT }
    enum Direction { ASC, DESC }
    enum Group {
        NONE(row -> null), SECTOR(Row::sector), INDUSTRY(Row::industry), CAP(Row::capBucket);
        private final Function<Row, String> field;
        Group(Function<Row, String> field) { this.field = field; }
        String name(Row row) { return field.apply(row); }
    }
    enum Sort {
        STOCK(row -> null), PRICE(Row::ltp), CHANGE(Row::changePercent),
        VOLUME(row -> row.volume() == null ? null : BigDecimal.valueOf(row.volume())), VALUE(Row::tradedValue),
        CAP(Row::marketCap), RELATIVE(Row::relativeVolume), HIGH(Row::highDistance), LOW(Row::lowDistance);
        private final Function<Row, BigDecimal> metric;
        Sort(Function<Row, BigDecimal> metric) { this.metric = metric; }
    }

    record Query(Universe universe, Scan scan, Group group, Sort sort, Direction direction, String search,
                 String sector, String cap, BigDecimal minPrice, BigDecimal maxPrice, BigDecimal minVolume,
                 int page, int size, String selectedId) {
        Query {
            if (page < 0 || page > 10_000 || size < 1 || size > 100 || search.length() > 100
                    || selectedId != null && !selectedId.matches("(nse|bse)-[a-z0-9-]{1,100}")
                    || sector.length() > 120 || cap.length() > 60 || invalid(minPrice) || invalid(maxPrice)
                    || invalid(minVolume) || minPrice != null && maxPrice != null && minPrice.compareTo(maxPrice) > 0) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid screener filters or pagination");
            }
            search = search.strip().toLowerCase(Locale.ROOT);
        }

        private static boolean invalid(BigDecimal value) {
            return value != null && (value.signum() < 0 || value.compareTo(BigDecimal.valueOf(1_000_000_000_000_000L)) > 0
                    || value.scale() > 8);
        }

        boolean matches(Row row) {
            var stock = row.stock();
            var label = (stock.symbol() + " " + (stock.name() == null ? "" : stock.name())).toLowerCase(Locale.ROOT);
            if (!label.contains(search) || !sector.isEmpty() && !sector.equals(row.sector())
                    || !cap.isEmpty() && !cap.equals(row.capBucket())
                    || minPrice != null && (row.ltp() == null || row.ltp().compareTo(minPrice) < 0)
                    || maxPrice != null && (row.ltp() == null || row.ltp().compareTo(maxPrice) > 0)
                    || minVolume != null && (row.volume() == null || BigDecimal.valueOf(row.volume()).compareTo(minVolume) < 0)) {
                return false;
            }
            return switch (scan) {
                case ALL -> true;
                case GAINERS -> row.changePercent() != null && row.changePercent().signum() > 0;
                case LOSERS -> row.changePercent() != null && row.changePercent().signum() < 0;
                case HIGH -> row.highDistance() != null;
                case LOW -> row.lowDistance() != null;
                case ACTIVE -> row.tradedValue() != null || row.volume() != null;
                case BREAKOUT -> row.relativeVolume() != null;
            };
        }
    }

    record CashQuote(UpstoxMarketState.Price price, UpstoxStocks.Stats stats, BigDecimal tradedValue) {}
    record ObservedRange(LocalDate session, BigDecimal low, BigDecimal high) {}
    record SessionRanges(ObservedRange current, ObservedRange prior) {}
    record Point(LocalDate date, BigDecimal close) {}
    record Row(UpstoxStocks.Listing stock, String isin, String sector, String industry, String capBucket, BigDecimal marketCap,
               BigDecimal ltp, BigDecimal changePercent, Long volume, BigDecimal tradedValue,
               BigDecimal yearLow, BigDecimal yearHigh, BigDecimal dayLow, BigDecimal dayHigh,
               BigDecimal highDistance, BigDecimal lowDistance, String highSignal, String lowSignal,
               BigDecimal averageVolume, BigDecimal relativeVolume, List<Point> sparkline,
               Long timestamp, UpstoxMarketState.Market marketState, boolean stale) {}
    record Coverage(boolean nifty50, boolean nifty500, List<String> sectors, List<String> buckets, boolean industries,
                    List<Sort> sorts, Sort activeSort, long quoted, int universeSize, boolean stale, Long timestamp,
                    LocalDate marketCapDate) {}
    record Page(List<Row> rows, boolean selectedMatches, boolean refreshing, Map<String, Integer> groups, int total, Sort sort,
                Direction direction, Coverage coverage) {}
}
