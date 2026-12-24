package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxClient.positive;
import static com.markews.data_ingestion.upstox.UpstoxClient.time;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import com.markews.data_ingestion.observability.MarketMetrics;
import java.util.concurrent.TimeUnit;
import io.swagger.v3.oas.annotations.media.Schema;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

import com.markews.data_ingestion.upstox.UpstoxClient.OptionChainResponse;
import com.markews.data_ingestion.upstox.UpstoxIndices.Contract;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

final class UpstoxOptionChains {
    MarketMetrics telemetry = MarketMetrics.OFF;
    private static final int REFRESH_SECONDS = 20;
    private static final int CLOSED_REFRESH_SECONDS = 120;
    private static final int CATALOG_REFRESH_SECONDS = 300;
    private static final int MIN_OI_COVERAGE_PERCENT = 80;
    private static final int HISTORY_LIMIT = 48;
    private static final long HISTORY_MS = 900_000;
    private static final long FIVE_MINUTES_MS = 300_000;
    private static final long COMPARISON_TOLERANCE_MS = 30_000;
    private static final LocalTime FUTURES_PRE_OPEN = LocalTime.of(9, 0);
    private static final LocalTime NORMAL_OPEN = LocalTime.of(9, 15);
    private static final LocalTime EXPIRY_CLOSE = LocalTime.of(15, 30);
    private static final LocalTime EXTENDED_CLOSE = LocalTime.of(15, 45);

    private final UpstoxClient client;
    private final UpstoxMarkets market;
    private final Clock clock;
    private final Map<String, Cached<List<Contract>>> catalogs = new ConcurrentHashMap<>();
    private final Map<LocalDate, Cached<List<Window>>> calendars = new ConcurrentHashMap<>();
    private final Map<ChainKey, ChainEntry> chains = new ConcurrentHashMap<>();

    UpstoxOptionChains(UpstoxClient client, UpstoxMarkets market, Clock clock) {
        this.client = client;
        this.market = market;
        this.clock = clock;
    }

    List<LocalDate> expiries(Instrument index) {
        var contracts = contracts(index);
        if (contracts.isEmpty()) return List.of();
        var now = clock.instant();
        return activeExpiries(index, contracts, now, windows(now));
    }

    StreamSelection streamSelection(Instrument index, LocalDate expiry) {
        var catalog = contracts(index);
        var now = clock.instant();
        var windows = windows(now);
        var keys = catalog.stream().filter(contract -> contract.expiry().equals(expiry))
                .map(Contract::key).collect(java.util.stream.Collectors.toUnmodifiableSet());
        if (keys.isEmpty() || !active(expiry, now, windows)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return new StreamSelection(index.id(), expiry, keys, sessionDate(now), windows);
    }

    Chain chain(Instrument index, LocalDate requested) {
        var catalog = contracts(index);
        var now = clock.instant();
        var windows = windows(now);
        var expiries = activeExpiries(index, catalog, now, windows);
        if (requested == null && expiries.isEmpty()) return null;
        var expiry = requested == null ? expiries.getFirst() : requested;
        if (!expiries.contains(expiry)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var contracts = catalog.stream().filter(contract -> contract.expiry().equals(expiry)).toList();
        var entry = chains.compute(new ChainKey(index.id(), expiry), (key, previous) -> {
            var started = clock.instant();
            if (previous != null && started.isBefore(previous.retryAt())) return previous;
            long start = System.nanoTime();
            int strikes = -1;
            var span = telemetry.flow("market.options.refresh").start();
            try (var scope = span.openScope()) {
                var response = request(() -> client.optionChain(index, expiry));
                var fetched = clock.instant();
                var normalized = normalize(response, index.instrumentKey(), expiry, contracts, fetched, telemetry);
                var snapshot = normalized.chain();
                if (previous != null && previous.chain() != null) {
                    var last = previous.chain();
                    if (snapshot.coverage().quoted() == 0 && last.coverage().quoted() > 0
                            || snapshot.asOf() != null && last.asOf() != null && snapshot.asOf() < last.asOf()) {
                        return failed(previous, fetched);
                    }
                    if (snapshot.asOf() != null && snapshot.asOf().equals(last.asOf()) && snapshot.equalsData(last)) {
                        strikes = last.strikes().size();
                        return new ChainEntry(last.withTrend(last.trend()), retryAt(expiry, fetched, windows), previous.history());
                    }
                }
                var history = observe(previous == null ? List.of() : previous.history(), normalized, windows);
                var result = new ChainEntry(snapshot.withTrend(trend(history, normalized)), retryAt(expiry, fetched, windows), history);
                strikes = snapshot.strikes().size();
                return result;
            } catch (IOException unavailable) {
                span.error(unavailable);
                return failed(previous, clock.instant());
            } catch (InterruptedException interrupted) {
                span.error(interrupted);
                Thread.currentThread().interrupt();
                return failed(previous, clock.instant());
            } finally {
                span.stop();
                telemetry.upstoxOptions.record(start, strikes);
            }
        });
        if (entry.chain() == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        return entry.chain();
    }

    List<Contract> contracts(Instrument index) {
        var value = cached(catalogs, index.id(), CATALOG_REFRESH_SECONDS, () -> UpstoxIndices.parseContracts(
                client.optionContracts(index), index.instrumentKey(), false, sessionDate(clock.instant())));
        if (value == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        return value;
    }

    private List<Window> windows(Instant now) {
        var date = sessionDate(now);
        calendars.keySet().removeIf(day -> day.isBefore(date));
        return cached(calendars, date, 86_400, () -> {
            var windows = new ArrayList<Window>();
            for (var row : client.exchangeTimings(date)) {
                if (!"NFO".equals(row.path("exchange").asText())) continue;
                var start = time(row.path("start_time"));
                var end = time(row.path("end_time"));
                if (start == null || end == null || !end.isAfter(start) || !date.equals(sessionDate(start))) {
                    throw new IOException("Invalid Upstox NFO session");
                }
                windows.add(new Window(start, end));
            }
            return List.copyOf(windows);
        });
    }

    private <K, V> V cached(Map<K, Cached<V>> cache, K key, int refreshSeconds, Load<V> load) {
        return cache.compute(key, (ignored, previous) -> {
            if (previous != null && clock.instant().isBefore(previous.retryAt())) return previous;
            try {
                var value = request(load);
                return new Cached<>(value, clock.instant().plusSeconds(refreshSeconds));
            } catch (IOException unavailable) {
                // Keep the previous catalog during provider backoff.
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            return new Cached<>(previous == null ? null : previous.value(), clock.instant().plusSeconds(REFRESH_SECONDS));
        }).value();
    }

    private <V> V request(Load<V> load) throws IOException, InterruptedException {
        if (!client.enabled() || !market.requestsAllowed()) throw new IOException("Upstox unavailable");
        try {
            return load.read();
        } catch (UpstoxClient.ProviderResponse response) {
            if (response.status == 429) market.providerFailure(response);
            throw response;
        }
    }

    private List<LocalDate> activeExpiries(Instrument index, List<Contract> contracts, Instant now, List<Window> windows) {
        chains.keySet().removeIf(key -> key.index().equals(index.id()) && !active(key.expiry(), now, windows));
        return contracts.stream().map(Contract::expiry).distinct().filter(date -> active(date, now, windows)).sorted().toList();
    }

    static boolean active(LocalDate expiry, Instant now, List<Window> windows) {
        var today = sessionDate(now);
        if (!expiry.equals(today)) return expiry.isAfter(today);
        if (windows == null) return now.isBefore(today.atTime(EXPIRY_CLOSE).atZone(IST).toInstant());
        return windows.stream().anyMatch(window -> now.isBefore(window.close(expiry)));
    }

    private static Instant retryAt(LocalDate expiry, Instant fetched, List<Window> windows) {
        if (windows == null || inSession(expiry, fetched, windows)) return fetched.plusSeconds(REFRESH_SECONDS);
        return windows.stream().map(Window::open).filter(start -> start.isAfter(fetched))
                .min(Instant::compareTo).filter(start -> start.isBefore(fetched.plusSeconds(CLOSED_REFRESH_SECONDS)))
                .orElseGet(() -> fetched.plusSeconds(CLOSED_REFRESH_SECONDS));
    }

    private static boolean inSession(LocalDate expiry, Instant instant, List<Window> windows) {
        return windows != null && windows.stream().anyMatch(window -> !instant.isBefore(window.open())
                && instant.isBefore(window.close(expiry)));
    }

    private static ChainEntry failed(ChainEntry previous, Instant now) {
        var snapshot = previous == null || previous.chain() == null ? null : previous.chain().asStale();
        return new ChainEntry(snapshot, now.plusSeconds(REFRESH_SECONDS), previous == null ? List.of() : previous.history());
    }

    static Normalized normalize(OptionChainResponse response, String underlying, LocalDate expiry,
                                List<Contract> contracts, Instant fetched) {
        return normalize(response, underlying, expiry, contracts, fetched, MarketMetrics.OFF);
    }

    private static Normalized normalize(OptionChainResponse response, String underlying, LocalDate expiry,
                                        List<Contract> contracts, Instant fetched, MarketMetrics telemetry) {
        var quotes = new HashMap<String, Leg>();
        var byKey = new HashMap<String, Contract>();
        contracts.forEach(contract -> byKey.put(contract.key(), contract));
        BigDecimal spot = null;
        Instant rowAsOf = null;
        boolean commonAsOf = true;
        for (var row : response.rows()) {
            var strike = positive(row.path("strike_price"));
            if (strike == null || !underlying.equals(row.path("underlying_key").asText())
                    || !expiry.toString().equals(row.path("expiry").asText())) continue;
            if (spot == null) spot = positive(row.path("underlying_spot_price"));
            var call = readLeg(row.path("call_options"), strike, "CE", byKey, telemetry);
            var put = readLeg(row.path("put_options"), strike, "PE", byKey, telemetry);
            if (call == null && put == null) continue;
            if (call != null) quotes.putIfAbsent(call.key(), call);
            if (put != null) quotes.putIfAbsent(put.key(), put);
            var timestamp = UpstoxClient.optionAsOf(row);
            if (timestamp == null || rowAsOf != null && !rowAsOf.equals(timestamp)) commonAsOf = false;
            if (rowAsOf == null) rowAsOf = timestamp;
        }
        var rows = new TreeMap<BigDecimal, Strike>();
        var calls = new Side();
        var puts = new Side();
        for (var contract : contracts) {
            boolean call = contract.type().equals("CE");
            var leg = quotes.getOrDefault(contract.key(), Leg.empty(contract));
            var row = rows.getOrDefault(contract.strike(), new Strike(contract.strike(), null, null));
            rows.put(contract.strike(), call ? new Strike(row.strike(), preferQuoted(row.call(), leg), row.put())
                    : new Strike(row.strike(), row.call(), preferQuoted(row.put(), leg)));
            (call ? calls : puts).add(leg);
        }
        var asOf = response.asOf() != null ? response.asOf() : commonAsOf ? rowAsOf : null;
        Long timestamp = asOf == null || asOf.isAfter(fetched.plusSeconds(5)) ? null : asOf.toEpochMilli();
        var coverage = new Coverage(calls.expected, puts.expected, calls.quoted, puts.quoted, calls.oi.size(), puts.oi.size());
        long pcrStart = System.nanoTime();
        BigDecimal ratio = calls.usable() && puts.usable() && calls.total.signum() > 0
                ? puts.total.divide(calls.total, MathContext.DECIMAL64) : null;
        var status = ratio == null ? PcrStatus.UNAVAILABLE : coverage.callsWithOi() == coverage.expectedCalls()
                && coverage.putsWithOi() == coverage.expectedPuts() ? PcrStatus.COMPLETE : PcrStatus.PARTIAL;
        var pcr = new Pcr(ratio, status, calls.oi.isEmpty() ? null : calls.total, puts.oi.isEmpty() ? null : puts.total);
        telemetry.pcr.record(System.nanoTime() - pcrStart, TimeUnit.NANOSECONDS);
        var snapshot = new Chain(expiry, spot, timestamp, fetched.toEpochMilli(), coverage, pcr, null, false,
                List.copyOf(rows.values()));
        var oiKeys = Set.copyOf(java.util.stream.Stream.concat(calls.oi.stream(), puts.oi.stream()).toList());
        return new Normalized(snapshot, new CoverageKeys(Set.copyOf(byKey.keySet()), oiKeys));
    }

    private static Leg preferQuoted(Leg previous, Leg next) {
        return previous == null || !previous.quoted() ? next : previous;
    }

    private static Leg readLeg(JsonNode row, BigDecimal strike, String type, Map<String, Contract> contracts, MarketMetrics telemetry) {
        var contract = contracts.get(row.path("instrument_key").asText());
        if (contract == null || !type.equals(contract.type()) || strike.compareTo(contract.strike()) != 0) return null;
        var data = row.path("market_data");
        long started = System.nanoTime();
        var greeks = row.path("option_greeks");
        var leg = new Leg(contract.key(), contract.label(), nonnegative(data.path("ltp")), nonnegative(data.path("oi")),
                nonnegative(data.path("prev_oi")), nonnegative(greeks.path("iv")), decimal(greeks.path("delta")),
                decimal(greeks.path("gamma")), decimal(greeks.path("theta")), decimal(greeks.path("vega")), decimal(greeks.path("rho")));
        if (greeks.isObject()) telemetry.greeks.record(System.nanoTime() - started, TimeUnit.NANOSECONDS);
        return leg;
    }

    private static BigDecimal decimal(JsonNode node) {
        return node.isNumber() ? node.decimalValue() : null;
    }

    private static BigDecimal nonnegative(JsonNode node) {
        var number = decimal(node);
        return number != null && number.signum() >= 0 ? number : null;
    }

    private static List<Observation> observe(List<Observation> previous, Normalized normalized, List<Window> windows) {
        var chain = normalized.chain();
        var timestamp = chain.observedAt();
        var observed = Instant.ofEpochMilli(timestamp);
        var fetched = Instant.ofEpochMilli(chain.fetchedAt());
        if (!inSession(chain.expiry(), fetched, windows)) return List.of();
        var history = new ArrayList<>(previous.stream().filter(sample -> sample.timestamp() >= chain.fetchedAt() - HISTORY_MS
                && sessionDate(Instant.ofEpochMilli(sample.timestamp())).equals(sessionDate(fetched))).toList());
        if (chain.pcr().ratio() == null || !inSession(chain.expiry(), observed, windows)
                || !history.isEmpty() && timestamp <= history.getLast().timestamp()) return List.copyOf(history);
        if (history.size() >= HISTORY_LIMIT) history.removeFirst();
        history.add(new Observation(timestamp, chain.pcr().ratio(), normalized.keys()));
        return List.copyOf(history);
    }

    private static Trend trend(List<Observation> history, Normalized normalized) {
        if (history.isEmpty()) return null;
        var snapshot = normalized.chain();
        var latest = history.getLast();
        if (latest.timestamp() != snapshot.observedAt() || !latest.keys().equals(normalized.keys())
                || snapshot.pcr().ratio() == null || latest.value().compareTo(snapshot.pcr().ratio()) != 0) return null;
        long target = latest.timestamp() - FIVE_MINUTES_MS;
        var comparable = history.stream().filter(sample -> sample.keys().equals(latest.keys())).toList();
        var baseline = comparable.stream().filter(sample -> Math.abs(sample.timestamp() - target) <= COMPARISON_TOLERANCE_MS)
                .min(Comparator.comparingLong(sample -> Math.abs(sample.timestamp() - target))).orElse(null);
        return baseline == null ? null : new Trend(latest.value().subtract(baseline.value()), comparable.stream()
                .filter(sample -> sample.timestamp() >= baseline.timestamp()).map(sample -> new Point(sample.timestamp(), sample.value())).toList());
    }

    private static final class Side {
        int expected;
        int quoted;
        BigDecimal total = BigDecimal.ZERO;
        final List<String> oi = new ArrayList<>();

        void add(Leg leg) {
            expected++;
            if (leg.quoted()) quoted++;
            if (leg.oi() != null) {
                oi.add(leg.key());
                total = total.add(leg.oi());
            }
        }

        boolean usable() { return expected > 0 && 100L * oi.size() >= MIN_OI_COVERAGE_PERCENT * (long) expected; }
    }

    record Window(Instant start, Instant end) {
        Instant open() {
            var localOpen = start.atZone(IST);
            var localClose = end.atZone(IST).toLocalTime();
            if (localOpen.toLocalTime().equals(FUTURES_PRE_OPEN)
                    && (localClose.equals(EXPIRY_CLOSE) || localClose.equals(EXTENDED_CLOSE))) {
                return localOpen.with(NORMAL_OPEN).toInstant();
            }
            return start;
        }

        Instant close(LocalDate expiry) {
            var date = sessionDate(start);
            // On regular 15:45 sessions, expiring index contracts close at 15:30 IST.
            if (expiry.equals(date) && !start.isAfter(date.atTime(NORMAL_OPEN).atZone(IST).toInstant())
                    && end.atZone(IST).toLocalTime().equals(EXTENDED_CLOSE)) {
                return date.atTime(EXPIRY_CLOSE).atZone(IST).toInstant();
            }
            return end;
        }
    }

    record StreamSelection(String underlying, LocalDate expiry, Set<String> keys, LocalDate calendarDate, List<Window> windows) {
        boolean open(Instant now, UpstoxMarketState.Market market) {
            var today = sessionDate(now);
            if (expiry.isBefore(today) || market == UpstoxMarketState.Market.CLOSED
                    || market == UpstoxMarketState.Market.PRE_OPEN) return false;
            if (today.equals(calendarDate) && windows != null) return inSession(expiry, now, windows);
            return market == UpstoxMarketState.Market.OPEN
                    && (!expiry.equals(today) || now.atZone(IST).toLocalTime().isBefore(EXPIRY_CLOSE));
        }
    }

    record Chain(LocalDate expiry, BigDecimal spot, Long asOf, long fetchedAt, Coverage coverage, Pcr pcr,
                 Trend trend, boolean stale, List<Strike> strikes) {
        long observedAt() { return asOf == null ? fetchedAt : asOf; }
        Chain asStale() { return new Chain(expiry, spot, asOf, fetchedAt, coverage, pcr, trend, true, strikes); }
        Chain withTrend(Trend next) { return new Chain(expiry, spot, asOf, fetchedAt, coverage, pcr, next, false, strikes); }
        boolean equalsData(Chain other) {
            return Objects.equals(spot, other.spot) && coverage.equals(other.coverage) && strikes.equals(other.strikes);
        }
    }

    record Strike(BigDecimal strike, Leg call, Leg put) {}
    record Leg(String key, String label, BigDecimal ltp, BigDecimal oi, BigDecimal prevOi, BigDecimal iv, BigDecimal delta,
               BigDecimal gamma, BigDecimal theta, BigDecimal vega, BigDecimal rho) {
        static Leg empty(Contract contract) {
            return new Leg(contract.key(), contract.label(), null, null, null, null, null, null, null, null, null);
        }
        boolean quoted() { return ltp != null || oi != null; }
    }
    record Coverage(int expectedCalls, int expectedPuts, int quotedCalls, int quotedPuts, int callsWithOi, int putsWithOi) {
        int quoted() { return quotedCalls + quotedPuts; }
    }
    enum PcrStatus { COMPLETE, PARTIAL, UNAVAILABLE }
    record Pcr(BigDecimal ratio, PcrStatus status, BigDecimal callTotal, BigDecimal putTotal) {}
    record Trend(BigDecimal change, List<Point> points) {}
    @Schema(name = "UpstoxPcrTrendPoint", description = "Put-call ratio observation with a Unix epoch millisecond timestamp.")
    record Point(long timestamp, BigDecimal value) {}

    record Normalized(Chain chain, CoverageKeys keys) {}
    private record CoverageKeys(Set<String> expected, Set<String> withOi) {}
    private record Observation(long timestamp, BigDecimal value, CoverageKeys keys) {}
    private record ChainKey(String index, LocalDate expiry) {}
    private record ChainEntry(Chain chain, Instant retryAt, List<Observation> history) {}
    private record Cached<V>(V value, Instant retryAt) {}

    @FunctionalInterface
    private interface Load<V> { V read() throws IOException, InterruptedException; }
}
