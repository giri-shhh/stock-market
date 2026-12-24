package com.markews.data_ingestion.delta;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.delta.DeltaMarketData.*;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;
import java.util.stream.Collectors;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.service.BitcoinMarketStreamService.OrderedChannel;
import jakarta.annotation.PreDestroy;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@Component
class DeltaStream {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final URI UPSTREAM = URI.create("wss://public-socket.india.delta.exchange");
    private final DeltaClient client;
    private final DeltaCatalog catalog;
    private final BitcoinMarketStreamService sse;
    private final JsonMapper json;
    private final ExecutorService snapshots = Executors.newVirtualThreadPerTaskExecutor();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final Map<Selection, Feed> feeds = new HashMap<>();
    private Set<Subscription> subscribed = Set.of();
    private Set<Subscription> acknowledged = Set.of();
    private WebSocket socket;
    private CompletableFuture<WebSocket> sends;
    private boolean connecting;
    private Instant lastMessage = Instant.EPOCH;
    private Instant nextConnect = Instant.EPOCH;
    private int reconnectSeconds = 1;
    private long connection;
    private boolean recovering;

    DeltaStream(DeltaClient client, DeltaCatalog catalog, BitcoinMarketStreamService sse, JsonMapper json) {
        this.client = client;
        this.catalog = catalog;
        this.sse = sse;
        this.json = json;
    }

    synchronized SseEmitter subscribe(Selection selection) {
        var feed = feeds.get(selection);
        if (feed == null) {
            if (feeds.size() >= 96) feeds.values().removeIf(candidate -> !candidate.channel.hasSubscribers());
            if (feeds.size() >= 96) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Delta feed is busy");
            feed = new Feed(selection, sse.orderedChannel());
            feeds.put(selection, feed);
        }
        if (!feed.channel.hasSubscribers()) {
            feed.nextRefresh = Instant.EPOCH;
            feed.snapshotConnection = -1;
        } else if (feed.failed) {
            feed.nextRefresh = Instant.EPOCH;
        }
        return feed.channel.subscribe(feed.batch(status(feed)));
    }

    @Scheduled(fixedDelay = 1000)
    synchronized void maintain() {
        var now = Instant.now();
        if (socket != null && lastMessage.plusSeconds(40).isBefore(now)) disconnected(socket);
        var desired = new HashSet<Subscription>();
        var iterator = feeds.values().iterator();
        while (iterator.hasNext()) {
            var feed = iterator.next();
            if (!feed.channel.hasSubscribers()) {
                if (feed.lastViewed.plusSeconds(120).isBefore(now)) iterator.remove();
                continue;
            }
            feed.lastViewed = now;
            if (!feed.refreshing && !now.isBefore(feed.nextRefresh)) refresh(feed, now);
            for (var product : feed.products.values()) {
                if (!product.active(now)) continue;
                desired.add(marketSubscription(feed, product));
                if (!feed.key.chart() && product.perpetual()) desired.add(new Subscription("funding_rate", product.symbol()));
            }
            publish(feed, now);
        }
        reconcile(desired, now);
    }

    private void refresh(Feed feed, Instant started) {
        feed.refreshing = true;
        long generation = connection;
        TraceTasks.execute(snapshots, () -> {
            long start = System.nanoTime();
            int strikes = -1;
            var span = telemetry.flow(feed.key.options() ? "market.options.refresh" : "market.snapshot.refresh").start();
            try (var scope = span.openScope()) {
                var listing = catalog.listing(feed.key.underlying(), started);
                var products = listing.select(feed.key);
                var byId = products.stream().collect(Collectors.toMap(Product::id, Function.identity(), (a, b) -> a, LinkedHashMap::new));
                var chart = feed.key.chart();
                var quotes = chart || products.isEmpty() ? List.<Quote>of() : client.tickers(feed.key, byId);
                var bars = !chart || products.isEmpty() ? List.<Candle>of() : client.history(products.getFirst(), feed.key.resolution(), started);
                refreshed(feed, byId, quotes, bars, listing.catalog().stale(), started, generation);
                if (telemetry != MarketMetrics.OFF && feed.key.options() && !listing.catalog().stale()) {
                    strikes = (int) products.stream().map(Product::strike).distinct().count();
                }
            } catch (RuntimeException failure) {
                span.error(failure);
                refreshFailed(feed);
            } finally {
                span.stop();
                if (feed.key.options()) telemetry.deltaOptions.record(start, strikes);
            }
        });
    }

    private synchronized void refreshed(Feed feed, Map<Long, Product> products, List<Quote> quotes, List<Candle> bars,
                                        boolean staleCatalog, Instant started, long generation) {
        var now = Instant.now();
        feed.products = products;
        feed.quotes.keySet().retainAll(products.keySet());
        for (var quote : quotes) feed.quotes.merge(quote.productId(), quote, Quote::merge);
        if (feed.key.chart()) {
            if (products.isEmpty()) feed.candles.clear();
            else mergeHistory(feed, bars, started);
        }
        feed.ready = true;
        feed.failed = staleCatalog;
        if (!staleCatalog) feed.updatedAt = now;
        feed.snapshotConnection = generation;
        feed.refreshing = false;
        feed.dirty = true;
        feed.nextRefresh = generation != connection ? now : now.plusSeconds(feed.key.chart() && !staleCatalog ? 90 : 30);
        publish(feed, now);
    }

    private static void mergeHistory(Feed feed, List<Candle> bars, Instant started) {
        long startedMicros = started.getEpochSecond() * 1_000_000 + started.getNano() / 1000;
        for (var bar : bars) {
            var prior = feed.candles.get(bar.start());
            if (prior == null || prior.timestampMicros() == null || prior.timestampMicros() < startedMicros) {
                feed.candles.put(bar.start(), bar);
            }
        }
        feed.trimCandles();
    }

    private synchronized void refreshFailed(Feed feed) {
        feed.failed = true;
        feed.refreshing = false;
        feed.nextRefresh = Instant.now().plusSeconds(8);
        publish(feed, Instant.now());
    }

    private void publish(Feed feed, Instant now) {
        var status = status(feed);
        if (feed.dirty || !status.equals(feed.lastStatus)) {
            feed.channel.publish("snapshot", feed.batch(status));
            feed.dirty = false;
            feed.lastStatus = status;
            feed.heartbeat = now.plusSeconds(12);
        } else if (!now.isBefore(feed.heartbeat)) {
            feed.channel.publish("heartbeat", now);
            feed.heartbeat = now.plusSeconds(12);
        }
    }

    private String status(Feed feed) {
        if (!feed.ready) return feed.failed ? "error" : "loading";
        if (feed.failed) return "stale";
        if (feed.products.isEmpty()) return "empty";
        return socket == null || feed.snapshotConnection != connection || feed.products.values().stream()
            .anyMatch(product -> !acknowledged.contains(marketSubscription(feed, product))) ? "stale" : "live";
    }

    private static Subscription marketSubscription(Feed feed, Product product) {
        return new Subscription(feed.key.chart() ? "candlestick_" + feed.key.resolution() : "ticker", product.symbol());
    }

    private void reconcile(Set<Subscription> desired, Instant now) {
        if (desired.isEmpty()) {
            if (socket != null) {
                var current = socket;
                clearSocket();
                current.abort();
            }
            return;
        }
        if (socket == null) {
            if (!connecting && !now.isBefore(nextConnect)) connect();
            return;
        }
        sendSubscriptions("unsubscribe", subscribed, desired);
        sendSubscriptions("subscribe", desired, subscribed);
        subscribed = desired;
    }

    private void connect() {
        connecting = true;
        http.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(8)).buildAsync(UPSTREAM, new Listener())
            .whenComplete((connected, error) -> opened(connected, error));
    }

    private synchronized void opened(WebSocket connected, Throwable error) {
        connecting = false;
        if (error != null || snapshots.isShutdown()) {
            if (error != null) telemetry.delta.error();
            if (connected != null) connected.abort();
            backoff();
            return;
        }
        socket = connected;
        telemetry.delta.open(0, 0);
        sends = CompletableFuture.completedFuture(connected);
        lastMessage = Instant.now();
        if (recovering) {
            connection++;
            feeds.values().forEach(feed -> feed.nextRefresh = Instant.EPOCH);
        }
        recovering = false;
        send(Map.of("type", "enable_heartbeat"));
    }

    private void sendSubscriptions(String type, Set<Subscription> requested, Set<Subscription> excluded) {
        var groups = requested.stream().filter(sub -> !excluded.contains(sub)).sorted(Comparator.comparing(Subscription::symbol))
            .collect(Collectors.groupingBy(Subscription::channel, TreeMap::new, Collectors.mapping(Subscription::symbol, Collectors.toList())));
        var channels = groups.entrySet().stream().map(entry -> Map.of("name", entry.getKey(), "symbols", entry.getValue())).toList();
        if (!channels.isEmpty()) send(Map.of("type", type, "payload", Map.of("channels", channels)));
    }

    private void send(Object message) {
        var owner = socket;
        sends = sends.thenCompose(active -> active.sendText(json.writeValueAsString(message), true));
        sends.whenCompleteAsync((ignored, error) -> {
            if (error != null) {
                telemetry.delta.error();
                disconnected(owner);
            } else telemetry.delta.sent();
        });
    }

    private synchronized void disconnected(WebSocket owner) {
        if (owner != socket) return;
        clearSocket();
        owner.abort();
        recovering = true;
        backoff();
        feeds.values().forEach(feed -> publish(feed, Instant.now()));
    }

    private void clearSocket() {
        telemetry.delta.close();
        socket = null;
        subscribed = Set.of();
        acknowledged = Set.of();
    }

    private void backoff() {
        nextConnect = Instant.now().plusSeconds(reconnectSeconds);
        reconnectSeconds = Math.min(30, reconnectSeconds * 2);
    }

    private synchronized void receive(WebSocket owner, JsonNode message) {
        if (owner != socket) return;
        var now = Instant.now();
        telemetry.delta.message();
        lastMessage = now;
        var type = DeltaClient.text(message.path("type"));
        if (type == null) return;
        if ("subscriptions".equals(type)) {
            var channels = new HashSet<Subscription>();
            for (var channel : message.path("channels")) {
                if (channel.hasNonNull("error")) {
                    telemetry.delta.error();
                    disconnected(owner);
                    return;
                }
                var name = DeltaClient.text(channel.path("name"));
                for (var symbol : channel.path("symbols")) channels.add(new Subscription(name, DeltaClient.text(symbol)));
            }
            acknowledged = channels;
            telemetry.delta.subscribed((int) channels.stream().map(Subscription::symbol).distinct().count(), channels.size());
        }
        if ("ticker".equals(type) || "funding_rate".equals(type) || type.startsWith("candlestick_")) reconnectSeconds = 1;
        for (var feed : feeds.values()) {
            if (!feed.channel.hasSubscribers()) continue;
            if (feed.key.chart()) onCandle(feed, type, message, now);
            else if ("ticker".equals(type)) {
                for (var row : message.path("d")) {
                    var product = feed.products.get(row.path("i").asLong());
                    if (product != null && product.active(now) && product.symbol().equals(DeltaClient.text(row.path("s")))) {
                        onQuote(feed, DeltaClient.socketQuote(row, message, product), now);
                    }
                }
            } else if ("funding_rate".equals(type)) {
                var symbol = DeltaClient.text(message.path("sy"));
                for (var product : feed.products.values()) {
                    if (product.perpetual() && product.symbol().equals(symbol)) onQuote(feed, DeltaClient.socketFunding(message, product), now);
                }
            }
        }
    }

    private void onQuote(Feed feed, Quote quote, Instant now) {
        if (quote == null) return;
        var micros = quote.prices() == null ? null : quote.prices().timestampMicros();
        long start = telemetry.delta.begin(micros == null ? null : Instant.ofEpochMilli(micros / 1000));
        var former = feed.quotes.get(quote.productId());
        var merged = former == null ? quote : former.merge(quote);
        if (merged.equals(former)) {
            if (micros != null && former.prices() != null && former.prices().timestampMicros() != null
                    && micros < former.prices().timestampMicros()) telemetry.delta.outOfOrder();
            else telemetry.delta.duplicate();
            telemetry.delta.finish(start, false);
            return;
        }
        feed.quotes.put(quote.productId(), merged);
        telemetry.delta.finish(start, true);
        feed.updatedAt = now;
        feed.dirty = true;
    }

    private void onCandle(Feed feed, String type, JsonNode message, Instant now) {
        var product = feed.products.get(feed.key.productId());
        if (product == null || !product.active(now) || !type.equals("candlestick_" + feed.key.resolution())
            || !product.symbol().equals(DeltaClient.text(message.path("sy")))) return;
        long start = System.nanoTime();
        var bar = DeltaClient.socketCandle(message);
        if (bar == null) return;
        var before = feed.candles.get(bar.start());
        if (before != null && before.timestampMicros() != null && before.timestampMicros() >= bar.timestampMicros()) return;
        feed.candles.put(bar.start(), bar);
        telemetry.candle(start, before == null, feed.key.resolution());
        feed.trimCandles();
        feed.updatedAt = now;
        feed.channel.publish("candle", new CandleUpdate(feed.key, bar, now));
    }

    @PreDestroy
    synchronized void shutdown() {
        if (socket != null) socket.abort();
        clearSocket();
        snapshots.shutdownNow();
    }

    private record Subscription(String channel, String symbol) {}

    private static final class Feed {
        final Selection key;
        final OrderedChannel channel;
        Map<Long, Product> products = Map.of();
        final Map<Long, Quote> quotes = new HashMap<>();
        final TreeMap<Long, Candle> candles = new TreeMap<>();
        Instant nextRefresh = Instant.EPOCH;
        Instant lastViewed = Instant.now();
        Instant heartbeat = Instant.EPOCH;
        Instant updatedAt;
        long snapshotConnection = -1;
        String lastStatus;
        boolean ready;
        boolean failed;
        boolean dirty;
        boolean refreshing;

        Feed(Selection key, OrderedChannel channel) {
            this.key = key;
            this.channel = channel;
        }

        void trimCandles() { while (candles.size() > 750) candles.pollFirstEntry(); }

        Snapshot batch(String status) {
            return new Snapshot(key, status, updatedAt, List.copyOf(products.values()), List.copyOf(quotes.values()),
                List.copyOf(candles.values()));
        }
    }

    private final class Listener implements WebSocket.Listener {
        private final StringBuilder frame = new StringBuilder();

        @Override
        public CompletionStage<?> onText(WebSocket owner, CharSequence data, boolean last) {
            frame.append(data);
            if (last) {
                try { receive(owner, json.readTree(frame.toString())); }
                catch (RuntimeException invalidFrame) { telemetry.delta.error(); disconnected(owner); }
                finally { frame.setLength(0); }
            }
            owner.request(1);
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public CompletionStage<?> onClose(WebSocket owner, int statusCode, String reason) {
            disconnected(owner);
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public void onError(WebSocket owner, Throwable error) { telemetry.delta.error(); disconnected(owner); }
    }
}
