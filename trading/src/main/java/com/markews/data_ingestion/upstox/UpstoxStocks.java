package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxClient.positive;
import static com.markews.data_ingestion.upstox.UpstoxClient.time;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import com.markews.data_ingestion.marketnews.service.MarketNewsQueryService;
import com.markews.data_ingestion.upstox.UpstoxIndices.Cache;
import com.markews.data_ingestion.upstox.UpstoxIndices.Level;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.CandleSnapshot;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketFullFeed;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.JsonNode;

@Service
class UpstoxStocks {
    static final Set<String> NSE_EQUITY_SERIES = Set.of("EQ", "BE", "BZ", "SM", "ST");
    private static final Pattern CASH_KEY = Pattern.compile("(NSE|BSE)_EQ\\|IN[A-Z0-9]{10}");
    private static final Pattern CONFIG_ID = Pattern.compile("[a-z0-9-]+");
    private static final DateTimeFormatter PERIOD = DateTimeFormatter.ofPattern("MMM uuuu", Locale.ENGLISH);
    private static final DateTimeFormatter EVENT_DATE = DateTimeFormatter.ofPattern("d MMM uuuu", Locale.ENGLISH);
    private static final Set<String> METRICS = Set.of("P/E", "EPS (TTM)", "ROE", "Dividend yield", "Debt / equity",
            "P/B", "P/B ratio", "ROCE", "ROA", "EV/EBITDA", "PEG", "Dividend Yield", "Debt/Equity",
            "Current ratio", "Interest coverage", "Operating margin", "Net profit margin", "EBITDA margin",
            "Revenue growth (YoY)", "EPS growth (YoY)", "P/S", "Beta");
    private final UpstoxScreenerHistory history;
    private final UpstoxClient client;
    private final UpstoxMarkets market;
    private final UpstoxIndices derivatives;
    private final MarketNewsQueryService marketNews;
    private final Cache<String, List<Article>> storedNews = new Cache<>();
    private final Map<String, Instrument> configured;
    private final Map<String, Instrument> configuredByKey;
    private final Cache<String, Map<String, ScreenListing>> catalogs = new Cache<>();
    private final Cache<String, CashSnapshot> cash = new Cache<>();
    private final Cache<String, Boolean> backfills = new Cache<>();
    private final Cache<String, List<Bar>> daily = new Cache<>();
    private final Cache<String, List<Metric>> metrics = new Cache<>();
    private final Cache<String, List<Quarter>> quarters = new Cache<>();
    private final Cache<String, List<Action>> actions = new Cache<>();
    private final Cache<String, List<Article>> news = new Cache<>();

    UpstoxStocks(UpstoxClient client, UpstoxMarkets market, UpstoxIndices derivatives, UpstoxWatchlist config,
                 MarketNewsQueryService marketNews, UpstoxScreenerHistory history) {
        this.history = history;
        this.client = client;
        this.market = market;
        this.derivatives = derivatives;
        this.marketNews = marketNews;
        configured = config.watchlist().stream().filter(UpstoxStocks::isEquity)
                .collect(Collectors.toUnmodifiableMap(UpstoxStocks::stockId, Function.identity()));
        configuredByKey = configured.values().stream()
                .collect(Collectors.toUnmodifiableMap(Instrument::instrumentKey, Function.identity()));
    }

    static boolean isEquity(Instrument instrument) {
        return CASH_KEY.matcher(instrument.instrumentKey()).matches() && CONFIG_ID.matcher(instrument.id()).matches();
    }

    static String stockId(Instrument instrument) {
        return instrument.segment().substring(0, 3).toLowerCase(Locale.ROOT) + "-" + instrument.id();
    }

    List<Listing> directory() {
        return configured.values().stream().map(this::listing)
                .sorted(Comparator.comparing(Listing::symbol).thenComparing(Listing::exchange)).toList();
    }

    record ScreenListing(Instrument instrument, Listing listing, String sector) {}
    record ScreenDirectory(List<ScreenListing> all, Set<String> nifty50, Set<String> nifty500, boolean masterAvailable) {}
    record SearchCatalog(List<Listing> listings, boolean partial) {}

    SearchCatalog searchCatalog() {
        var directory = screenDirectory(true);
        var listings = directory.all().stream().map(ScreenListing::listing).toList();
        var partial = !directory.masterAvailable() || directory.nifty500().isEmpty() || directory.nifty50().isEmpty()
                || listings.stream().anyMatch(listing -> "UNAVAILABLE".equals(listing.status()));
        return new SearchCatalog(listings.stream().filter(listing -> "SUPPORTED".equals(listing.status())).toList(), partial);
    }

    ScreenDirectory screenDirectory() {
        return screenDirectory(false);
    }

    private ScreenDirectory screenDirectory(boolean includeEtfs) {
        var fifty = derivatives.stockRoster(false);
        var broad = derivatives.stockRoster(true);
        var rows = new HashMap<String, ScreenListing>();
        var nse = catalog("NSE");
        if (nse != null) nse.forEach((key, row) -> {
            if (includeEtfs || !row.listing().etf()) rows.put(key, row);
        });
        configured.values().forEach(instrument -> rows.put(instrument.instrumentKey(),
                new ScreenListing(instrument, listing(instrument), null)));
        java.util.stream.Stream.concat(fifty.stream(), broad.stream()).forEach(member -> {
            var instrument = memberInstrument(member);
            var existing = rows.get(member.key());
            var listing = existing != null && "SUPPORTED".equals(existing.listing().status())
                    ? existing.listing() : memberListing(member, instrument);
            rows.put(member.key(), new ScreenListing(instrument, listing, member.sector()));
        });
        return new ScreenDirectory(rows.values().stream().sorted(Comparator.comparing(row -> row.listing().id())).toList(),
                fifty.stream().map(UpstoxIndices.Member::key).collect(Collectors.toUnmodifiableSet()),
                broad.stream().map(UpstoxIndices.Member::key).collect(Collectors.toUnmodifiableSet()),
                nse != null);
    }

    private Instrument memberInstrument(UpstoxIndices.Member member) {
        var known = configuredByKey.get(member.key());
        if (known != null) return known;
        return nseInstrument(member.key());
    }

    private static Instrument nseInstrument(String key) {
        var isin = key.substring("NSE_EQ|".length()).toLowerCase(Locale.ROOT);
        return new Instrument("isin-" + isin, key, "INR", false, false, Duration.ofSeconds(90));
    }

    private Listing memberListing(UpstoxIndices.Member member, Instrument instrument) {
        return new Listing(stockId(instrument), instrument.id(), member.symbol(), member.name(), "NSE", false,
                "SUPPORTED", false, false, isin(instrument));
    }

    private ScreenListing additionalListing(String id) {
        if (!id.matches("nse-isin-in[a-z0-9]{10}")) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var key = "NSE_EQ|" + id.substring("nse-isin-".length()).toUpperCase(Locale.ROOT);
        if (configuredByKey.containsKey(key)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var nse = catalog("NSE");
        if (nse != null && nse.containsKey(key)) return nse.get(key);
        for (boolean broad : new boolean[]{true, false}) {
            for (var member : derivatives.stockRoster(broad)) {
                if (key.equals(member.key())) {
                    var instrument = memberInstrument(member);
                    return new ScreenListing(instrument, memberListing(member, instrument), member.sector());
                }
            }
        }
        throw new ResponseStatusException(nse == null ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.NOT_FOUND);
    }

    Listing findListing(String id) {
        var known = configured.get(id);
        if (known != null) {
            var listing = listing(known);
            if ("SUPPORTED".equals(listing.status()) || !"NSE_EQ".equals(known.segment())) return listing;
            for (boolean broad : new boolean[]{true, false}) {
                var member = derivatives.stockRoster(broad).stream().filter(row -> row.key().equals(known.instrumentKey())).findFirst();
                if (member.isPresent()) return memberListing(member.get(), known);
            }
            return listing;
        }
        return additionalListing(id).listing();
    }

    private Map<String, ScreenListing> catalog(String exchange) {
        return catalogs.read(exchange, Duration.ofHours(1), Duration.ofDays(1), null, () -> {
            var parsed = parseCatalog(client.cashMaster(exchange), exchange, sessionDate(Instant.now()));
            if ("NSE".equals(exchange) && parsed.isEmpty()) throw new IOException("Missing NSE equities");
            return parsed;
        });
    }

    private Listing listing(Instrument instrument) {
        var exchange = instrument.segment().substring(0, 3);
        var catalog = catalog(exchange);
        var row = catalog == null ? null : catalog.get(instrument.instrumentKey());
        return row != null ? row.listing() : new Listing(stockId(instrument), instrument.id(),
                instrument.id().toUpperCase(Locale.ROOT), null, exchange, false,
                catalog == null ? "UNAVAILABLE" : "UNSUPPORTED", false, false, isin(instrument));
    }

    private Map<String, ScreenListing> parseCatalog(JsonNode rows, String exchange, LocalDate today) {
        var segment = exchange + "_EQ";
        var cashRows = new HashMap<String, JsonNode>();
        var derivativeKeys = new HashSet<String>();
        var optionKeys = new HashSet<String>();
        var etfs = new HashSet<String>();
        for (var row : rows) {
            var key = row.path("instrument_key").asText();
            var type = row.path("instrument_type").asText("");
            var etf = key.startsWith("NSE_EQ|INF") && ("ETF".equals(type) || "EQ".equals(type)
                    && ("ETF".equals(row.path("security_type").asText())
                    || row.path("name").asText("").matches("(?i).*\\b(ETF|exchange traded fund)\\b.*")));
            // BSE reports the trading group (e.g. A) in the instrument_type field.
            var configuredCash = configuredByKey.containsKey(key)
                    && ("EQ".equals(type) || "BSE_EQ".equals(segment) && "A".equals(type));
            if (segment.equals(row.path("segment").asText()) && key.startsWith(segment + "|")
                    && CASH_KEY.matcher(key).matches()
                    && (configuredCash || key.startsWith("NSE_EQ|INE") && NSE_EQUITY_SERIES.contains(type) || etf)) {
                cashRows.put(key, row);
                if (etf) etfs.add(key);
            }
            var underlying = row.path("underlying_key").asText();
            if (underlying.startsWith("NSE_EQ|") && key.matches("NSE_FO\\|[0-9]+")
                    && Set.of("FUT", "CE", "PE").contains(type)) {
                var expiry = time(row.path("expiry"));
                if (expiry != null && !sessionDate(expiry).isBefore(today)) {
                    derivativeKeys.add(underlying);
                    if (!"FUT".equals(type)) optionKeys.add(underlying);
                }
            }
        }
        var listings = new HashMap<String, ScreenListing>();
        cashRows.forEach((key, row) -> {
            var instrument = configuredByKey.containsKey(key) ? configuredByKey.get(key) : nseInstrument(key);
            var symbol = row.path("trading_symbol").asText("");
            var name = row.path("name").asText("");
            if (symbol.isBlank() || name.isBlank()) return;
            if (instrument.displayName() != null && !instrument.displayName().isBlank()) name = instrument.displayName();
            var id = stockId(instrument);
            var listing = new Listing(id, instrument.id(), symbol, name, exchange, derivativeKeys.contains(key),
                    "SUPPORTED", optionKeys.contains(key), etfs.contains(key), isin(instrument));
            listings.put(key, new ScreenListing(instrument, listing, null));
        });
        return Map.copyOf(listings);
    }

    Instrument instrument(String id) {
        var instrument = configured.get(id);
        if (instrument == null) return additionalListing(id).instrument();
        var status = findListing(id).status();
        if ("UNSUPPORTED".equals(status)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if ("UNAVAILABLE".equals(status)) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        return instrument;
    }

    Instrument derivative(String id) {
        var instrument = instrument(id);
        if (!listing(instrument).derivatives()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return instrument;
    }

    UpstoxMarketState.QuoteSnapshot quote(String id) {
        var instrument = instrument(id);
        if (!configured.containsKey(id)) market.refreshStockQuote(instrument);
        return market.stockQuote(instrument);
    }

    SseEmitter subscribe(String id) {
        return market.subscribeStock(instrument(id));
    }

    CandleSnapshot minute(String id) {
        return minute(id, false);
    }

    CandleSnapshot minute(String id, boolean warmup) {
        var instrument = instrument(id);
        backfills.read(id, Duration.ofSeconds(40), Duration.ofMinutes(3), false, () -> {
            market.backfillStock(instrument);
            return true;
        });
        var snapshot = market.candles(instrument.id());
        return warmup ? market.withWarmup(instrument, snapshot) : snapshot;
    }

    List<Bar> daily(String id) {
        var instrument = instrument(id);
        return derivatives.provider(daily, id, Duration.ofMinutes(5), List.of(), () -> {
            var date = sessionDate(Instant.now());
            var bars = new TreeMap<Long, Bar>();
            client.indexDaily(instrument, date).stream()
                    .filter(bar -> sessionDate(Instant.ofEpochMilli(bar.start())).isBefore(date))
                    .forEach(bar -> bars.put(bar.start(), bar));
            return List.copyOf(bars.values());
        });
    }

    private CashSnapshot cash(Instrument instrument) {
        return derivatives.provider(cash, instrument.instrumentKey(), Duration.ofSeconds(20), null, () -> {
            var row = UpstoxClient.quoteRow(client.quotes(List.of(instrument)), instrument);
            if (!row.isObject()) throw new IOException("Missing equity quote");
            return parseCash(row, Instant.now());
        });
    }

    Stats stats(String id) {
        var snapshot = cash(instrument(id));
        return snapshot == null ? null : snapshot.stats();
    }

    Book depth(String id) {
        var instrument = instrument(id);
        var feed = market.stockBook(instrument);
        var now = Instant.now();
        if (feed != null && feed.live() && feed.timestamp() >= now.minusSeconds(15).toEpochMilli()) return feed;
        var snapshot = cash(instrument);
        var rest = snapshot == null ? null : snapshot.book();
        return rest != null && (feed == null || rest.timestamp() >= feed.timestamp()) ? rest : feed;
    }

    static CashSnapshot parseCash(JsonNode row, Instant now) {
        var stats = parseStats(row, now);
        var depth = row.path("depth");
        return new CashSnapshot(stats, !depth.isObject() || stats.timestamp() == null ? null
                : new Book(stats.timestamp(), false, UpstoxIndices.levels(depth.path("buy")).stream().limit(5).toList(),
                        UpstoxIndices.levels(depth.path("sell")).stream().limit(5).toList()));
    }

    static Stats parseStats(JsonNode row, Instant now) {
        var ohlc = row.path("ohlc");
        var start = time(ohlc.path("ts"));
        var tradedAt = time(row.path("last_trade_time"));
        var session = start == null ? null : sessionDate(start);
        var observedAt = timed(row.path("timestamp"), now);
        var volume = row.path("volume");
        var matched = session != null && tradedAt != null && session.equals(sessionDate(tradedAt));
        return new Stats(session, matched ? positive(ohlc.path("open")) : null,
                matched ? positive(ohlc.path("low")) : null, matched ? positive(ohlc.path("high")) : null,
                positive(row.path("year_low")), positive(row.path("year_high")),
                matched && volume.isIntegralNumber() && volume.canConvertToLong() && volume.asLong() >= 0
                        ? volume.asLong() : null, observedAt);
    }

    static Book streamBook(Instrument instrument, MarketFullFeed feed, Instant at, boolean live) {
        if (!isEquity(instrument)) return null;
        var book = streamBook(feed, at, live);
        return book == null ? null : new Book(book.timestamp(), live,
                book.bids().stream().limit(5).toList(), book.asks().stream().limit(5).toList());
    }

    static Book streamBook(MarketFullFeed feed, Instant at, boolean live) {
        if (!feed.hasMarketLevel()) return null;
        var bids = new ArrayList<Level>();
        var asks = new ArrayList<Level>();
        for (var row : feed.getMarketLevel().getBidAskQuoteList()) {
            addLevel(bids, row.getBidP(), row.getBidQ());
            addLevel(asks, row.getAskP(), row.getAskQ());
        }
        bids.sort(java.util.Comparator.comparing(Level::price).reversed());
        asks.sort(java.util.Comparator.comparing(Level::price));
        return new Book(at.toEpochMilli(), live, List.copyOf(bids), List.copyOf(asks));
    }

    private static void addLevel(List<Level> levels, double price, long quantity) {
        if (Double.isFinite(price) && price > 0 && quantity > 0) {
            levels.add(new Level(BigDecimal.valueOf(price), BigDecimal.valueOf(quantity)));
        }
    }

    List<Metric> ratios(String id) {
        var instrument = instrument(id);
        return derivatives.provider(metrics, id, Duration.ofHours(1), List.of(), () ->
                parseRatios(client.companyData(instrument, "key-ratios", true), Instant.now()));
    }

    List<Metric> fundamentals(String id) {
        var instrument = instrument(id);
        var ratios = ratios(id);
        if (!"NSE_EQ".equals(instrument.segment())) return ratios;
        var caps = history.marketCaps(Instant.now());
        var value = caps.value(findListing(id));
        if (value == null) return ratios;
        var result = new ArrayList<>(ratios);
        result.add(new Metric("Market cap", String.format(Locale.ENGLISH, "₹%,.2f Cr", value.movePointLeft(7)),
                caps.date().format(EVENT_DATE), caps.fetchedAt().toEpochMilli()));
        return List.copyOf(result);
    }

    static List<Metric> parseRatios(JsonNode rows, Instant fetched) {
        var result = new ArrayList<Metric>();
        for (var row : rows) {
            var name = row.path("name").asText("");
            var value = row.path("company_value").asText("");
            if (!METRICS.contains(name) || !value.matches("-?[0-9]+(?:\\.[0-9]+)?%?")) continue;
            var period = row.path("period").asText(null);
            result.add(new Metric(name, value, period, fetched.toEpochMilli()));
        }
        return List.copyOf(result);
    }

    List<Quarter> financials(String id) {
        var instrument = instrument(id);
        return derivatives.provider(quarters, id, Duration.ofHours(1), List.of(), () ->
                parseQuarters(client.companyData(instrument, "income-statement?type=consolidated&time_period=quarterly", false)));
    }

    static List<Quarter> parseQuarters(JsonNode data) {
        if (!"consolidated".equals(data.path("type").asText()) || !"quarterly".equals(data.path("time_period").asText())
                || !"crore".equalsIgnoreCase(data.path("units_in").asText())) return List.of();
        var revenue = new TreeMap<YearMonth, BigDecimal>();
        var profit = new TreeMap<YearMonth, BigDecimal>();
        for (var series : data.path("income_statement")) {
            var values = switch (series.path("category").asText()) {
                case "revenue" -> revenue;
                case "net_profit" -> profit;
                default -> null;
            };
            if (values == null) continue;
            for (var row : series.path("history")) {
                if (!row.path("value").isNumber()) continue;
                try {
                    values.put(YearMonth.parse(row.path("period").asText(), PERIOD), row.path("value").decimalValue());
                } catch (DateTimeParseException ignored) {
                    // Unknown period labels cannot be aligned across metrics.
                }
            }
        }
        return revenue.descendingMap().entrySet().stream().filter(entry -> profit.containsKey(entry.getKey())).limit(12)
                .map(entry -> new Quarter(entry.getKey().atEndOfMonth(), entry.getValue(), profit.get(entry.getKey()))).toList();
    }

    List<Action> actions(String id) {
        var instrument = instrument(id);
        return derivatives.provider(actions, id, Duration.ofHours(1), List.of(), () ->
                parseActions(client.companyData(instrument, "corporate-actions", true)));
    }

    static List<Action> parseActions(JsonNode rows) {
        var result = new ArrayList<Action>();
        for (var row : rows) {
            var name = row.path("name").asText("");
            if (name.isBlank()) continue;
            var details = new ArrayList<ActionDetail>();
            for (var detail : row.path("event_details")) {
                var label = detail.path("name").asText("");
                var value = detail.path("value").asText("");
                if (!label.isBlank() && !value.isBlank()) details.add(new ActionDetail(label, value));
            }
            result.add(new Action(name, eventDate(row.path("expiry_date").asText()), List.copyOf(details)));
        }
        return result.stream().sorted(Comparator.comparing(Action::effectiveDate,
                Comparator.nullsLast(Comparator.reverseOrder()))).limit(30).toList();
    }

    private static LocalDate eventDate(String value) {
        try {
            return LocalDate.parse(value, EVENT_DATE);
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    List<Article> news(String id) {
        var instrument = instrument(id);
        var listing = findListing(id);
        var stored = storedNews.read(id, Duration.ofMinutes(5), Duration.ofMinutes(20), List.of(), () -> {
            var now = Instant.now();
            try {
                return marketNews.latestForListing(listing.symbol(), listing.exchange(), now.minus(Duration.ofDays(7)), 12)
                        .stream().filter(row -> row.publishedAt() != null && !row.publishedAt().isAfter(now))
                        .map(row -> article(row.title(), row.articleUrl(), row.source(), row.publishedAt().toEpochMilli()))
                        .filter(Objects::nonNull).toList();
            } catch (DataAccessException unavailable) {
                throw new IOException("Stored company news unavailable", unavailable);
            }
        });
        if (!stored.isEmpty()) return stored;
        return derivatives.provider(news, id, Duration.ofMinutes(5), List.of(), () ->
                parseNews(client.stockNews(instrument), Instant.now()));
    }

    static List<Article> parseNews(JsonNode rows, Instant now) {
        var result = new ArrayList<Article>();
        var seen = new HashSet<String>();
        for (var row : rows) {
            var title = row.path("heading").asText("");
            var url = row.path("article_link").asText("");
            var published = timed(row.path("published_time"), now);
            var publisher = row.path("publisher").asText("");
            if (published == null) continue;
            var article = article(title, url, publisher, published);
            if (article != null && seen.add(article.url())) result.add(article);
        }
        return result.stream().sorted(Comparator.comparingLong(Article::publishedAt).reversed()).limit(12).toList();
    }

    private static Article article(String title, String url, String publisher, long published) {
        if (title == null || title.isBlank() || url == null) return null;
        try {
            var uri = URI.create(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) return null;
            var host = uri.getHost().replaceFirst("^www\\.", "");
            var source = publisher == null || publisher.isBlank()
                    ? ("upstox.com".equalsIgnoreCase(host) ? "Upstox" : host) : publisher;
            return new Article(title, url, source, published);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static Long timed(JsonNode value, Instant now) {
        var timestamp = time(value);
        return timestamp != null && !timestamp.isAfter(now.plusSeconds(20)) ? timestamp.toEpochMilli() : null;
    }

    private static String isin(Instrument instrument) {
        var key = instrument.instrumentKey();
        return key.substring(key.indexOf('|') + 1);
    }

    record Listing(String id, String quoteId, String symbol, String name, String exchange, boolean derivatives,
                   String status, boolean options, boolean etf, String isin) {}
    record CashSnapshot(Stats stats, Book book) {}
    record Stats(LocalDate session, BigDecimal open, BigDecimal low, BigDecimal high, BigDecimal yearLow,
                 BigDecimal yearHigh, Long volume, Long timestamp) {}
    record Book(long timestamp, boolean live, List<Level> bids, List<Level> asks) {}
    record Metric(String label, String value, String period, long fetchedAt) {}
    record Quarter(LocalDate periodEnd, BigDecimal revenue, BigDecimal netProfit) {}
    record Action(String name, LocalDate effectiveDate, List<ActionDetail> details) {}
    record ActionDetail(String label, String value) {}
    record Article(String title, String url, String publisher, long publishedAt) {}
}
