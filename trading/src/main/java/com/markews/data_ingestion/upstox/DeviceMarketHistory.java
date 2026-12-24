package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol;
import com.markews.data_ingestion.upstox.DeviceMarketService.Contract;
import com.markews.data_ingestion.upstox.DeviceMarketService.Quote;
import io.micrometer.core.instrument.MeterRegistry;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

@Service
class DeviceMarketHistory {
    @io.swagger.v3.oas.annotations.media.Schema(name = "DevicePoint")
    record Point(long timestamp, BigDecimal price) {}
    @io.swagger.v3.oas.annotations.media.Schema(name = "DeviceSeries")
    record Series(Symbol symbol, LocalDate sessionDate, Contract contract, String interval, List<Point> points) {}
    @io.swagger.v3.oas.annotations.media.Schema(name = "DeviceHistory")
    record History(String epoch, long sequence, List<Series> instruments) {}
    private record Cached(Contract contract, LocalDate date, Instant until, List<Point> points) {}

    private static final Logger LOG = LoggerFactory.getLogger(DeviceMarketHistory.class);
    private final UpstoxMarkets market;
    private final UpstoxIndices indices;
    private final MeterRegistry metrics;
    private final Map<Symbol, Cached> cache = new ConcurrentHashMap<>();

    DeviceMarketHistory(UpstoxMarkets market, UpstoxIndices indices, MeterRegistry metrics) {
        this.market = market;
        this.indices = indices;
        this.metrics = metrics;
    }

    History history(DeviceMarketService.Frame frame, int limit) {
        return new History(frame.epoch(), frame.sequence(), frame.instruments().stream().map(quote -> {
            List<Point> points = List.of();
            var date = quote.sessionDate();
            if (date != null && (quote.contract() != null || quote.symbol().unit == null)) {
                try {
                    var result = cache.compute(quote.id(), (id, cached) -> load(quote, frame.serverTime().toInstant(), cached));
                    points = result.points();
                } catch (RuntimeException failure) {
                    LOG.warn("Device history unavailable symbol={} reason={}", quote.id(), failure.getClass().getSimpleName());
                }
            }
            return new Series(quote.id(), date, quote.contract(), "1m", sample(points, limit));
        }).toList());
    }

    private Cached load(Quote q, Instant now, Cached cached) {
        if (cached != null && now.isBefore(cached.until()) && Objects.equals(cached.contract(), q.contract())
                && q.sessionDate().equals(cached.date())) {
            metrics.counter("device.market.cache.hits").increment();
            return cached;
        }
        metrics.counter("device.market.cache.misses").increment();
        var symbol = q.symbol();
        var instrument = market.deviceInput(symbol.id, symbol.segment(), now).instrument();
        var raw = new ArrayList<Point>();
        if (DeviceMarketService.valid(symbol, instrument, sessionDate(now)) &&
                (q.contract() == null || q.contract().instrumentKey().equals(instrument.instrumentKey())
                        && q.contract().expiry().equals(instrument.contract().expiry()))) {
            // The on-demand cache feeds the same state as restored SENSEX checkpoints.
            if (symbol == Symbol.SENSEX && !instrument.minuteCandles()) {
                indices.minute(instrument.id());
            }
            var snapshot = market.deviceCandles(instrument);
            if (q.sessionDate().equals(snapshot.session())) {
                snapshot.candles().forEach(bar -> raw.add(new Point(bar.start(), bar.close())));
            }
        }
        var windows = market.deviceSessions(symbol.exchange, q.sessionDate());
        var points = normalize(raw, q.sessionDate(), now, windows);
        return new Cached(q.contract(), q.sessionDate(), now.plusSeconds(points.isEmpty() ? 5 : 25), points);
    }

    static List<Point> normalize(List<Point> points, LocalDate day, Instant now,
                                 List<UpstoxMcxContracts.SessionWindow> windows) {
        var sorted = new TreeMap<Long, Point>();
        for (var point : points) {
            var time = Instant.ofEpochMilli(point.timestamp());
            if (point.timestamp() <= 0 || !DeviceMarketService.positive(point.price()) || time.isAfter(now)
                    || !sessionDate(time).equals(day)) continue;
            if (windows == null || windows.stream().anyMatch(w -> w.contains(time))) sorted.put(point.timestamp(), point);
        }
        return List.copyOf(sorted.values());
    }

    // Reserve both endpoints and retain extrema in their original order in every bucket.
    static List<Point> sample(List<Point> sorted, int limit) {
        if (sorted.size() <= limit) return sorted;
        int buckets = (limit - 2) / 2;
        var result = new ArrayList<Point>(limit);
        result.add(sorted.getFirst());
        for (int i = 0; i < buckets; i++) {
            int from = 1 + i * (sorted.size() - 2) / buckets;
            int to = 1 + (i + 1) * (sorted.size() - 2) / buckets;
            int min = from, max = from;
            for (int j = from + 1; j < to; j++) {
                if (sorted.get(j).price().compareTo(sorted.get(min).price()) < 0) min = j;
                if (sorted.get(j).price().compareTo(sorted.get(max).price()) >= 0) max = j;
            }
            result.add(sorted.get(Math.min(min, max)));
            if (min != max) result.add(sorted.get(Math.max(min, max)));
        }
        result.add(sorted.getLast());
        return List.copyOf(result);
    }
}
