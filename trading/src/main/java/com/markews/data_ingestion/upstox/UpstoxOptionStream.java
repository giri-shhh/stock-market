package com.markews.data_ingestion.upstox;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicBoolean;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxOptionChains.StreamSelection;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.LTPC;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

final class UpstoxOptionStream {
    private static final long CLOCK_SKEW_MS = 30_000;
    private final BitcoinMarketStreamService stream;
    private final int capacity;
    private final Map<ChainKey, Expiry> expiries = new TreeMap<>(Comparator.comparing(ChainKey::expiry)
            .thenComparing(ChainKey::underlying));
    private final Map<String, Expiry> subscriptions = new HashMap<>();
    private long generation;
    private long revision;

    UpstoxOptionStream(BitcoinMarketStreamService stream, int capacity) {
        this.stream = stream;
        this.capacity = capacity;
    }

    synchronized SseEmitter subscribe(StreamSelection selection) {
        var key = new ChainKey(selection.underlying(), selection.expiry());
        var expiry = expiries.computeIfAbsent(key, ignored -> new Expiry(selection, ++generation));
        expiry.selection = selection;
        expiry.viewers++;
        var released = new AtomicBoolean();
        return stream.subscribeUpstoxOptions(key.topic(), () -> snapshot(expiry), () -> {
            if (released.compareAndSet(false, true)) release(key, expiry);
        });
    }

    private synchronized Batch snapshot(Expiry expiry) {
        return expiry.batch(expiry.latest);
    }

    private synchronized void release(ChainKey key, Expiry expiry) {
        if (--expiry.viewers == 0) expiries.remove(key, expiry);
    }

    synchronized Set<String> flush(Instant now, Market market, boolean available, boolean connected) {
        subscriptions.clear();
        for (var expiry : expiries.values()) {
            var keys = expiry.selection.keys();
            boolean eligible = available && expiry.selection.open(now, market) && keys.size() <= capacity - subscriptions.size();
            Status status = !eligible ? Status.SNAPSHOT : connected ? Status.STREAMING : Status.RECONNECTING;
            if (status == Status.STREAMING) keys.forEach(key -> subscriptions.put(key, expiry));
            expiry.latest.keySet().retainAll(keys);
            expiry.pending.keySet().retainAll(keys);
            boolean changed = reset(expiry, status);
            if (changed || !now.isBefore(expiry.nextSnapshot)) {
                publish(expiry, expiry.latest);
                expiry.nextSnapshot = now.plusSeconds(15);
            } else if (!expiry.pending.isEmpty()) {
                publish(expiry, expiry.pending);
            }
            expiry.pending.clear();
        }
        return Set.copyOf(subscriptions.keySet());
    }

    synchronized void disconnected() {
        subscriptions.clear();
        for (var expiry : expiries.values()) {
            if (expiry.status == Status.STREAMING) {
                reset(expiry, Status.RECONNECTING);
                publish(expiry, expiry.latest);
            }
        }
    }

    synchronized Quote latest(String key) {
        var expiry = subscriptions.get(key);
        return expiry == null ? null : expiry.latest.get(key);
    }

    synchronized void tick(String key, LTPC tick, Double oi, Instant observedAt, Instant now) {
        var expiry = subscriptions.get(key);
        if (expiry == null || expiry.viewers == 0) return;
        var previous = expiry.latest.get(key);
        long timestamp = tick.getLtt();
        long observation = observedAt.toEpochMilli();
        boolean priceUpdate = Double.isFinite(tick.getLtp()) && tick.getLtp() > 0 && fresh(timestamp, now)
                && (previous == null || previous.timestamp() == null || timestamp > previous.timestamp()
                    || timestamp == previous.timestamp() && tick.getLtp() != previous.ltp());
        boolean oiUpdate = oi != null && Double.isFinite(oi) && oi >= 0 && fresh(observation, now)
                && (previous == null || previous.oiTimestamp() == null || observation >= previous.oiTimestamp());
        if (!priceUpdate && !oiUpdate) return;
        Double ltp = priceUpdate ? Double.valueOf(tick.getLtp()) : previous == null ? null : previous.ltp();
        Long tradeTime = priceUpdate ? Long.valueOf(timestamp) : previous == null ? null : previous.timestamp();
        Double openInterest = oiUpdate ? oi : previous == null ? null : previous.oi();
        Long oiTime = oiUpdate ? Long.valueOf(observation) : previous == null ? null : previous.oiTimestamp();
        var quote = new Quote(key, ltp, tradeTime, openInterest, oiTime, ++revision);
        expiry.latest.put(key, quote);
        expiry.pending.put(key, quote);
    }

    private static boolean fresh(long timestamp, Instant now) {
        long age = now.toEpochMilli() - timestamp;
        return timestamp > 0 && age >= -CLOCK_SKEW_MS && age < UpstoxMarketState.FRESHNESS_MS
                && UpstoxMarketState.sessionDate(Instant.ofEpochMilli(timestamp)).equals(UpstoxMarketState.sessionDate(now));
    }

    private boolean reset(Expiry expiry, Status status) {
        if (expiry.status == status) return false;
        expiry.status = status;
        expiry.generation = ++generation;
        expiry.latest.clear();
        expiry.pending.clear();
        return true;
    }

    private void publish(Expiry expiry, Map<String, Quote> quotes) {
        var selection = expiry.selection;
        stream.publishUpstoxOptions(new ChainKey(selection.underlying(), selection.expiry()).topic(), expiry.batch(quotes));
    }

    private record ChainKey(String underlying, LocalDate expiry) {
        String topic() { return underlying + ":" + expiry; }
    }

    enum Status { SNAPSHOT, RECONNECTING, STREAMING }
    record Quote(String key, Double ltp, Long timestamp, Double oi, Long oiTimestamp, long revision) {}
    record Batch(LocalDate expiry, long generation, Status status, List<Quote> prices) {}

    private static final class Expiry {
        StreamSelection selection;
        int viewers;
        long generation;
        Status status = Status.SNAPSHOT;
        Instant nextSnapshot = Instant.EPOCH;
        final Map<String, Quote> latest = new HashMap<>();
        final Map<String, Quote> pending = new HashMap<>();

        Expiry(StreamSelection selection, long generation) {
            this.selection = selection;
            this.generation = generation;
        }

        Batch batch(Map<String, Quote> prices) {
            return new Batch(selection.expiry(), generation, status, List.copyOf(prices.values()));
        }
    }
}
