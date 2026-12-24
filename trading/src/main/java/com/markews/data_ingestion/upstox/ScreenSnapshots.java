package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.LoggerFactory;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import static com.markews.data_ingestion.upstox.ScreenMetrics.Day;

@Service
class ScreenSnapshots {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final String COLLECTION = "stock_screener_snapshots";
    private static final org.slf4j.Logger LOG = LoggerFactory.getLogger(ScreenSnapshots.class);
    private final UpstoxScreener screener;
    private final UpstoxScreenerHistory history;
    private final UpstoxStocks stocks;
    private final UpstoxClient client;
    private final MongoTemplate db;
    private final Map<String, Enrichment> cache = new ConcurrentHashMap<>();
    private final Map<String, Indicators> indicators = new HashMap<>();
    private volatile List<Map<String, Object>> rows = List.of();
    private volatile Instant activeUntil = Instant.EPOCH;
    private Instant refreshAt = Instant.EPOCH;
    private boolean loaded;
    private final Map<String, Instant> retry = new ConcurrentHashMap<>();

    ScreenSnapshots(UpstoxScreener screener, UpstoxScreenerHistory history, UpstoxStocks stocks,
                    UpstoxClient client, MongoTemplate db) {
        this.screener = screener;
        this.history = history;
        this.stocks = stocks;
        this.client = client;
        this.db = db;
    }

    record Enrichment(@Id String id, Map<String, Double> fundamentals, List<Day> candles,
                      Instant fetchedAt, Instant fundamentalsAt, List<Report> reports) {}
    record Report(LocalDate date, double revenue, double profit) {
        UpstoxStocks.Quarter quarter() {
            return new UpstoxStocks.Quarter(date, java.math.BigDecimal.valueOf(revenue), java.math.BigDecimal.valueOf(profit));
        }
    }

    static List<Report> mergeReports(List<Report> stored, List<UpstoxStocks.Quarter> updates) {
        var merged = new TreeMap<LocalDate, Report>(Comparator.reverseOrder());
        if (stored != null) stored.forEach(r -> merged.put(r.date(), r));
        for (var r : updates)
            merged.put(r.periodEnd(), new Report(r.periodEnd(), r.revenue().doubleValue(), r.netProfit().doubleValue()));
        return merged.values().stream().limit(24).toList();
    }

    static List<Day> mergeDays(List<Day> stored, List<UpstoxMarketState.Bar> updates) {
        if (updates.isEmpty()) return stored;
        var incoming = updates.stream().map(Day::fromBar).toList();
        if (stored.isEmpty()) return incoming;
        var first = incoming.getFirst().date();
        var last = incoming.getLast().date();
        if (last.isBefore(stored.getLast().date())) return stored;
        // Do not splice incompatible adjusted and unadjusted price histories.
        var overlap = stored.stream().filter(d -> d.date().equals(first)).findFirst();
        if (overlap.isEmpty() || Double.compare(overlap.get().close(), incoming.getFirst().close()) != 0)
            return incoming;
        var days = new ArrayList<Day>();
        stored.stream().filter(d -> d.date().isBefore(first) && !d.date().isBefore(last.minusYears(5).minusDays(7)))
                .forEach(days::add);
        days.addAll(incoming);
        return List.copyOf(days);
    }
    private record Indicators(LocalDate last, int count, Map<String, Double> fields, List<Double> spark) {}

    // One immutable publication serves all searches, sorts, plotted dimensions and exports.
    synchronized List<Map<String, Object>> snapshot() {
        var now = Instant.now();
        activeUntil = now.plusSeconds(90);
        if (now.isBefore(refreshAt)) return rows;
        var batch = screener.batch(UpstoxScreener.Universe.ALL, now);
        var sessions = history.snapshot(now);
        var next = new ArrayList<Map<String, Object>>();
        for (var quote : batch.rows()) {
            var stock = quote.stock();
            var row = new HashMap<String, Object>();
            row.put("id", stock.id());
            row.put("quoteId", stock.quoteId());
            row.put("isin", quote.isin());
            row.put("symbol", stock.symbol());
            row.put("exchange", stock.exchange());
            row.put("company", stock.name());
            row.put("supported", "SUPPORTED".equals(stock.status()));
            row.put("derivatives", stock.derivatives() ? "Yes" : "No");
            row.put("sector", quote.sector());
            row.put("industry", quote.industry());
            row.put("price", quote.ltp());
            row.put("timestamp", quote.timestamp());
            row.put("stale", quote.stale());
            row.put("volume", quote.volume());
            row.put("changePct", quote.changePercent());
            row.put("relative", quote.relativeVolume());
            row.put("high", quote.highDistance());
            row.put("low", quote.lowDistance());
            if (quote.marketCap() != null) {
                row.put("marketCap", quote.marketCap().movePointLeft(7));
                row.put("capDate", batch.date());
            }
            if (quote.tradedValue() != null && quote.volume() != null && quote.volume() > 0)
                row.put("vwap", quote.tradedValue().doubleValue() / quote.volume());
            if (quote.ltp() != null && quote.changePercent() != null && quote.changePercent().doubleValue() > -100) {
                double pct = quote.changePercent().doubleValue();
                row.put("change", quote.ltp().doubleValue() * pct / (100 + pct));
            }
            var cached = cache.get(stock.id());
            if (cached != null) {
                row.putAll(cached.fundamentals());
                if (cached.fundamentalsAt() != null) row.put("fundamentalsAt", cached.fundamentalsAt().toEpochMilli());
            }
            var days = new ArrayList<Day>();
            if (cached != null) days.addAll(cached.candles());
            if (stock.exchange().equals("NSE")) {
                String key = "NSE_EQ|" + quote.isin();
                for (var session : sessions) {
                    var bar = session.equities().get(key);
                    if (bar == null || !days.isEmpty() && !session.date().isAfter(days.getLast().date())) continue;
                    if (!days.isEmpty() && days.getLast().date().plusDays(10).isBefore(session.date())) days.clear();
                    days.add(new Day(session.date(), bar.high().doubleValue(), bar.low().doubleValue(), bar.price().doubleValue()));
                }
            }
            if (!days.isEmpty()) {
                var last = days.getLast().date();
                var stats = indicators.get(stock.id());
                if (stats == null || !last.equals(stats.last()) || days.size() != stats.count()) {
                    stats = new Indicators(last, days.size(), telemetry.technicals(() -> ScreenMetrics.technicals(days)),
                            days.stream().filter(d -> !d.date().isBefore(last.minusMonths(1))).map(Day::close).toList());
                    indicators.put(stock.id(), stats);
                }
                row.put("technicalDate", last);
                row.putAll(stats.fields());
                row.put("spark", stats.spark());
                if (quote.ltp() == null) {
                    row.put("price", days.getLast().close());
                    row.put("stale", true);
                    row.put("timestamp", last.atTime(15, 30).atZone(ZoneId.of("Asia/Kolkata")).toInstant().toEpochMilli());
                    if (days.size() > 1) {
                        double previous = days.get(days.size() - 2).close();
                        double change = days.getLast().close() - previous;
                        row.put("change", change);
                        row.put("changePct", change * 100 / previous);
                    }
                }
            }
            row.values().removeIf(Objects::isNull);
            next.add(row);
        }
        ScreenMetrics.scores(next);
        rows = List.copyOf(next);
        refreshAt = now.plusSeconds(next.isEmpty() ? 1 : 5);
        return rows;
    }

    // Only warm recently used screens. Keep provider access off the query and scheduling threads.
    private final java.util.concurrent.atomic.AtomicBoolean busy = new java.util.concurrent.atomic.AtomicBoolean();

    @Scheduled(fixedDelay = 5000)
    void refresh() {
        if (Instant.now().isAfter(activeUntil) || !busy.compareAndSet(false, true)) return;
        TraceTasks.startVirtual(() -> {
            try {
                if (!loaded) {
                    db.findAll(Enrichment.class, COLLECTION).forEach(item -> cache.put(item.id(), item));
                    loaded = true;
                }
                if (!client.enabled()) return;
                var cutoff = Instant.now().minus(Duration.ofHours(18));
                var pending = rows.stream().filter(row -> Boolean.TRUE.equals(row.get("supported")))
                        .filter(row -> Instant.now().isAfter(retry.getOrDefault(row.get("id"), Instant.EPOCH)))
                        .filter(row -> !cache.containsKey(row.get("id")) || cache.get(row.get("id")).fetchedAt().isBefore(cutoff))
                        .sorted(Comparator.comparingDouble(row -> -((Number) row.getOrDefault("marketCap", 0)).doubleValue()))
                        .limit(5).toList();
                if (pending.isEmpty()) return;
                var refreshed = new HashMap<String, Enrichment>();
                var bulk = db.bulkOps(BulkOperations.BulkMode.UNORDERED, COLLECTION);
                for (var row : pending) {
                    var id = (String) row.get("id");
                    retry.put(id, Instant.now().plusSeconds(120));
                    var previous = cache.get(id);
                    var now = Instant.now();
                    var ratios = stocks.ratios(id);
                    var updates = stocks.financials(id);
                    var reports = mergeReports(previous == null ? null : previous.reports(), updates);
                    var fields = ScreenMetrics.fundamentals(ratios, reports.stream().map(Report::quarter).toList());
                    var candles = mergeDays(previous == null ? List.of() : previous.candles(), stocks.daily(id));
                    var next = new Enrichment(id, fields.isEmpty() && previous != null ? previous.fundamentals() : fields,
                            candles, now, ratios.isEmpty() && updates.isEmpty() ? previous == null ? null : previous.fundamentalsAt() : now,
                            reports);
                    refreshed.put(id, next);
                    bulk.upsert(Query.query(Criteria.where("_id").is(id)), new Update()
                            .set("fundamentals", next.fundamentals()).set("fundamentalsAt", next.fundamentalsAt())
                            .set("reports", reports).set("candles", candles).set("fetchedAt", next.fetchedAt()));
                    Thread.sleep(350);
                }
                bulk.execute();
                cache.putAll(refreshed);
                refreshed.keySet().forEach(retry::remove);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (RuntimeException failure) {
                LOG.warn("Screener cache refresh unavailable: {}", failure.getClass().getSimpleName());
            } finally {
                busy.set(false);
            }
        });
    }
}
