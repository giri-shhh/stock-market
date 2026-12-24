package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxCommodityData.freshness;
import static com.markews.data_ingestion.upstox.UpstoxCommodityData.percent;
import static com.markews.data_ingestion.upstox.UpstoxCommodityStore.start;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxClient.CandleBatch;
import com.markews.data_ingestion.upstox.UpstoxClient.ProviderResponse;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.*;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Commodity;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

import static org.springframework.http.HttpStatus.NOT_FOUND;

@Service
class UpstoxCommodities {
    static final String QUOTE_EVENT = "MARKET_QUOTE_UPDATED";
    static final String STATUS_EVENT = "market-quote-status";
    private static final Logger LOG = LoggerFactory.getLogger(UpstoxCommodities.class);
    private static final Duration SCHEDULE_LIFETIME = Duration.ofDays(7);
    private final UpstoxClient client;
    private final UpstoxCommodityStore store;
    private final BitcoinMarketStreamService stream;
    private final MeterRegistry meters;
    private final Clock clock;
    private final Map<String, Asset> assets;
    private volatile boolean socketConnected;
    private volatile boolean storageAvailable;
    private Instant nextStorage = Instant.EPOCH;
    private Instant nextCatalog = Instant.EPOCH;
    private long catalogFailures;
    private boolean indexesReady;

    @Autowired
    UpstoxCommodities(UpstoxClient client, UpstoxCommodityStore store, BitcoinMarketStreamService stream,
                      MeterRegistry meters, UpstoxWatchlist config) {
        this(client, store, stream, meters, config, Clock.systemUTC());
    }

    UpstoxCommodities(UpstoxClient client, UpstoxCommodityStore store, BitcoinMarketStreamService stream,
                      MeterRegistry meters, UpstoxWatchlist config, Clock clock) {
        this.client = client;
        this.store = store;
        this.stream = stream;
        this.meters = meters;
        this.clock = clock;
        var configured = new HashMap<String, Asset>();
        config.commodities().forEach((id, commodity) -> {
            if (commodity.enabled()) configured.put(id, new Asset(id, commodity, client.enabled()));
        });
        assets = Map.copyOf(configured);
        meters.gauge("upstox.global.websocket.connected", this, value -> value.socketConnected ? 1 : 0);
        assets.values().forEach(asset -> {
            var tags = List.of(io.micrometer.core.instrument.Tag.of("symbol", asset.config.symbol()));
            meters.gauge("upstox.global.quote.age.seconds", tags, asset, value -> value.quoteAge(clock.instant()));
            meters.gauge("upstox.global.ingestion.last.success", tags, asset, Asset::lastIngestion);
        });
    }

    List<Instrument> subscriptions() {
        return assets.values().stream().filter(asset -> asset.config.preferredTransport() == Transport.WEBSOCKET)
                .map(asset -> asset.instrument).toList();
    }

    boolean hasAssets() { return !assets.isEmpty(); }

    List<Quote> quotes() {
        var now = clock.instant();
        return assets.values().stream().map(asset -> asset.quote(now)).toList();
    }

    Quote quote(String id) { return asset(id).quote(clock.instant()); }

    Status status(String id) {
        var asset = asset(id);
        var now = clock.instant();
        Transport ingestion = null;
        if (client.enabled() && asset.health != Health.AUTHORIZATION_REQUIRED) {
            if (asset.streamFresh(now, socketConnected)) ingestion = Transport.WEBSOCKET;
            else if (asset.polling(now, socketConnected)) ingestion = Transport.REST_POLLING;
        }
        return new Status(asset.quote(now), asset.health, ingestion, socketConnected, asset.schedule, storageAvailable);
    }

    History history(String id, Interval interval, Range range) {
        var asset = asset(id);
        var now = clock.instant();
        var today = localDate(now);
        var from = interval.align(range.start(today));
        var series = asset.series(interval);
        return series.read(asset.config.instrumentKey(), interval, range, from, today, now, client.enabled());
    }

    Metrics metrics(String id) {
        var asset = asset(id);
        var quote = asset.quote(clock.instant());
        var time = quote.sourceTimestamp();
        if (time != null && quote.source() == Source.CANDLE_CLOSE) time = Interval.MINUTE.end(time);
        return new Metrics(quote.changePercent(),
                change(asset, quote.price(), time, Duration.ofHours(1), Interval.MINUTE, Duration.ofMinutes(3)),
                change(asset, quote.price(), time, Duration.ofDays(1), Interval.HOUR, Duration.ofHours(2)),
                change(asset, quote.price(), time, Duration.ofDays(7), Interval.DAY, Duration.ofHours(30)),
                percent(quote.price(), quote.high()), percent(quote.price(), quote.low()),
                asset.direction(), time);
    }

    private BigDecimal change(Asset asset, BigDecimal price, Instant time, Duration offset, Interval interval,
                              Duration tolerance) {
        if (time == null) return null;
        var target = time.minus(offset);
        var candle = asset.series(interval).atOrBefore(target, interval);
        return candle == null || interval.end(candle.timestamp()).isBefore(target.minus(tolerance))
                ? null : percent(price, candle.close());
    }

    private Asset asset(String id) {
        var asset = assets.get(id);
        if (asset == null) throw new ResponseStatusException(NOT_FOUND, "Unknown commodity");
        return asset;
    }

    void socketConnected(boolean connected) {
        socketConnected = connected;
        if (!connected) assets.values().forEach(asset -> {
            if (asset.config.preferredTransport() == Transport.WEBSOCKET && asset.health == Health.AVAILABLE) {
                asset.health = Health.DEGRADED;
            }
        });
    }

    void reconnect() {
        for (var asset : assets.values()) {
            asset.seed = true;
            asset.series(Interval.MINUTE).recover = true;
            asset.series(Interval.DAY).recover = true;
            asset.series(Interval.HOUR).recover = true;
        }
    }

    void authorizationRequired() {
        assets.values().forEach(asset -> asset.health = Health.AUTHORIZATION_REQUIRED);
    }

    void rateLimited() {
        assets.values().forEach(asset -> asset.health = Health.RATE_LIMITED);
    }

    boolean feed(Instrument instrument, BigDecimal price, BigDecimal previous, Instant source, Instant receivedAt) {
        var asset = assets.get(instrument.id());
        if (asset == null) return false;
        if (source.isAfter(receivedAt.plusSeconds(60))) return true;
        var last = asset.lastStreamTimestamp;
        if (last == null || source.isAfter(last)) asset.lastStreamTimestamp = source;
        asset.health = Health.AVAILABLE;
        accept(asset, new QuoteData(price, previous, null, null, null, null,
                Transport.WEBSOCKET, Source.LAST_TRADE, source, receivedAt, null));
        return true;
    }

    void feedMarket(Market market, Instant at) {
        assets.values().forEach(asset -> {
            if (asset.config.preferredTransport() == Transport.WEBSOCKET) {
                asset.liveMarket = market;
                asset.liveMarketTimestamp = at;
            }
        });
    }

    void refresh(Instant now, BooleanSupplier allowed, Consumer<ProviderResponse> providerError) {
        if (assets.isEmpty() || !client.enabled() || !allowed.getAsBoolean()) return;
        var due = assets.values().stream().filter(asset -> !now.isBefore(asset.nextQuote))
                .filter(asset -> asset.seed || asset.polling(now, socketConnected)).toList();
        if (!due.isEmpty()) {
            for (var asset : due) {
                asset.seed = false;
                asset.nextQuote = now.plus(asset.config.refreshInterval());
            }
            var missing = refreshQuotes(due, now, false, allowed, providerError);
            if (allowed.getAsBoolean()) refreshQuotes(missing, now, true, allowed, providerError);
        }
    }

    private List<Asset> refreshQuotes(List<Asset> due, Instant now, boolean ltp, BooleanSupplier allowed,
                                      Consumer<ProviderResponse> providerError) {
        if (due.isEmpty() || !allowed.getAsBoolean()) return due;
        var selected = due.stream().filter(asset -> !now.isBefore(ltp ? asset.nextLtp : asset.nextFull)).toList();
        if (selected.isEmpty()) return due;
        var missing = new ArrayList<>(due);
        try {
            var instruments = selected.stream().map(asset -> asset.instrument).toList();
            JsonNode rows = measured(ltp ? "ltp" : "quotes", () -> ltp ? client.ltp(instruments) : client.quotes(instruments));
            var received = clock.instant();
            for (var asset : selected) {
                var quote = UpstoxClient.commodityQuote(rows, asset.instrument, received, ltp);
                if (quote != null) {
                    asset.fetched(received);
                    asset.health = Health.AVAILABLE;
                    asset.quoteFailures = 0;
                    accept(asset, quote);
                    if (asset.polling(now, socketConnected)) asset.nextFallback = now.plus(asset.config.refreshInterval());
                    missing.remove(asset);
                } else {
                    asset.nextQuote = now.plus(backoff(++asset.quoteFailures, asset.config.refreshInterval()));
                }
            }
        } catch (IOException | RuntimeException error) {
            if (error instanceof ProviderResponse response && response.status == 400 && selected.size() > 1) {
                for (var asset : selected) {
                    if (refreshQuotes(List.of(asset), now, ltp, allowed, providerError).isEmpty()) missing.remove(asset);
                }
                return missing;
            }
            for (var asset : selected) {
                Duration delay;
                if (error instanceof ProviderResponse response && response.status == 400) {
                    delay = Duration.ofDays(1);
                } else {
                    delay = backoff(++asset.quoteFailures, asset.config.refreshInterval());
                    failure(asset, error, providerError);
                    if (error instanceof ProviderResponse response && (response.status == 401 || response.status == 403)) {
                        missing.remove(asset);
                    }
                }
                if (ltp) asset.nextLtp = now.plus(delay);
                else asset.nextFull = now.plus(delay);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
        return missing;
    }

    void historyCycle(BooleanSupplier allowed, Consumer<ProviderResponse> providerError) {
        var now = clock.instant();
        if (assets.isEmpty()) return;
        if (!now.isBefore(nextStorage)) {
            nextStorage = now.plusSeconds(15);
            checkpoint(now);
        }
        boolean canFetch = client.enabled() && allowed.getAsBoolean();
        if (canFetch && !now.isBefore(nextCatalog)) {
            refreshCatalog(now);
            return;
        }
        var today = localDate(now);
        for (var asset : assets.values()) {
            asset.series(Interval.MINUTE).warm(today.minusDays(1));
            asset.series(Interval.HOUR).warm(today.minusDays(2));
            asset.series(Interval.DAY).warm(today.minusDays(asset.config.historicalBackfillDays()));
        }
        // One bounded history request per pass. Rotate by last attempt so a large chart cannot starve other series.
        var job = assets.values().stream().flatMap(asset -> asset.series.entrySet().stream()
                        .filter(entry -> entry.getValue().due(now))
                        .map(entry -> new Job(asset, entry.getKey(), entry.getValue())))
                .min(Comparator.comparing(jobEntry -> jobEntry.series.lastAttempt)).orElse(null);
        if (job == null) return;
        job.series.lastAttempt = now;
        try {
            updateHistory(job, today, now, () -> canFetch && allowed.getAsBoolean());
            job.series.failures = 0;
        } catch (IOException | RuntimeException error) {
            job.series.retryAt = now.plus(backoff(++job.series.failures, Duration.ofSeconds(20)));
            meters.counter("upstox.global.backfill.failures", "interval", job.interval.id).increment();
            failure(job.asset, error, providerError);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private void checkpoint(Instant now) {
        try {
            if (!indexesReady) {
                store.ensureIndexes();
                indexesReady = true;
            }
            for (var asset : assets.values()) {
                restoreQuote(asset);
                var current = asset.storedQuote();
                if (current != null && !current.data().equals(asset.savedQuote)) {
                    store.saveQuote(asset.config.instrumentKey(), asset.config.symbol(), current.data(),
                            current.lastSuccessfulFetchAt(), asset.config.retentionDays());
                    asset.savedQuote = current.data();
                }
                for (var entry : asset.series.entrySet()) persist(asset, entry.getKey(), entry.getValue());
            }
            storageAvailable = true;
        } catch (RuntimeException failure) {
            storageAvailable = false;
            meters.counter("upstox.global.storage.errors").increment();
            LOG.warn("Upstox commodity checkpoint failed ({})", failure.getClass().getSimpleName());
        }
    }

    private void restoreQuote(Asset asset) {
        if (asset.restored) return;
        var saved = store.quote(asset.config.instrumentKey());
        if (saved != null) {
            asset.restore(saved);
            asset.savedQuote = saved.data();
        }
        asset.restored = true;
    }

    private void persist(Asset asset, Interval interval, Series series) {
        var pending = series.pendingWrites();
        if (!pending.isEmpty()) {
            store.saveCandles(asset.config.instrumentKey(), asset.config.symbol(), interval, pending,
                    asset.config.retentionDays());
            series.saved(pending);
        }
        if (!series.pendingCoverage.isEmpty()) {
            store.cover(asset.config.instrumentKey(), interval, series.pendingCoverage, asset.config.retentionDays());
            series.pendingCoverage.clear();
        }
    }

    private void refreshCatalog(Instant now) {
        try {
            var schedules = measured("catalog", client::globalSchedules);
            for (var asset : assets.values()) {
                var schedule = schedules.get(asset.config.instrumentKey());
                if (schedule != null) {
                    asset.schedule = schedule;
                    asset.scheduleObserved = now;
                }
            }
            catalogFailures = 0;
            nextCatalog = now.plus(Duration.ofDays(1));
        } catch (IOException | RuntimeException error) {
            nextCatalog = now.plus(backoff(++catalogFailures, Duration.ofMinutes(1)));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private void updateHistory(Job job, LocalDate today, Instant now, BooleanSupplier allowed)
            throws IOException, InterruptedException {
        var asset = job.asset;
        var interval = job.interval;
        var series = job.series;
        var from = series.from;
        LocalDate keepFrom = interval.align(today.minusDays(asset.config.retentionDays() - 1L));
        series.prune(keepFrom);
        if (series.restoreNeeded(from) && storageAvailable) {
            var key = asset.config.instrumentKey();
            try {
                series.merge(store.candles(key, interval, from, today), false);
                store.covered(key, interval, from, today, now).forEach(covered ->
                        series.covered.put(LocalDate.parse(covered.day()), covered.expiresAt()));
                series.restoredFrom = from;
            } catch (RuntimeException failure) {
                storageAvailable = false;
                meters.counter("upstox.global.storage.errors").increment();
            }
        }
        if (!allowed.getAsBoolean()) {
            var yesterday = today.minusDays(1);
            boolean archiveCached = from.datesUntil(today).allMatch(day -> series.covers(day, now));
            if (archiveCached) series.completeThrough = yesterday;
            series.currentChecked = series.hasCandleSince(start(interval.align(today)));
            series.retryAt = now.plusSeconds(15);
            return;
        }
        if (series.recover) {
            series.recover = false;
            series.nextCurrent = Instant.EPOCH;
            series.covered.remove(today.minusDays(1));
        }
        boolean intraday = interval.intraday();
        if (intraday && !now.isBefore(series.nextCurrent)) {
            var batch = load(asset, interval, null, null, now);
            series.merge(batch.candles(), true);
            series.nextCurrent = now.plus(asset.config.refreshInterval());
            series.currentChecked = true;
            if (batch.malformed()) throw new IOException("Malformed Upstox candles");
            if (interval == Interval.MINUTE) {
                asset.updateSessionRange(batch.candles());
                if (asset.polling(now, socketConnected) && !now.isBefore(asset.nextFallback)) {
                    if (batch.candles().isEmpty() && asset.market(now) != Market.CLOSED) {
                        throw new IOException("Empty Upstox intraday response");
                    }
                    if (!batch.candles().isEmpty()) useMinuteClose(asset, clock.instant());
                }
            }
            return;
        }
        var lastHistorical = today.minusDays(1);
        var missing = from;
        while (!missing.isAfter(lastHistorical) && series.covers(missing, now)) missing = missing.plusDays(1);
        if (missing.isAfter(lastHistorical)) {
            series.completeThrough = lastHistorical;
            if (intraday || now.isBefore(series.nextCurrent)) {
                series.retryAt = series.nextCurrent;
                return;
            }
            var current = load(asset, interval, interval.align(today), today, now);
            series.merge(current.candles(), true);
            if (current.malformed()) throw new IOException("Malformed Upstox candles");
            series.currentChecked = true;
            series.nextCurrent = now.plus(asset.config.refreshInterval());
            series.retryAt = series.nextCurrent;
            return;
        }
        var end = missing;
        while (end.isBefore(lastHistorical) && end.isBefore(missing.plusDays(interval.batchDays - 1L))
                && !series.covers(end.plusDays(1), now)) end = end.plusDays(1);
        var batch = load(asset, interval, interval.align(missing), end, now);
        series.merge(batch.candles(), true);
        if (!batch.malformed()) {
            // Archive revisions and empty holidays should be rechecked, especially near the current session.
            for (var day = missing; !day.isAfter(end); day = day.plusDays(1)) {
                var recent = !day.isBefore(today.minusDays(2));
                var recheck = batch.candles().isEmpty() || recent ? now.plus(Duration.ofHours(6)) : Instant.MAX;
                series.covered.put(day, recheck);
                series.pendingCoverage.put(day, recheck);
            }
        } else {
            throw new IOException("Malformed Upstox candles");
        }
    }

    private CandleBatch load(Asset asset, Interval interval, LocalDate from, LocalDate to, Instant now)
            throws IOException, InterruptedException {
        return measured(from == null ? "intraday" : "history",
                () -> client.commodityCandles(asset.instrument, interval, from, to, now));
    }

    private void useMinuteClose(Asset asset, Instant now) {
        var candle = asset.series(Interval.MINUTE).atOrBefore(now, Interval.MINUTE);
        if (candle == null) return;
        asset.fetched(now);
        asset.health = Health.DEGRADED;
        accept(asset, new QuoteData(candle.close(), null, null, null, null, null,
                Transport.REST_POLLING, Source.CANDLE_CLOSE, candle.timestamp(), now, null));
    }

    private boolean accept(Asset asset, QuoteData quote) {
        if (asset.accept(quote)) {
            stream.publishUpstox(QUOTE_EVENT, asset.quote(clock.instant()));
            return true;
        }
        return false;
    }

    private void failure(Asset asset, Exception error, Consumer<ProviderResponse> callback) {
        if (error instanceof ProviderResponse response) {
            if (response.status == 401 || response.status == 429) callback.accept(response);
            if (response.status == 401 || response.status == 403) {
                asset.health = Health.AUTHORIZATION_REQUIRED;
                asset.nextQuote = clock.instant().plus(Duration.ofMinutes(30));
                asset.nextFallback = asset.nextQuote;
                asset.series.values().forEach(series -> series.retryAt = asset.nextQuote);
                return;
            }
            if (response.status == 429) {
                asset.health = Health.RATE_LIMITED;
                return;
            }
        }
        if (!asset.streamFresh(clock.instant(), socketConnected)) {
            asset.health = asset.storedQuote() == null ? Health.UNAVAILABLE : Health.DEGRADED;
        }
    }

    private <T> T measured(String operation, Request<T> call) throws IOException, InterruptedException {
        var sample = Timer.start(meters);
        String outcome = "ok";
        try {
            return call.get();
        } catch (ProviderResponse response) {
            outcome = Integer.toString(response.status);
            if (response.status == 429) meters.counter("upstox.global.rate.limits").increment();
            throw response;
        } catch (IOException | InterruptedException | RuntimeException failure) {
            outcome = "error";
            throw failure;
        } finally {
            sample.stop(meters.timer("upstox.global.api.request", "operation", operation, "outcome", outcome));
            if (!outcome.equals("ok")) meters.counter("upstox.global.api.errors", "operation", operation).increment();
        }
    }

    private static Duration backoff(long failures, Duration normal) {
        long ceiling = Math.min(1800, normal.toSeconds() << Math.min(8, failures));
        return Duration.ofSeconds(ThreadLocalRandom.current().nextLong(Math.max(1, ceiling / 2), ceiling + 1));
    }

    private static LocalDate localDate(Instant time) { return time.atZone(IST).toLocalDate(); }

    private static BigDecimal first(BigDecimal value, BigDecimal fallback) { return value == null ? fallback : value; }

    @FunctionalInterface
    private interface Request<T> { T get() throws IOException, InterruptedException; }

    private record Job(Asset asset, Interval interval, Series series) {}
    private record SessionRange(LocalDate date, BigDecimal open, BigDecimal high, BigDecimal low) {}

    private static final class Series {
        private final TreeMap<Instant, Candle> candles = new TreeMap<>();
        private final TreeMap<Instant, Candle> dirty = new TreeMap<>();
        private final Map<LocalDate, Instant> covered = new HashMap<>();
        private final Map<LocalDate, Instant> pendingCoverage = new HashMap<>();
        private LocalDate restoredFrom;
        private volatile LocalDate from;
        private volatile LocalDate completeThrough;
        private volatile Instant viewedAt = Instant.EPOCH;
        private volatile Instant lastAttempt = Instant.EPOCH;
        private volatile Instant nextCurrent = Instant.EPOCH;
        private volatile Instant retryAt = Instant.EPOCH;
        private volatile boolean currentChecked;
        private volatile boolean recover;
        private volatile long failures;
        private boolean warm;

        synchronized void warm(LocalDate requested) {
            warm = true;
            extend(requested);
        }

        private void extend(LocalDate requested) {
            if (from == null || requested.isBefore(from)) {
                from = requested;
                completeThrough = null;
                if (failures == 0) retryAt = Instant.EPOCH;
            }
        }

        synchronized History read(String key, Interval interval, Range range, LocalDate requested,
                                  LocalDate today, Instant now, boolean enabled) {
            extend(requested);
            viewedAt = now;
            var result = List.copyOf(candles.subMap(start(requested), true, start(today.plusDays(1)), false).values());
            var expected = today.minusDays(1);
            boolean partial = completeThrough == null || completeThrough.isBefore(expected) || !currentChecked;
            return new History(key, interval.id, range.id, result, enabled && partial && failures == 0, partial);
        }

        boolean due(Instant now) {
            return from != null && (warm || viewedAt.plus(Duration.ofMinutes(3)).isAfter(now))
                    && !now.isBefore(retryAt);
        }

        boolean restoreNeeded(LocalDate requested) {
            return restoredFrom == null || requested.isBefore(restoredFrom);
        }

        boolean covers(LocalDate day, Instant now) {
            return now.isBefore(covered.getOrDefault(day, Instant.EPOCH));
        }

        synchronized boolean hasCandleSince(Instant cutoff) { return candles.ceilingKey(cutoff) != null; }

        synchronized void prune(LocalDate cutoff) {
            candles.headMap(start(cutoff)).clear();
            dirty.headMap(start(cutoff)).clear();
            covered.keySet().removeIf(day -> day.isBefore(cutoff));
            pendingCoverage.keySet().removeIf(day -> day.isBefore(cutoff));
            if (from != null && from.isBefore(cutoff)) from = cutoff;
        }

        synchronized void merge(List<Candle> incoming, boolean persist) {
            for (var candle : incoming) {
                var old = candles.get(candle.timestamp());
                if (old != null && (old.complete() && !candle.complete()
                        || old.updatedAt().isAfter(candle.updatedAt()) && old.complete() == candle.complete())) continue;
                if (old != null && sameCandle(old, candle)) continue;
                candles.put(candle.timestamp(), candle);
                if (persist) dirty.put(candle.timestamp(), candle);
            }
        }

        synchronized List<Candle> pendingWrites() { return List.copyOf(dirty.values()); }

        synchronized void saved(List<Candle> saved) {
            saved.forEach(candle -> dirty.remove(candle.timestamp(), candle));
        }

        synchronized Candle atOrBefore(Instant target, Interval interval) {
            var entry = candles.floorEntry(target);
            while (entry != null) {
                if (entry.getValue().complete() && !interval.end(entry.getKey()).isAfter(target)) return entry.getValue();
                entry = candles.lowerEntry(entry.getKey());
            }
            return null;
        }

        synchronized Candle at(Instant time) { return candles.get(time); }

        private static boolean sameCandle(Candle a, Candle b) {
            return a.open().compareTo(b.open()) == 0 && a.high().compareTo(b.high()) == 0
                    && a.low().compareTo(b.low()) == 0 && a.close().compareTo(b.close()) == 0
                    && java.util.Objects.equals(a.volume(), b.volume())
                    && java.util.Objects.equals(a.openInterest(), b.openInterest()) && a.complete() == b.complete();
        }
    }

    private static final class Asset {
        private final Commodity config;
        private final Instrument instrument;
        private final Map<Interval, Series> series = new ConcurrentHashMap<>();
        private volatile QuoteData data;
        private volatile Instant lastStreamTimestamp;
        private volatile Instant scheduleObserved = Instant.EPOCH;
        private volatile Instant liveMarketTimestamp = Instant.EPOCH;
        private volatile Schedule schedule;
        private volatile Market liveMarket = Market.UNKNOWN;
        private volatile SessionRange minuteRange;
        private volatile Health health;
        private volatile boolean seed = true;
        private volatile Instant nextQuote = Instant.EPOCH;
        private volatile Instant nextFallback = Instant.EPOCH;
        private Instant nextFull = Instant.EPOCH;
        private Instant nextLtp = Instant.EPOCH;
        private long quoteFailures;
        private QuoteData savedQuote;
        private boolean restored;
        private long revision;
        private Instant fetchedAt;
        private String direction;

        Asset(String id, Commodity config, boolean enabled) {
            this.config = config;
            instrument = config.instrument(id);
            health = enabled ? Health.CONNECTING : Health.DISABLED;
        }

        Series series(Interval interval) { return series.computeIfAbsent(interval, ignored -> new Series()); }

        boolean polling(Instant now, boolean connected) {
            return config.preferredTransport() == Transport.REST_POLLING
                    || config.restFallbackEnabled() && !streamFresh(now, connected);
        }

        boolean streamFresh(Instant now, boolean connected) {
            var source = lastStreamTimestamp;
            if (!connected || source == null || source.isAfter(now.plusSeconds(5))) return false;
            return market(now) == Market.CLOSED || now.isBefore(source.plus(config.providerRefreshInterval().multipliedBy(3)));
        }

        Market market(Instant now) {
            if (now.isBefore(liveMarketTimestamp.plus(config.staleThreshold()))) return liveMarket;
            var current = schedule;
            return current != null && now.isBefore(scheduleObserved.plus(SCHEDULE_LIFETIME))
                    ? current.status(now) : Market.UNKNOWN;
        }

        void updateSessionRange(List<Candle> bars) {
            if (bars.isEmpty()) return;
            var date = localDate(bars.getLast().timestamp());
            var sessionBars = bars.stream().filter(bar -> date.equals(localDate(bar.timestamp()))).toList();
            minuteRange = new SessionRange(date, sessionBars.getFirst().open(),
                    sessionBars.stream().map(Candle::high).max(BigDecimal::compareTo).orElseThrow(),
                    sessionBars.stream().map(Candle::low).min(BigDecimal::compareTo).orElseThrow());
        }

        synchronized void restore(UpstoxCommodityStore.StoredQuote stored) {
            if (data == null && stored.data() != null && stored.data().price() != null) data = stored.data();
            if (fetchedAt == null) fetchedAt = stored.lastSuccessfulFetchAt();
            revision++;
        }

        synchronized UpstoxCommodityStore.StoredQuote storedQuote() {
            return data == null ? null : new UpstoxCommodityStore.StoredQuote(data, fetchedAt);
        }

        synchronized void fetched(Instant at) {
            if (fetchedAt == null || at.isAfter(fetchedAt)) {
                fetchedAt = at;
                revision++;
            }
        }

        synchronized boolean accept(QuoteData next) {
            var old = data;
            if (old != null) {
                var before = effectiveTime(old);
                var after = effectiveTime(next);
                if (before != null && after == null && next.receivedAt().isBefore(before.plus(config.staleThreshold()))) {
                    return false;
                }
                if (before != null && after != null && after.isBefore(before)) return false;
                if (old.source() == Source.LAST_TRADE && next.source() == Source.CANDLE_CLOSE
                        && before != null && !after.isAfter(before)) return false;
            }
            boolean priceChanged = old == null || old.price().compareTo(next.price()) != 0;
            boolean sameDate = old != null && effectiveTime(old) != null && effectiveTime(next) != null
                    && localDate(effectiveTime(old)).equals(localDate(effectiveTime(next)));
            var source = sameDate && old.transport() == Transport.WEBSOCKET && next.transport() == Transport.REST_POLLING
                    && next.source() == Source.LAST_TRADE && old.sourceTimestamp().equals(next.sourceTimestamp())
                    ? old.transport() : next.transport();
            var merged = new QuoteData(next.price(), first(next.previousClose(), sameDate ? old.previousClose() : null),
                    first(next.open(), sameDate ? old.open() : null), first(next.high(), sameDate ? old.high() : null),
                    first(next.low(), sameDate ? old.low() : null),
                    next.volume() == null && sameDate ? old.volume() : next.volume(), source, next.source(),
                    next.sourceTimestamp(), next.receivedAt(), priceChanged ? next.receivedAt() : old.lastPriceChangeAt());
            if (old != null && !priceChanged && old.transport() == merged.transport() && old.source() == merged.source()
                    && java.util.Objects.equals(old.sourceTimestamp(), merged.sourceTimestamp())
                    && java.util.Objects.equals(old.previousClose(), merged.previousClose())
                    && java.util.Objects.equals(old.open(), merged.open()) && java.util.Objects.equals(old.high(), merged.high())
                    && java.util.Objects.equals(old.low(), merged.low()) && java.util.Objects.equals(old.volume(), merged.volume())) {
                return false;
            }
            if (priceChanged && old != null) direction = merged.price().compareTo(old.price()) > 0 ? "UP" : "DOWN";
            data = merged;
            revision++;
            // Source time can advance at the same price. The heartbeat publishes that freshness update.
            return priceChanged;
        }

        synchronized Quote quote(Instant now) {
            var market = market(now);
            var status = freshness(data, now, config.providerRefreshInterval(), config.staleThreshold(), market);
            var price = data == null ? null : data.price();
            var sourceTime = data == null ? null : data.sourceTimestamp();
            var day = sourceTime == null ? null : localDate(sourceTime);
            var daily = series(Interval.DAY);
            var session = day == null ? null : daily.at(start(day));
            var range = minuteRange;
            if (range != null && !range.date().equals(day)) range = null;
            BigDecimal previous = data == null ? null : data.previousClose();
            var open = data == null ? null : first(data.open(), session != null ? session.open() : range == null ? null : range.open());
            var high = data == null ? null : first(data.high(), session != null ? session.high() : range == null ? null : range.high());
            var low = data == null ? null : first(data.low(), session != null ? session.low() : range == null ? null : range.low());
            var key = config.instrumentKey();
            return new Quote(revision, config.symbol(), config.displayName(), key, key.substring(key.indexOf('|') + 1),
                    "GLOBAL", instrument.segment(), "COMMODITY", UpstoxCommodityStore.PROVIDER, config.currency(),
                    config.unit(), price, previous, open, high, low, previous == null ? null : price.subtract(previous),
                    percent(price, previous), data == null || data.volume() == null
                    ? session == null ? null : session.volume() : data.volume(), market, status,
                    config.providerRefreshInterval().toSeconds(), data == null ? null : data.transport(),
                    data == null ? null : data.source(), sourceTime, data == null ? null : data.receivedAt(),
                    fetchedAt, data == null ? null : data.lastPriceChangeAt(), now);
        }

        synchronized String direction() { return direction; }

        double lastIngestion() { return data == null ? 0 : data.receivedAt().getEpochSecond(); }

        double quoteAge(Instant now) {
            var current = data;
            return current == null || current.sourceTimestamp() == null ? Double.NaN
                    : Math.max(0, Duration.between(current.sourceTimestamp(), now).toSeconds());
        }

        private static Instant effectiveTime(QuoteData value) {
            return value.source() == Source.CANDLE_CLOSE ? Interval.MINUTE.end(value.sourceTimestamp()) : value.sourceTimestamp();
        }
    }

}
