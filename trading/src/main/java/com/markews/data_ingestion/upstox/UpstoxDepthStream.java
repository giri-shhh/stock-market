package com.markews.data_ingestion.upstox;

import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.service.BitcoinMarketStreamService.OrderedChannel;
import com.markews.data_ingestion.upstox.UpstoxIndices.Contract;
import com.markews.data_ingestion.upstox.UpstoxIndices.Depth;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketFullFeed;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

final class UpstoxDepthStream {
    private final BitcoinMarketStreamService stream;
    private final Consumer<Depth> record;
    private final Map<String, Subscription> subscriptions = new HashMap<>();

    UpstoxDepthStream(BitcoinMarketStreamService stream, Consumer<Depth> record) {
        this.record = record;
        this.stream = stream;
    }

    synchronized SseEmitter subscribe(Contract contract) {
        var subscription = subscriptions.computeIfAbsent(contract.key(),
                key -> new Subscription(contract, stream.orderedChannel()));
        return subscription.channel.subscribe(subscription.snapshot());
    }

    synchronized Set<String> flush(Instant now, Function<String, Market> markets,
                                   boolean available, boolean connected) {
        subscriptions.values().removeIf(subscription -> !subscription.channel.hasSubscribers());
        var active = new HashSet<String>();
        for (var subscription : subscriptions.values()) {
            var key = subscription.contract.key();
            var segment = key.substring(0, key.indexOf('|'));
            var market = markets.apply(segment);
            var expiry = subscription.contract.expiry();
            boolean unexpired = expiry == null || (segment.equals("MCX_FO")
                    ? !expiry.isBefore(UpstoxMarketState.sessionDate(now)) : UpstoxOptionChains.active(expiry, now, null));
            subscription.receiving = unexpired && available && connected && market == Market.OPEN;
            if (subscription.receiving) {
                active.add(key);
                if (subscription.waitingSince == null) subscription.waitingSince = now;
            } else {
                subscription.live = false;
                subscription.waitingSince = null;
            }

            Status status = subscription.statusAt(now, market, available && unexpired, connected);
            if (status != subscription.status || subscription.changed || !now.isBefore(subscription.nextHeartbeat)) {
                subscription.status = status;
                subscription.changed = false;
                subscription.nextHeartbeat = now.plusSeconds(15);
                subscription.channel.publish("depth", subscription.snapshot());
            }
        }
        return Set.copyOf(active);
    }

    synchronized void tick(String key, MarketFullFeed feed, Instant observedAt, Instant now, boolean live) {
        var subscription = subscriptions.get(key);
        if (subscription == null || !subscription.receiving || !subscription.channel.hasSubscribers()
                || observedAt.isAfter(now.plusSeconds(20))
                || observedAt.isBefore(now.minusSeconds(15))) return;
        var previous = subscription.book;
        if (previous != null && observedAt.toEpochMilli() < previous.timestamp()) return;
        var book = UpstoxStocks.streamBook(feed, observedAt, live);
        if (book == null) return;
        var contract = subscription.contract;
        var next = new Depth(key, contract.label(), contract.expiry(), book.timestamp(), book.bids(), book.asks());
        if (next.equals(previous) && (!live || subscription.live)) return;
        subscription.book = next;
        if (live) record.accept(next);
        subscription.changed = true;
        subscription.live = live;
    }

    enum Status { SNAPSHOT, LIVE, STALE, CLOSED, RECONNECTING, UNAVAILABLE }
    record Snapshot(String key, Status status, Depth book) {}

    private static final class Subscription {
        final Contract contract;
        final OrderedChannel channel;
        Status status = Status.SNAPSHOT;
        Instant waitingSince;
        Instant nextHeartbeat = Instant.EPOCH;
        Depth book;
        boolean receiving;
        boolean changed;
        boolean live;

        Subscription(Contract contract, OrderedChannel channel) {
            this.contract = contract;
            this.channel = channel;
        }

        Status statusAt(Instant now, Market market, boolean available, boolean connected) {
            if (!available) return Status.UNAVAILABLE;
            if (market == Market.CLOSED) return Status.CLOSED;
            if (!connected) return Status.RECONNECTING;
            if (!receiving) return Status.UNAVAILABLE;
            if (book == null) return now.isAfter(waitingSince.plusSeconds(20)) ? Status.UNAVAILABLE : Status.SNAPSHOT;
            if (now.toEpochMilli() - book.timestamp() >= 15_000) return Status.STALE;
            return live ? Status.LIVE : Status.SNAPSHOT;
        }

        Snapshot snapshot() {
            return new Snapshot(contract.key(), status, book);
        }
    }
}
