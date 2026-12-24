package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.validBar;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.zip.GZIPInputStream;
import java.util.stream.Collectors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Price;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Candle;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Interval;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.QuoteData;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Schedule;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Source;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Transport;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.MissingNode;

@Component
class UpstoxClient {
    @Autowired(required = false)
    MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger LOG = LoggerFactory.getLogger(UpstoxClient.class);
    private static final String BASE = "https://api.upstox.com";
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final JsonMapper mapper = JsonMapper.builder()
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private final String token;
    private record Timings(LocalDate date, Map<String, List<UpstoxMcxContracts.SessionWindow>> windows) {}
    private volatile Timings todayTimings;
    private final Map<String, LocalDate> halted = new java.util.concurrent.ConcurrentHashMap<>();

    UpstoxClient(@Value("${upstox.analytics-token}") String token) {
        this.token = token.trim();
    }

    boolean enabled() {
        return !token.isBlank();
    }

    @PreDestroy
    void shutdown() {
        http.shutdownNow();
    }

    void connect(UpstoxSocket listener) throws IOException, InterruptedException {
        var uri = URI.create(get("/v3/feed/market-data-feed/authorize").path("authorized_redirect_uri").asText());
        if (!"wss".equals(uri.getScheme()) || uri.getHost() == null || !uri.getHost().endsWith(".upstox.com")) {
            throw new IOException("Invalid Upstox feed address");
        }
        http.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(8)).buildAsync(uri, listener).join();
    }

    JsonNode quotes(List<Instrument> instruments) throws IOException, InterruptedException {
        return get(quotePath("quotes", instruments));
    }

    JsonNode ltp(List<Instrument> instruments) throws IOException, InterruptedException {
        return get(quotePath("ltp", instruments));
    }

    JsonNode optionContracts(Instrument instrument) throws IOException, InterruptedException {
        return get("/v2/option/contract?instrument_key=" + encode(instrument.instrumentKey()), true);
    }

    OptionChainResponse optionChain(Instrument instrument, LocalDate expiry) throws IOException, InterruptedException {
        var body = getResponse("/v2/option/chain?instrument_key=" + encode(instrument.instrumentKey())
                + "&expiry_date=" + expiry, true);
        return new OptionChainResponse(body.path("data"), optionAsOf(body));
    }

    record OptionChainResponse(JsonNode rows, Instant asOf) {}

    static Instant optionAsOf(JsonNode node) {
        var asOf = time(node.path("as_of"));
        return asOf == null ? time(node.path("timestamp")) : asOf;
    }

    private final UpstoxIndices.Cache<String, JsonNode> cashMasters = new UpstoxIndices.Cache<>();

    JsonNode nseInstruments() throws IOException, InterruptedException {
        return cashMaster("NSE");
    }

    JsonNode cashMaster(String exchange) throws IOException {
        var data = cashMasters.read(exchange, Duration.ofHours(1), Duration.ofDays(1), null, () -> {
            var rows = instrumentMaster(exchange);
            if (!rows.isArray() || rows.isEmpty()) throw new IOException("Invalid Upstox instrument master");
            return rows;
        });
        if (data == null) throw new IOException("Upstox instrument master unavailable");
        return data;
    }

    JsonNode companyData(Instrument instrument, String endpoint, boolean array) throws IOException, InterruptedException {
        var isin = instrument.instrumentKey().substring(instrument.instrumentKey().indexOf('|') + 1);
        return get("/v2/fundamentals/" + encode(isin) + "/" + endpoint, array);
    }

    JsonNode stockNews(Instrument instrument) throws IOException, InterruptedException {
        return get("/v2/news?category=instrument_keys&instrument_keys=" + encode(instrument.instrumentKey()))
                .path(instrument.instrumentKey());
    }

    String niftyConstituents() throws IOException, InterruptedException {
        return niftyRoster("ind_nifty50list.csv");
    }

    String nifty500Constituents() throws IOException, InterruptedException {
        return niftyRoster("ind_nifty500list.csv");
    }

    JsonNode sensexRoster() throws IOException, InterruptedException {
        var url = URI.create("https://www.bseindices.com/AsiaIndexAPI/api/Codewise_Indices/w?code=16");
        try {
            return mapper.readTree(rosterFrom(url)).path("Table");
        } catch (tools.jackson.core.JacksonException invalid) {
            throw new IOException("Invalid Sensex constituents", invalid);
        }
    }

    String niftyRoster(String file) throws IOException, InterruptedException {
        try {
            return rosterFrom(URI.create("https://archives.nseindia.com/content/indices/" + file));
        } catch (IOException unavailable) {
            return rosterFrom(URI.create("https://www.niftyindices.com/IndexConstituent/" + file));
        }
    }

    private String rosterFrom(URI uri) throws IOException, InterruptedException {
        var response = telemetry.nse.send(http, HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(5)).build(),
                HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) throw new IOException("Nifty roster unavailable");
        return response.body();
    }

    List<Bar> indexDaily(Instrument instrument, LocalDate today) throws IOException, InterruptedException {
        return bars(get(candlePath(instrument, Interval.DAY, today.minusDays(380), today)), instrument);
    }

    List<Bar> pivotBars(Instrument instrument, Interval interval, LocalDate from, LocalDate through)
            throws IOException, InterruptedException {
        return bars(get(candlePath(instrument, interval, from, through)), instrument);
    }

    Bar indexDay(Instrument instrument, LocalDate day) throws IOException, InterruptedException {
        return bars(get(candlePath(instrument, Interval.DAY, day, day)), instrument).stream()
                .filter(bar -> session(bar).equals(day)).findFirst().orElse(null);
    }

    static String quotePath(String endpoint, List<Instrument> instruments) {
        String keys = instruments.stream().map(Instrument::instrumentKey).collect(Collectors.joining(","));
        return "/v3/market-quote/" + endpoint + "?instrument_key=" + encode(keys);
    }

    static QuoteData commodityQuote(JsonNode data, Instrument instrument, Instant receivedAt, boolean ltp) {
        var row = quoteRow(data, instrument);
        BigDecimal last = positive(row.path("last_price"));
        if (last == null) return null;
        var sourceTime = ltp ? null : time(row.path("last_trade_time"));
        if (sourceTime != null && sourceTime.isAfter(receivedAt.plusSeconds(60))) sourceTime = null;
        var ohlc = row.path("ohlc");
        return new QuoteData(last, positive(row.path(ltp ? "cp" : "prev_close_price")), positive(ohlc.path("open")),
                positive(ohlc.path("high")), positive(ohlc.path("low")), positiveLong(row.path("volume")),
                Transport.REST_POLLING, sourceTime == null ? Source.UNTIMESTAMPED_QUOTE : Source.LAST_TRADE,
                sourceTime, receivedAt, null);
    }

    Map<String, Schedule> globalSchedules() throws IOException, InterruptedException {
        return schedules(instrumentMaster("global"));
    }

    List<Instrument> mcxInstruments() throws IOException, InterruptedException {
        return UpstoxMcxContracts.parse(instrumentMaster("MCX"));
    }

    JsonNode instrumentMaster(String exchange) throws IOException, InterruptedException {
        var address = URI.create("https://assets.upstox.com/market-quote/instruments/exchange/" + exchange + ".json.gz");
        var response = telemetry.upstoxApi.send(http, HttpRequest.newBuilder(address).timeout(Duration.ofSeconds(10)).build(),
                HttpResponse.BodyHandlers.ofInputStream());
        try (var body = response.body()) {
            if (response.statusCode() != 200) throw new ProviderResponse(response.statusCode(), 0);
            try (var gzip = new GZIPInputStream(body)) {
                return mapper.readTree(gzip);
            }
        }
    }

    static Map<String, Schedule> schedules(JsonNode catalog) throws IOException {
        if (!catalog.isArray()) throw new IOException("Invalid Upstox instrument catalog");
        var schedules = new java.util.HashMap<String, Schedule>();
        for (var row : catalog) {
            if (!row.path("instrument_key").isString() || !row.path("start_time").isString()
                    || !row.path("end_time").isString() || !row.path("week_days").isString()) continue;
            schedules.put(row.path("instrument_key").asText(), new Schedule(row.path("start_time").asText(),
                    row.path("end_time").asText(), row.path("week_days").asText()));
        }
        return Map.copyOf(schedules);
    }

    CandleBatch commodityCandles(Instrument instrument, Interval interval, LocalDate from, LocalDate to,
                                 Instant requestedAt) throws IOException, InterruptedException {
        return commodityBars(get(candlePath(instrument, interval, from, to)), interval, requestedAt);
    }

    static String candlePath(Instrument instrument, Interval interval, LocalDate from, LocalDate to) {
        var base = "/v3/historical-candle/";
        var series = encode(instrument.instrumentKey()) + "/" + interval.unit + "/" + interval.amount;
        return from == null ? base + "intraday/" + series : base + series + "/" + to + "/" + from;
    }

    List<StockPoint> stockHistory(Instrument instrument, StockRange range, Instant now)
            throws IOException, InterruptedException {
        LocalDate today = now.atZone(IST).toLocalDate();
        List<Bar> source;
        if (range == StockRange.DAY) {
            source = intraday(instrument, today);
            if (source.size() < 2) source = historical(instrument, today);
        } else {
            var data = get(candlePath(instrument, range.interval, range.start(today), today));
            source = bars(data, instrument);
        }
        var points = new TreeMap<Instant, BigDecimal>();
        for (var bar : source) {
            var start = Instant.ofEpochMilli(bar.start());
            if (!start.isAfter(now)) points.put(start, bar.close());
        }
        return points.entrySet().stream().map(entry -> new StockPoint(entry.getKey(), entry.getValue())).toList();
    }

    record StockPoint(Instant timestamp, BigDecimal value) {}

    enum StockRange {
        DAY("1D", Interval.MINUTE), WEEK("1W", Interval.THIRTY_MINUTES), MONTH("1M", Interval.DAY),
        QUARTER("3M", Interval.DAY), YEAR("1Y", Interval.WEEK), ALL("ALL", Interval.MONTH);

        private final String id;
        private final Interval interval;

        StockRange(String id, Interval interval) {
            this.id = id;
            this.interval = interval;
        }

        static StockRange parse(String id) {
            return Arrays.stream(values()).filter(range -> range.id.equals(id)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("Unsupported stock history range"));
        }

        private LocalDate start(LocalDate today) {
            return interval.align(switch (this) {
                case DAY -> today;
                case WEEK -> today.minusDays(6);
                case MONTH -> today.minusMonths(1).plusDays(1);
                case QUARTER -> today.minusMonths(3).plusDays(1);
                case YEAR -> today.minusYears(1).plusDays(1);
                case ALL -> LocalDate.of(2000, 1, 1);
            });
        }
    }

    static CandleBatch commodityBars(JsonNode data, Interval interval, Instant at) throws IOException {
        var rows = data.path("candles");
        if (!rows.isArray()) throw new IOException("Missing Upstox candle array");
        var bars = new TreeMap<Instant, Candle>();
        boolean malformed = false;
        for (var row : rows) {
            var start = time(row.path(0));
            if (start == null || start.isAfter(at)) {
                malformed = true;
                continue;
            }
            var bar = new Bar(start.toEpochMilli(), positive(row.path(1)), positive(row.path(2)),
                    positive(row.path(3)), positive(row.path(4)), positiveLong(row.path(5)));
            if (!validBar(bar)) {
                malformed = true;
                continue;
            }
            bars.put(start, new Candle(start, bar.open(), bar.high(), bar.low(), bar.close(), bar.volume(),
                    positiveLong(row.path(6)), !interval.end(start).plusSeconds(20).isAfter(at), at));
        }
        return new CandleBatch(List.copyOf(bars.values()), malformed);
    }

    private static Long positiveLong(JsonNode node) {
        return node.isIntegralNumber() && node.canConvertToLong() && node.asLong() > 0 ? node.asLong() : null;
    }

    record CandleBatch(List<Candle> candles, boolean malformed) {}

    static Price quote(JsonNode data, Instrument instrument, Instant requestedAt) {
        JsonNode row = quoteRow(data, instrument);
        BigDecimal last = positive(row.path("last_price"));
        BigDecimal previous = positive(row.path("prev_close_price"));
        var change = row.path("net_change");
        if (instrument.contract() == null && previous == null && last != null && change.isNumber()) {
            previous = last.subtract(change.decimalValue());
            if (previous.signum() <= 0) previous = null;
        }
        Instant time = time(row.path("last_trade_time"));
        if (instrument.contract() != null) {
            return last == null || time == null || time.isAfter(requestedAt.plusSeconds(60)) ? null
                    : new Price(last, previous, time, requestedAt, false);
        }
        String unit = row.path("price_quote_unit").asText("").strip();
        if (unit.isEmpty()) unit = row.path("currency").asText("").strip();
        return last == null || time == null ? null
                : new Price(last, previous, time, requestedAt, false, unit.isEmpty() ? null : unit);
    }

    static JsonNode quoteRow(JsonNode data, Instrument instrument) {
        JsonNode row = data.path(instrument.instrumentKey().replace('|', ':'));
        if (row.isObject() && instrument.instrumentKey().equals(
                row.path("instrument_token").asText(instrument.instrumentKey()))) return row;
        for (JsonNode candidate : data) {
            if (instrument.instrumentKey().equals(candidate.path("instrument_token").asText())) {
                return candidate;
            }
        }
        return MissingNode.getInstance();
    }

    Market market(String exchange) throws IOException, InterruptedException {
        String status = get("/v2/market/status/" + exchange).path("status").asText();
        if ("HALTED".equals(status) || "HALT".equals(status)) halted.put(exchange, LocalDate.now(IST));
        else halted.remove(exchange);
        return switch (status) {
            case "NORMAL_OPEN" -> Market.OPEN;
            case "PRE_OPEN_START", "PRE_OPEN_END" -> Market.PRE_OPEN;
            case "NORMAL_CLOSE", "CLOSING_START", "CLOSING_END" -> Market.CLOSED;
            default -> Market.UNKNOWN;
        };
    }

    JsonNode exchangeTimings(LocalDate date) throws IOException, InterruptedException {
        var data = get("/v2/market/timings/" + date, true);
        if (data.isArray() && date.equals(LocalDate.now(IST))) {
            // The shared calendar worker already receives all exchanges in one response.
            var windows = new java.util.HashMap<String, List<UpstoxMcxContracts.SessionWindow>>();
            for (var exchange : List.of("NSE", "BSE")) {
                try {
                    windows.put(exchange, sessions(exchange, date, data));
                } catch (IOException invalid) {
                    LOG.debug("Missing valid exchange timings exchange={}", exchange);
                }
            }
            todayTimings = new Timings(date, Map.copyOf(windows));
        }
        return data;
    }

    boolean halted(String exchange, LocalDate date) {
        return date.equals(halted.get(exchange));
    }

    JsonNode marketHolidays() throws IOException, InterruptedException {
        return get("/v2/market/holidays", true);
    }

    List<UpstoxMcxContracts.SessionWindow> mcxSessions(LocalDate date) throws IOException, InterruptedException {
        return sessions("MCX", date, exchangeTimings(date));
    }

    List<UpstoxMcxContracts.SessionWindow> cachedSessions(String exchange, LocalDate date) {
        var timings = todayTimings;
        return timings != null && timings.date().equals(date) ? timings.windows().get(exchange) : null;
    }

    private static List<UpstoxMcxContracts.SessionWindow> sessions(String exchange, LocalDate date, JsonNode data)
            throws IOException {
        var windows = new ArrayList<UpstoxMcxContracts.SessionWindow>();
        for (var row : data) {
            if (!exchange.equals(row.path("exchange").asText())) continue;
            var start = time(row.path("start_time"));
            var end = time(row.path("end_time"));
            if (start == null || end == null || !end.isAfter(start) || !UpstoxMarketState.sessionDate(start).equals(date)) {
                throw new IOException("Invalid Upstox exchange session");
            }
            windows.add(new UpstoxMcxContracts.SessionWindow(start, end));
        }
        return List.copyOf(windows);
    }

    List<Bar> intraday(Instrument instrument, LocalDate today) throws IOException, InterruptedException {
        var data = get("/v3/historical-candle/intraday/" + encode(instrument.instrumentKey()) + "/minutes/1");
        return sessionBars("intraday", instrument, data, today, false);
    }

    List<Bar> historical(Instrument instrument, LocalDate today) throws IOException, InterruptedException {
        var recent = historical(instrument, today, 7);
        return recent.isEmpty() ? historical(instrument, today, 28) : recent;
    }

    BigDecimal previousClose(Instrument instrument, LocalDate session) throws IOException, InterruptedException {
        LocalDate end = session.minusDays(1);
        var data = get("/v3/historical-candle/" + encode(instrument.instrumentKey()) + "/days/1/"
                + end + "/" + end.minusDays(28));
        return bars(data, instrument).stream()
                .filter(bar -> session(bar).isBefore(session))
                .max(java.util.Comparator.comparingLong(Bar::start))
                .map(Bar::close).orElse(null);
    }

    BigDecimal mcxPreviousClose(Instrument instrument, LocalDate previousSession) throws IOException, InterruptedException {
        var data = get("/v3/historical-candle/" + encode(instrument.instrumentKey()) + "/days/1/"
                + previousSession + "/" + previousSession);
        return bars(data, instrument).stream()
                .filter(bar -> session(bar).equals(previousSession)).findFirst().map(Bar::close).orElse(null);
    }

    List<Bar> mcxHistory(Instrument instrument, LocalDate from, LocalDate today, boolean daily)
            throws IOException, InterruptedException {
        var unit = daily ? "days/1" : "minutes/1";
        var series = encode(instrument.instrumentKey()) + "/" + unit;
        return bars(get("/v3/historical-candle/" + series + "/" + today + "/" + from), instrument).stream()
                .filter(bar -> !session(bar).isBefore(from) && !session(bar).isAfter(today)).toList();
    }

    List<Bar> mcxIntraday(Instrument instrument, LocalDate today, boolean daily) throws IOException, InterruptedException {
        if (!daily) return intraday(instrument, today);
        var data = get("/v3/historical-candle/intraday/" + encode(instrument.instrumentKey()) + "/days/1");
        return bars(data, instrument).stream().filter(bar -> session(bar).equals(today)).toList();
    }

    private List<Bar> historical(Instrument instrument, LocalDate today, int lookbackDays)
            throws IOException, InterruptedException {
        var data = historicalMinutes(instrument, today.minusDays(lookbackDays), today);
        return sessionBars("historical", instrument, data, today, true);
    }

    List<Bar> previousMinutes(Instrument instrument, LocalDate session) throws IOException, InterruptedException {
        return bars(historicalMinutes(instrument, session.minusDays(28), session.minusDays(1)), instrument).stream()
                .filter(bar -> session(bar).isBefore(session)).toList();
    }

    private JsonNode historicalMinutes(Instrument instrument, LocalDate from, LocalDate through)
            throws IOException, InterruptedException {
        return get("/v3/historical-candle/" + encode(instrument.instrumentKey()) + "/minutes/1/" + through + "/" + from);
    }

    List<Bar> optionMinutes(Instrument underlying, Instrument contract, LocalDate expiry, LocalDate from,
                            LocalDate through, boolean expired) throws IOException, InterruptedException {
        if (!expired) {
            if (!through.equals(UpstoxMarketState.sessionDate(Instant.now()))) {
                return bars(historicalMinutes(contract, from, through), contract);
            }
            var result = new ArrayList<Bar>();
            if (from.isBefore(through)) result.addAll(bars(historicalMinutes(contract, from, through.minusDays(1)), contract));
            result.addAll(intraday(contract, through));
            return result;
        }
        var catalog = get("/v2/expired-instruments/option/contract?instrument_key="
                + encode(underlying.instrumentKey()) + "&expiry_date=" + expiry, true);
        var expectedKey = contract.instrumentKey() + "|" + expiry.format(java.time.format.DateTimeFormatter.ofPattern("dd-MM-uuuu"));
        for (var row : catalog) {
            var key = row.path("instrument_key").asText();
            if (key.equals(expectedKey)) {
                return bars(get("/v2/expired-instruments/historical-candle/" + encode(key)
                        + "/1minute/" + through + "/" + from), contract);
            }
        }
        return null;
    }

    static List<Bar> sessionBars(String source, Instrument instrument, JsonNode data, LocalDate date, boolean latest)
            throws IOException {
        var normalized = bars(data, instrument);
        LocalDate selected;
        if (latest) {
            selected = normalized.stream().filter(bar -> !session(bar).isAfter(date))
                    .collect(Collectors.groupingBy(UpstoxClient::session)).entrySet().stream()
                    .filter(entry -> entry.getValue().stream().map(Bar::start).distinct().limit(2).count() == 2)
                    .map(java.util.Map.Entry::getKey).max(LocalDate::compareTo).orElse(null);
        } else {
            selected = date;
        }
        var filtered = normalized.stream().filter(bar -> session(bar).equals(selected)).toList();
        LOG.debug("Upstox {} candles {}: upstream={}, normalized={}, session={}, selected={}",
                source, instrument.id(), data.path("candles").size(), normalized.size(), selected, filtered.size());
        return filtered;
    }

    private static LocalDate session(Bar bar) {
        return Instant.ofEpochMilli(bar.start()).atZone(IST).toLocalDate();
    }

    static List<Bar> bars(JsonNode data, Instrument instrument) throws IOException {
        JsonNode candles = data.path("candles");
        if (!candles.isArray()) throw new IOException("Missing Upstox candle array");
        var bars = new ArrayList<Bar>();
        for (JsonNode row : candles) {
            Instant start = time(row.path(0));
            if (start == null) continue;
            JsonNode rawVolume = row.path(5);
            Long volume = rawVolume.isIntegralNumber() && rawVolume.canConvertToLong()
                    ? candleVolume(instrument, rawVolume.asLong()) : null;
            Bar bar = new Bar(start.toEpochMilli(), positive(row.path(1)), positive(row.path(2)),
                    positive(row.path(3)), positive(row.path(4)), volume);
            if (validBar(bar)) bars.add(bar);
        }
        return bars;
    }

    static Long candleVolume(Instrument instrument, long volume) {
        return !instrument.index() && volume >= 0 ? volume : null;
    }

    private JsonNode get(String path) throws IOException, InterruptedException {
        return get(path, false);
    }

    private JsonNode get(String path, boolean array) throws IOException, InterruptedException {
        return getResponse(path, array).path("data");
    }

    private JsonNode getResponse(String path, boolean array) throws IOException, InterruptedException {
        return getResponse(path, token, array, false);
    }

    JsonNode accountData(String path, String accountToken, boolean array) throws IOException, InterruptedException {
        return getResponse(path, accountToken, array, path.startsWith("/v3/")).path("data");
    }

    JsonNode ipoResponse(String path, String accessToken, boolean array) throws IOException, InterruptedException {
        return getResponse(path, accessToken, array, false);
    }

    private JsonNode getResponse(String path, String accessToken, boolean array, boolean version3)
            throws IOException, InterruptedException {
        var request = HttpRequest.newBuilder(URI.create(BASE + path)).timeout(Duration.ofSeconds(10))
                .header("Authorization", "Bearer " + accessToken).header("Accept", "application/json");
        if (version3) request.header("Api-Version", "3.0");
        var response = telemetry.upstoxApi.send(http, request.build(), HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) {
            var code = path.startsWith("/v2/ipos") || path.startsWith("/v2/expired-instruments/")
                    ? providerErrorCode(response.body()) : "";
            throw new ProviderResponse(response.statusCode(), retryAfter(response.headers().firstValue("Retry-After").orElse("")), code);
        }
        JsonNode body;
        try {
            body = mapper.readTree(response.body());
        } catch (tools.jackson.core.JacksonException invalid) {
            throw new IOException("Invalid Upstox JSON", invalid);
        }
        var data = body.path("data");
        var status = body.path("status").asText();
        boolean partialOrders = path.startsWith("/v2/ipos/orders?") && "partial_success".equals(status);
        if (!("success".equals(status) || partialOrders) || !(array ? data.isArray() : data.isObject())) {
            throw new IOException("Invalid Upstox response");
        }
        return body;
    }

    private String providerErrorCode(String body) {
        try {
            var code = mapper.readTree(body).path("errors").path(0).path("errorCode").asText("");
            return code.matches("UDAPI[0-9]{1,9}") ? code : "";
        } catch (tools.jackson.core.JacksonException invalid) {
            return "";
        }
    }

    private static long retryAfter(String value) {
        try {
            return Math.max(0, Integer.parseInt(value));
        } catch (NumberFormatException ignored) {
            try {
                return Math.max(0, Duration.between(Instant.now(), ZonedDateTime.parse(
                        value, java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant()).toSeconds() + 1);
            } catch (java.time.format.DateTimeParseException invalid) {
                return 0;
            }
        }
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }

    static BigDecimal positive(JsonNode node) {
        if (!node.isNumber()) return null;
        var number = node.decimalValue();
        return number.signum() > 0 ? number : null;
    }

    static Instant time(JsonNode node) {
        String value = node.asText();
        try {
            long millis = Long.parseLong(value);
            return millis > 0 ? Instant.ofEpochMilli(millis) : null;
        } catch (NumberFormatException ignored) {
            try {
                return OffsetDateTime.parse(value).toInstant();
            } catch (java.time.format.DateTimeParseException invalid) {
                return null;
            }
        }
    }

    static final class ProviderResponse extends IOException {
        final int status;
        final long retryAfter;
        final String code;

        ProviderResponse(int status, long retryAfter) {
            this(status, retryAfter, "");
        }

        ProviderResponse(int status, long retryAfter, String code) {
            super("Upstox HTTP " + status);
            this.status = status;
            this.retryAfter = retryAfter;
            this.code = code;
        }
    }
}
