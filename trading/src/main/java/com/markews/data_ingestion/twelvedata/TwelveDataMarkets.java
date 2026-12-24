package com.markews.data_ingestion.twelvedata;

import com.markews.data_ingestion.portfolio.PortfolioData;
import io.swagger.v3.oas.annotations.media.Schema;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@Service
public class TwelveDataMarkets {
    public static final List<String> US_WATCHLIST = List.of("AAPL", "MSFT", "AMZN", "GOOGL", "TSLA", "NVDA", "META", "BRK.B", "JPM");

    private static final Logger log = LoggerFactory.getLogger(TwelveDataMarkets.class);
    private final TwelveDataClient client;
    private final List<Instrument> instruments;
    private final int minuteBudget;
    private final int dailyBudget;
    private final int quoteRefreshSeconds;
    private final Map<HistoryKey, HistoryEntry<Point>> histories = new ConcurrentHashMap<>();
    private final Map<FxHistoryKey, HistoryEntry<FxBar>> fxHistories = new ConcurrentHashMap<>();
    private volatile Map<String, CachedQuote> quotes = Map.of();
    private volatile Instant forexViewedAt = Instant.EPOCH;
    private int cursor;
    private long creditMinute = -1;
    private long creditDay = -1;
    private int minuteUsed;
    private int dailyUsed;

    TwelveDataMarkets(TwelveDataClient client, @Value("${twelve-data.index-mappings}") String indexMappings,
                      @Value("${twelve-data.forex-pairs:}") String forexPairs,
                      @Value("${twelve-data.minute-budget}") int minuteBudget,
                      @Value("${twelve-data.daily-budget}") int dailyBudget,
                      @Value("${twelve-data.quote-refresh-seconds}") int quoteRefreshSeconds) {
        this.client = client;
        this.minuteBudget = minuteBudget;
        this.dailyBudget = dailyBudget;
        this.quoteRefreshSeconds = quoteRefreshSeconds;
        if (minuteBudget < 1 || dailyBudget < 0 || quoteRefreshSeconds < 1) {
            throw new IllegalArgumentException("Invalid Twelve Data polling configuration");
        }
        Map<String, String> mappings = new HashMap<>();
        if (!indexMappings.isBlank()) {
            for (String entry : indexMappings.split(",")) {
                String[] pair = entry.trim().split("=", 2);
                if (pair.length != 2 || mappings.putIfAbsent(pair[0], pair[1]) != null) {
                    throw new IllegalArgumentException("Invalid Twelve Data index mapping");
                }
            }
        }
        var list = new ArrayList<Instrument>();
        list.add(index(mappings, "spx", "S&P 500"));
        list.add(index(mappings, "ndx", "Nasdaq-100"));
        list.add(index(mappings, "ftse", "FTSE 100"));
        list.add(index(mappings, "dax", "DAX"));
        list.add(index(mappings, "nikkei-225", "Nikkei 225"));
        list.add(index(mappings, "gift-nifty", "GIFT Nifty"));
        if (!mappings.isEmpty()) throw new IllegalArgumentException("Unknown Twelve Data index ID");
        for (String symbol : US_WATCHLIST) {
            list.add(stock(symbol, symbol.equals("BRK.B") || symbol.equals("JPM") ? "NYSE" : "NASDAQ"));
        }
        for (String pair : forexPairs.split(",")) {
            String symbol = pair.trim();
            if (symbol.isEmpty()) continue;
            if (!symbol.matches("[A-Z]{3}/[A-Z]{3}") || symbol.substring(0, 3).equals(symbol.substring(4))) {
                throw new IllegalArgumentException("Invalid Twelve Data forex pair " + symbol);
            }
            String id = symbol.toLowerCase(java.util.Locale.ROOT).replace('/', '-');
            if (list.stream().noneMatch(instrument -> instrument.id().equals(id))) {
                list.add(new Instrument(id, symbol, "forex", symbol.substring(4), symbol, "", 0));
            }
        }
        instruments = List.copyOf(list);
    }

    private static Instrument index(Map<String, String> mappings, String id, String label) {
        String mapping = mappings.remove(id);
        if (mapping == null) return new Instrument(id, label, "global", "points", "", "", 0);
        String[] fields = mapping.split(":", -1);
        if (fields.length != 3 || fields[0].isBlank() || !fields[2].matches("[0-9]{1,4}")) {
            throw new IllegalArgumentException("Use symbol:exchange:delayMinutes for " + id);
        }
        return new Instrument(id, label, "global", "points", fields[0].trim(), fields[1].trim(),
                Integer.parseInt(fields[2]));
    }

    private static Instrument stock(String symbol, String exchange) {
        return new Instrument(symbol.toLowerCase(java.util.Locale.ROOT).replace('.', '-'), symbol,
                "us-stocks", "USD", symbol, exchange, 0);
    }

    @Scheduled(fixedDelayString = "${twelve-data.refresh-ms}")
    void refreshQuotes() {
        refreshQuotes(Instant.now());
    }

    void refreshQuotes(Instant now) {
        if (!client.enabled()) return;
        var batch = new ArrayList<Instrument>();
        for (int offset = 0; offset < instruments.size(); offset++) {
            var instrument = instruments.get((cursor + offset) % instruments.size());
            if (instrument.forex() && forexViewedAt.plusSeconds(180).isBefore(now)) continue;
            var cached = quotes.get(instrument.id());
            if (instrument.symbol().isEmpty() || (cached != null && cached.failure() == null
                    && cached.checkedAt().plusSeconds(refreshAfter(cached.quote())).isAfter(now))) continue;
            if (batch.size() >= Math.max(1, minuteBudget - 1)) break;
            batch.add(instrument);
        }
        int credits = reserve(batch.size(), now);
        if (credits == 0) return;
        var requested = batch.subList(0, credits);
        cursor = (instruments.indexOf(requested.getLast()) + 1) % instruments.size();
        var updated = new HashMap<>(quotes);
        JsonNode payload = null;
        int responseCode = 0;
        try {
            payload = client.quotes(requested.stream().map(Instrument::requestSymbol).toList());
            if (payload != null) responseCode = payload.path("code").asInt();
        } catch (RestClientException exception) {
            if (exception instanceof RestClientResponseException response) {
                responseCode = response.getStatusCode().value();
            } else {
                log.warn("Twelve Data quote request failed ({})", exception.getClass().getSimpleName());
            }
        }
        boolean rateLimited = responseCode == 429;
        for (var instrument : requested) {
            JsonNode row = payload == null ? null : payload.has("symbol") && requested.size() == 1 ? payload
                    : payload.path(instrument.requestSymbol());
            if (row != null && row.isMissingNode()) row = payload.path(instrument.symbol());
            boolean rowLimited = responseCode == 429 || (row != null && row.path("code").asInt() == 429);
            rateLimited |= rowLimited;
            Quote next = parseQuote(instrument, row);
            var previous = quotes.get(instrument.id());
            if (next == null || (previous != null && previous.quote() != null
                    && next.timestamp().isBefore(previous.quote().timestamp()))) {
                updated.put(instrument.id(), new CachedQuote(previous == null ? null : previous.quote(),
                        previous == null ? null : previous.fxQuote(), now,
                        rowLimited ? "Rate limited" : "Unavailable"));
            } else {
                updated.put(instrument.id(), new CachedQuote(next, instrument.forex() ? fxQuote(next, row) : null, now, null));
            }
        }
        if (rateLimited) {
            exhaustMinute();
            log.warn("Twelve Data quote request hit a provider credit limit (429)");
        } else if (responseCode >= 400) {
            log.warn("Twelve Data quote request was rejected (code {})", responseCode);
        }
        quotes = Map.copyOf(updated);
    }

    Snapshot snapshot() {
        if (!client.enabled()) return new Snapshot(false, List.of());
        var current = quotes;
        Instant now = Instant.now();
        return new Snapshot(true, instruments.stream().filter(instrument -> !instrument.forex()).map(instrument -> {
            var cached = current.get(instrument.id());
            return new Row(instrument.id(), instrument.label(), instrument.group(), instrument.unit(),
                    status(instrument, cached, now), cached == null ? null : cached.quote());
        }).toList());
    }

    List<FxRow> forex() {
        if (!client.enabled()) return List.of();
        Instant now = Instant.now();
        forexViewedAt = now;
        var current = quotes;
        return instruments.stream().filter(Instrument::forex).map(instrument -> {
            var cached = current.get(instrument.id());
            return new FxRow(instrument.id(), instrument.symbol(), instrument.symbol().substring(0, 3), instrument.unit(),
                    instrument.unit().equals("JPY") ? 2 : 4, status(instrument, cached, now),
                    cached == null ? null : cached.fxQuote());
        }).toList();
    }

    FxHistory forexHistory(String id, FxInterval interval) {
        var instrument = instruments.stream().filter(item -> item.forex() && item.id().equals(id))
                .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        var quote = quotes.get(id);
        var candles = cachedHistory(fxHistories, new FxHistoryKey(id, interval), instrument, interval.providerInterval,
                interval == FxInterval.D1 ? 370 : 1024, interval == FxInterval.D1 ? 1800 : 60,
                payload -> parseForexBars(payload, instrument.symbol(), interval, quote == null ? null : quote.fxQuote()));
        return new FxHistory(id, instrument.symbol(), interval, candles);
    }

    public PortfolioData.Quote portfolioQuote(String instrumentId) {
        if (!client.enabled()) return null;
        var current = quotes;
        for (var instrument : instruments) {
            if (instrument.forex() || !"USD".equals(instrument.unit())
                    || !(instrumentId.equals(instrument.exchange() + ":" + instrument.symbol())
                            || instrumentId.equals("US:" + instrument.symbol()))) continue;
            var cached = current.get(instrument.id());
            var quote = cached == null ? null : cached.quote();
            if (quote != null && quote.value().signum() > 0) {
                return new PortfolioData.Quote(quote.value(), quote.timed() ? quote.timestamp() : null, "Twelve Data");
            }
        }
        return null;
    }

    List<Point> history(String id, Range range) {
        var instrument = instruments.stream().filter(item -> !item.forex() && item.id().equals(id) && !item.symbol().isEmpty())
                .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        return cachedHistory(histories, new HistoryKey(id, range), instrument, range.interval, range.size,
                range == Range.DAY ? 300 : 3600, payload -> parseHistory(payload, range));
    }

    private <K, T> List<T> cachedHistory(Map<K, HistoryEntry<T>> cache, K key, Instrument instrument, String interval,
            int size, int ttl, Function<JsonNode, List<T>> parse) {
        if (!client.enabled()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        var entry = cache.compute(key, (ignoredKey, cached) -> {
            Instant now = Instant.now();
            if (cached != null && cached.expires().isAfter(now)) return cached;
            if (reserve(1, now) == 0) return new HistoryEntry<>(null, now.plusSeconds(30));
            try {
                JsonNode payload = client.history(instrument.symbol(), instrument.exchange(), interval, size);
                if (payload != null && payload.path("code").asInt() == 429) exhaustMinute();
                List<T> points = parse.apply(payload);
                if (!points.isEmpty()) {
                    return new HistoryEntry<>(points, now.plusSeconds(ttl));
                }
            } catch (RestClientResponseException exception) {
                if (exception.getStatusCode().value() == 429) exhaustMinute();
            } catch (RestClientException ignored) {
                // Retry after the short failure cache expires.
            }
            return new HistoryEntry<>(null, now.plusSeconds(30));
        });
        if (entry.points() == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        return entry.points();
    }

    private synchronized int reserve(int requested, Instant now) {
        long minute = now.getEpochSecond() / 60;
        long day = minute / 1440;
        if (minute != creditMinute) {
            creditMinute = minute;
            minuteUsed = 0;
        }
        if (day != creditDay) {
            creditDay = day;
            dailyUsed = 0;
        }
        int credits = Math.min(requested, minuteBudget - minuteUsed);
        if (dailyBudget > 0) credits = Math.min(credits, dailyBudget - dailyUsed);
        minuteUsed += credits;
        if (dailyBudget > 0) dailyUsed += credits;
        return credits;
    }

    private synchronized void exhaustMinute() {
        creditMinute = Instant.now().getEpochSecond() / 60;
        minuteUsed = minuteBudget;
    }

    private long refreshAfter(Quote quote) {
        return Boolean.FALSE.equals(quote.marketOpen())
                ? Math.max(300, quoteRefreshSeconds + 300L) : quoteRefreshSeconds;
    }

    private String status(Instrument instrument, CachedQuote cached, Instant now) {
        if (cached == null) return "Unavailable";
        if (cached.quote() == null) return cached.failure();
        if (cached.failure() != null || cached.checkedAt().plusSeconds(refreshAfter(cached.quote()) + 120).isBefore(now)) {
            return "Stale";
        }
        if (Boolean.FALSE.equals(cached.quote().marketOpen())) return "Closed";
        if (cached.quote().timestamp().plusSeconds(quoteRefreshSeconds + 120L + instrument.delayMinutes() * 60L).isBefore(now)) {
            return "Stale";
        }
        if (!cached.quote().timed()) return "As reported";
        return instrument.delayMinutes() > 0 ? "Delayed" : "Latest";
    }

    private static Quote parseQuote(Instrument instrument, JsonNode row) {
        if (row == null || "error".equals(row.path("status").asText())
                || !instrument.symbol().equalsIgnoreCase(row.path("symbol").asText())
                || (instrument.forex() && !forexIdentity(row, instrument.symbol()))
                || (!instrument.forex() && instrument.unit().equals("USD") && (!"USD".equals(row.path("currency").asText())
                || !instrument.exchange().equalsIgnoreCase(row.path("exchange").asText())))) return null;
        long lastQuote = row.path("last_quote_at").asLong();
        long timestamp = lastQuote > 0 ? lastQuote : row.path("timestamp").asLong();
        BigDecimal value = decimal(row, "close");
        BigDecimal change = decimal(row, "percent_change");
        if (value == null || (instrument.forex() ? value.signum() <= 0 : change == null)
                || timestamp <= 0 || timestamp > 32_503_680_000L) return null;
        JsonNode open = row.path("is_market_open");
        return new Quote(value, change, Instant.ofEpochSecond(timestamp), lastQuote > 0,
                row.path("name").asText(), row.path("exchange").asText(), decimal(row, "low"),
                decimal(row, "high"), open.isBoolean() ? open.asBoolean() : null);
    }

    private static boolean forexIdentity(JsonNode meta, String symbol) {
        String type = meta.path("type").asText();
        return symbol.equals(meta.path("symbol").asText())
                && (type.isEmpty() || "Physical Currency".equalsIgnoreCase(type));
    }

    private static FxQuote fxQuote(Quote quote, JsonNode row) {
        BigDecimal low = positive(row, "low");
        BigDecimal high = positive(row, "high");
        boolean range = low != null && high != null && low.compareTo(high) <= 0;
        LocalDate session = null;
        try {
            session = LocalDate.parse(row.path("datetime").asText());
        } catch (java.time.DateTimeException ignored) {
            // A quote may omit its daily observation date.
        }
        long epoch = row.path("timestamp").asLong();
        Instant sessionStart = session != null && epoch > 0 && epoch < 32_503_680_000L ? Instant.ofEpochSecond(epoch) : null;
        return new FxQuote(quote.value(), quote.timestamp(), session, sessionStart, quote.sessionChangePercent(),
                positive(row, "bid"), positive(row, "ask"), range ? low : null, range ? high : null);
    }

    static List<FxBar> parseForexBars(JsonNode payload, String symbol, FxInterval interval, FxQuote quote) {
        if (payload == null || !payload.path("values").isArray()) return List.of();
        var meta = payload.path("meta");
        if (!forexIdentity(meta, symbol) || !interval.providerInterval.equals(meta.path("interval").asText())) return List.of();
        ZoneId sessionZone = null;
        try {
            sessionZone = ZoneId.of(meta.path("exchange_timezone").asText());
        } catch (java.time.DateTimeException ignored) {
            // Physical currency responses can omit the exchange timezone.
        }
        // Use the provider's daily quote timestamp to align its date labels with UTC when no zone is supplied.
        long sessionOffset = quote != null && quote.sessionStart() != null ? java.time.Duration.between(
                quote.session().atStartOfDay(ZoneOffset.UTC).toInstant(), quote.sessionStart()).toSeconds() : 0;
        if (Math.abs(sessionOffset) >= 86400) sessionOffset = 0;
        var candles = new TreeMap<Instant, FxBar>();
        for (JsonNode row : payload.path("values")) {
            try {
                String datetime = row.path("datetime").asText();
                boolean daily = interval == FxInterval.D1;
                var date = daily ? LocalDate.parse(datetime) : null;
                Instant start = daily ? forexDayStart(date, sessionZone, sessionOffset)
                        : LocalDateTime.parse(datetime.replace(' ', 'T')).toInstant(ZoneOffset.UTC);
                if (!daily) date = sessionZone == null ? start.minusSeconds(sessionOffset).atZone(ZoneOffset.UTC).toLocalDate()
                        : start.atZone(sessionZone).toLocalDate();
                var open = positive(row, "open");
                var high = positive(row, "high");
                var low = positive(row, "low");
                var close = positive(row, "close");
                if (open == null || high == null || low == null || close == null
                        || high.compareTo(open.max(close)) < 0 || low.compareTo(open.min(close)) > 0) continue;
                var end = daily ? forexDayStart(date.plusDays(1), sessionZone, sessionOffset) : start.plusSeconds(interval.seconds);
                var volume = decimal(row, "volume");
                candles.putIfAbsent(start, new FxBar(start, end, date, open, high, low, close,
                        volume != null && volume.signum() >= 0 ? volume : null));
            } catch (java.time.DateTimeException ignored) {
                // Skip malformed timestamps without filling gaps.
            }
        }
        return List.copyOf(candles.values());
    }

    private static Instant forexDayStart(LocalDate date, ZoneId zone, long offset) {
        return zone == null ? date.atStartOfDay(ZoneOffset.UTC).toInstant().plusSeconds(offset) : date.atStartOfDay(zone).toInstant();
    }

    private static BigDecimal positive(JsonNode row, String field) {
        var value = decimal(row, field);
        return value != null && value.signum() > 0 ? value : null;
    }

    static List<Point> parseHistory(JsonNode payload, Range range) {
        if (payload == null || !payload.path("values").isArray()) return List.of();
        var points = new ArrayList<Point>();
        for (JsonNode row : payload.path("values")) {
            BigDecimal value = decimal(row, "close");
            if (value == null) continue;
            try {
                String date = row.path("datetime").asText();
                Instant timestamp = date.length() == 10 ? LocalDate.parse(date).atStartOfDay(ZoneOffset.UTC).toInstant()
                        : LocalDateTime.parse(date.replace(' ', 'T')).toInstant(ZoneOffset.UTC);
                points.add(new Point(timestamp, value));
            } catch (java.time.DateTimeException ignored) {
                // Ignore malformed bars.
            }
        }
        points.sort(Comparator.comparing(Point::timestamp));
        if (range != Range.DAY || points.isEmpty()) return List.copyOf(points);
        try {
            ZoneId zone = ZoneId.of(payload.path("meta").path("exchange_timezone").asText());
            LocalDate session = points.getLast().timestamp().atZone(zone).toLocalDate();
            return points.stream().filter(point -> point.timestamp().atZone(zone).toLocalDate().equals(session)).toList();
        } catch (java.time.DateTimeException ignored) {
            return List.of();
        }
    }

    private static BigDecimal decimal(JsonNode row, String field) {
        try {
            return new BigDecimal(row.path(field).asText());
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    enum Range {
        DAY("5min", 288), WEEK("1day", 5), MONTH("1day", 22), QUARTER("1day", 66),
        YEAR("1week", 53), ALL("1month", 60);

        private final String interval;
        private final int size;

        Range(String interval, int size) {
            this.interval = interval;
            this.size = size;
        }
    }

    private record Instrument(String id, String label, String group, String unit, String symbol, String exchange,
                              int delayMinutes) {
        boolean forex() { return "forex".equals(group); }
        String requestSymbol() {
            return exchange.isEmpty() ? symbol : symbol + ":" + exchange;
        }
    }

    enum FxInterval {
        M1("1min", 60), M5("5min", 300), M15("15min", 900), M30("30min", 1800), H1("1h", 3600), D1("1day", 86400);

        private final String providerInterval;
        private final int seconds;

        FxInterval(String providerInterval, int seconds) {
            this.providerInterval = providerInterval;
            this.seconds = seconds;
        }
    }

    private record CachedQuote(Quote quote, FxQuote fxQuote, Instant checkedAt, String failure) {}
    private record HistoryKey(String id, Range range) {}
    private record FxHistoryKey(String id, FxInterval interval) {}
    private record HistoryEntry<T>(List<T> points, Instant expires) {}
    record FxRow(String id, String instrumentId, String base, String currency, int precision, String status, FxQuote quote) {}
    record FxQuote(BigDecimal value, Instant timestamp, LocalDate session, Instant sessionStart, BigDecimal changePercent,
                   BigDecimal bid, BigDecimal ask, BigDecimal low, BigDecimal high) {}
    record FxBar(Instant start, Instant end, LocalDate session, BigDecimal open, BigDecimal high, BigDecimal low,
                 BigDecimal close, BigDecimal volume) {}
    record FxHistory(String id, String instrumentId, FxInterval interval, List<FxBar> candles) {}
    record Snapshot(boolean enabled, List<Row> rows) {}
    record Row(String id, String label, String group, String unit, String status, Quote quote) {}
    @Schema(name = "TwelveDataQuote", description = "Latest cached Twelve Data quote in the watchlist row unit.")
    record Quote(BigDecimal value, BigDecimal sessionChangePercent, Instant timestamp, boolean timed,
                 String name, String exchange, BigDecimal low, BigDecimal high, Boolean marketOpen) {}
    @Schema(name = "TwelveDataHistoryPoint", description = "Timestamp and close value for a Twelve Data chart.")
    record Point(Instant timestamp, BigDecimal value) {}
}
