package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import jakarta.annotation.PreDestroy;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.zip.ZipInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/** NSE end-of-day reports shared by the equity screener and stock pages. */
@Component
class UpstoxScreenerHistory {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger LOG = LoggerFactory.getLogger(UpstoxScreenerHistory.class);
    // A calendar month plus enough preceding sessions to cover exchange holidays.
    private static final int HISTORY_DAYS = 45;
    private static final DateTimeFormatter PRESS_DATE = DateTimeFormatter.ofPattern("ddMMyy", Locale.ROOT);
    private static final DateTimeFormatter CAP_DATE = DateTimeFormatter.ofPattern("ddMMyyyy", Locale.ROOT);
    private static final DateTimeFormatter TRADE_DATE = DateTimeFormatter.ofPattern("dd MMM yyyy", Locale.ENGLISH);
    private final UpstoxIndices.Cache<String, MarketCaps> caps = new UpstoxIndices.Cache<>();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private volatile List<Session> published = List.of();
    private Instant retryAt = Instant.EPOCH;
    private Thread loader;
    private boolean stopped;

    List<Session> snapshot(Instant now) {
        return read(now).sessions();
    }

    synchronized Snapshot read(Instant now) {
        if (!stopped && loader == null && !now.isBefore(retryAt)) {
            loader = TraceTasks.startVirtual(() -> refresh(now));
        }
        return new Snapshot(published, loader != null);
    }

    private void refresh(Instant now) {
        boolean success = false;
        boolean completed = false;
        var sessions = new TreeMap<LocalDate, Session>();
        try {
            var latest = latestReportDate(now);
            var cached = new HashMap<LocalDate, Session>();
            published.forEach(session -> cached.put(session.date(), session));
            for (int offset = 0; offset < HISTORY_DAYS; offset++) {
                var date = latest.minusDays(offset);
                // Publish a verified sequence so an archive failure cannot create a false previous session.
                var session = cached.get(date);
                if (session == null) session = load(date);
                if (session != null) sessions.put(date, session);
            }
            success = sessions.containsKey(latest);
            completed = true;
        } catch (IOException failure) {
            LOG.debug("NSE daily equity archive unavailable", failure);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } finally {
            synchronized (this) {
                if (completed || published.isEmpty() || !sessions.isEmpty()
                        && !sessions.lastKey().isBefore(published.getLast().date())
                        && !sessions.firstKey().isAfter(published.getFirst().date())) {
                    published = List.copyOf(sessions.values());
                }
                retryAt = Instant.now().plus(success ? Duration.ofHours(2) : Duration.ofMinutes(15));
                loader = null;
            }
        }
    }

    private static LocalDate latestReportDate(Instant now) {
        var dateTime = now.atZone(IST);
        return dateTime.toLocalTime().isBefore(LocalTime.of(18, 0))
                ? dateTime.toLocalDate().minusDays(1) : dateTime.toLocalDate();
    }

    MarketCaps marketCaps(Instant now) {
        return caps.read("NSE", Duration.ofMinutes(30), Duration.ofDays(4), MarketCaps.EMPTY, () -> {
            var latest = latestReportDate(now);
            // Weekends, holidays and a delayed press file can all return 404.
            for (int offset = 0; offset < 7; offset++) {
                var date = latest.minusDays(offset);
                try (var body = archive("/archives/equities/bhavcopy/pr/PR" + date.format(PRESS_DATE) + ".zip")) {
                    if (body != null) return parseMarketCaps(date, body);
                }
            }
            throw new IOException("Missing NSE market cap report");
        });
    }

    static MarketCaps parseMarketCaps(LocalDate date, InputStream body) throws IOException {
        var filename = "mcap" + date.format(CAP_DATE) + ".csv";
        try (var zip = new ZipInputStream(body, StandardCharsets.UTF_8)) {
            var entry = zip.getNextEntry();
            while (entry != null && !filename.equalsIgnoreCase(entry.getName())) entry = zip.getNextEntry();
            if (entry == null) throw new IOException("Missing NSE market cap CSV");
            var reader = new BufferedReader(new InputStreamReader(zip, StandardCharsets.UTF_8));
            var header = reader.readLine();
            if (header == null) throw new IOException("Missing NSE market cap header");
            var columns = java.util.Arrays.stream(header.replace("\uFEFF", "").split(",", -1)).map(String::strip).toList();
            int tradeDate = column(columns, "Trade Date"), symbol = column(columns, "Symbol");
            int series = column(columns, "Series"), cap = column(columns, "Market Cap(Rs.)");
            var expected = date.format(TRADE_DATE);
            var values = new HashMap<String, BigDecimal>();
            String line;
            while ((line = reader.readLine()) != null) {
                var row = line.split(",", -1);
                if (row.length != columns.size()) continue;
                var type = row[series].strip();
                // Some roster constituents are REITs, reported under RR by NSE.
                if (!UpstoxStocks.NSE_EQUITY_SERIES.contains(type) && !"RR".equals(type)) continue;
                if (!expected.equalsIgnoreCase(row[tradeDate].strip())) throw new IOException("Wrong NSE market cap session");
                var key = row[symbol].strip();
                try {
                    var value = new BigDecimal(row[cap].strip());
                    if (!key.isEmpty() && value.signum() > 0) values.put(key, value);
                } catch (NumberFormatException ignored) {
                    // A missing value for one security should not discard the report.
                }
            }
            if (values.isEmpty()) throw new IOException("No NSE market caps");
            return new MarketCaps(date, Map.copyOf(values), Instant.now());
        }
    }

    private Session load(LocalDate date) throws IOException, InterruptedException {
        try (var body = archive("/content/cm/BhavCopy_NSE_CM_0_0_0_"
                + date.format(DateTimeFormatter.BASIC_ISO_DATE) + "_F_0000.csv.zip")) {
            return body == null ? null : parseZip(date, body);
        }
    }

    private InputStream archive(String path) throws IOException, InterruptedException {
        var uri = URI.create("https://archives.nseindia.com" + path);
        var response = telemetry.nse.send(http, HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(8))
                .header("Accept", "application/zip, application/octet-stream")
                .build(), HttpResponse.BodyHandlers.ofInputStream());
        if (response.statusCode() == 200) return response.body();
        response.body().close();
        if (response.statusCode() == 404) return null;
        throw new IOException("NSE archive returned HTTP " + response.statusCode());
    }

    static Session parseZip(LocalDate date, InputStream body) throws IOException {
        try (var zip = new ZipInputStream(body, StandardCharsets.UTF_8)) {
            var entry = zip.getNextEntry();
            if (entry == null || !entry.getName().endsWith(".csv")) throw new IOException("Missing NSE archive CSV");
            var reader = new BufferedReader(new InputStreamReader(zip, StandardCharsets.UTF_8));
            var header = reader.readLine();
            if (header == null) throw new IOException("Missing NSE archive header");
            var columns = List.of(header.replace("\uFEFF", "").split(",", -1));
            int tradeDate = column(columns, "TradDt"), isin = column(columns, "ISIN");
            int series = column(columns, "SctySrs"), close = column(columns, "ClsPric");
            int volume = column(columns, "TtlTradgVol");
            int high = column(columns, "HghPric"), low = column(columns, "LwPric");
            Map<String, Close> equities = new HashMap<>();
            Map<String, Integer> seriesPriority = new HashMap<>();
            String line;
            while ((line = reader.readLine()) != null) {
                var row = line.split(",", -1);
                if (row.length < columns.size() || !row[isin].matches("IN[A-Z0-9]{10}")) continue;
                int priority = switch (row[series]) {
                    case "EQ" -> 3;
                    case "BE" -> 2;
                    case "RR" -> 1;
                    default -> 0;
                };
                var key = "NSE_EQ|" + row[isin];
                if (priority <= seriesPriority.getOrDefault(key, 0)) continue;
                if (!date.toString().equals(row[tradeDate])) throw new IOException("Wrong NSE archive session");
                try {
                    var price = new BigDecimal(row[close]);
                    var shares = Long.parseLong(row[volume]);
                    var highPrice = new BigDecimal(row[high]);
                    var lowPrice = new BigDecimal(row[low]);
                    if (lowPrice.signum() > 0 && price.compareTo(lowPrice) >= 0 && highPrice.compareTo(price) >= 0
                            && shares >= 0) {
                        equities.put(key, new Close(price, shares, highPrice, lowPrice));
                        seriesPriority.put(key, priority);
                    }
                } catch (NumberFormatException ignored) {
                    // An individual security can have a missing close or volume.
                }
            }
            if (equities.isEmpty()) throw new IOException("NSE archive contains no cash equities");
            return new Session(date, Map.copyOf(equities));
        }
    }

    private static int column(List<String> columns, String name) throws IOException {
        int index = columns.indexOf(name);
        if (index < 0) throw new IOException("Missing NSE archive column " + name);
        return index;
    }

    @PreDestroy
    synchronized void close() {
        stopped = true;
        if (loader != null) loader.interrupt();
        http.shutdownNow();
    }

    record MarketCaps(LocalDate date, Map<String, BigDecimal> bySymbol, Instant fetchedAt) {
        static final MarketCaps EMPTY = new MarketCaps(null, Map.of(), Instant.EPOCH);

        BigDecimal value(UpstoxStocks.Listing stock) {
            return "NSE".equals(stock.exchange()) && !stock.etf() && "SUPPORTED".equals(stock.status())
                    ? bySymbol.get(stock.symbol()) : null;
        }
    }

    record Session(LocalDate date, Map<String, Close> equities) {}
    record Close(BigDecimal price, long volume, BigDecimal high, BigDecimal low) {}
    record Snapshot(List<Session> sessions, boolean loading) {}
}
