package com.markews.data_ingestion.client;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.*;
import com.markews.data_ingestion.service.*;
import io.socket.client.IO;
import io.socket.client.Socket;

import java.math.BigDecimal;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

import org.json.JSONObject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Component
public class CoinDcxSocketClient {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(CoinDcxSocketClient.class);
    private final CoinDcxProperties p;
    private final CoinDcxMarketResolver resolver;
    private final BitcoinMarketCache cache;
    private final BitcoinMarketStreamService stream;
    private final MarketDataPersistenceQueue persistence;
    private final MarketDataRecoveryService recovery;
    private final SpotMarketService spot;
    private final ObjectMapper mapper;
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "coindcx-reconnect");
        t.setDaemon(true);
        return t;
    });
    private volatile Socket socket;
    private volatile boolean stopping;
    private volatile long backoff;
    private volatile ScheduledFuture<?> reconnectFuture;
    private final AtomicBoolean reconnectScheduled = new AtomicBoolean();

    public CoinDcxSocketClient(CoinDcxProperties p, CoinDcxMarketResolver resolver, BitcoinMarketCache cache, BitcoinMarketStreamService stream, ObjectMapper mapper, MarketDataPersistenceQueue persistence, MarketDataRecoveryService recovery, SpotMarketService spot) {
        this.p = p;
        this.resolver = resolver;
        this.cache = cache;
        this.stream = stream;
        this.persistence = persistence;
        this.recovery = recovery;
        this.spot = spot;
        this.mapper = mapper;
        this.backoff = p.socket().reconnectDelayMs();
    }

    public void start() {
        connect();
    }

    private synchronized void connect() {
        if (stopping) return;
        try {
            if (socket != null) {
                if (socket.connected()) return;
                socket.off();
                socket.disconnect();
            }
            var catalog = resolver.catalog();
            var market = catalog.bitcoin();
            var historyMarkets = catalog.fullHistory();
            IO.Options options = IO.Options.builder().setTransports(new String[]{"websocket"}).setReconnection(false).build();
            Socket s = IO.socket(URI.create(p.socketUrl()), options);
            socket = s;
            s.on(Socket.EVENT_CONNECT, args -> {
                if (s != socket || stopping) return;
                ScheduledFuture<?> pending = reconnectFuture;
                if (pending != null) pending.cancel(false);
                reconnectScheduled.set(false);
                backoff = p.socket().reconnectDelayMs();
                cache.connection("CONNECTED", market == null ? null : market.pair(), null);
                stream.publish("connection-status", cache.status());
                int trackedCount = resolver.knownCatalog().tracked().size();
                telemetry.coin.open(trackedCount, 1 + trackedCount + historyMarkets.size() * (1 + p.history().intervals().size()));
                spot.connection(true);
                join("currentPrices@spot@1s");
                for (var tracked : resolver.knownCatalog().tracked()) join(tracked.pair() + "@prices");
                for (var full : historyMarkets) {
                    join(full.pair() + "@trades");
                    for (String interval : p.history().intervals()) join(full.pair() + "_" + interval);
                }
                recovery.triggerRecovery();
                spot.refreshAsync();
            });
            s.on(Socket.EVENT_DISCONNECT, args -> {
                if (s != socket || stopping) return;
                telemetry.coin.close();
                cache.connection("DISCONNECTED", market == null ? null : market.pair(), null);
                stream.publish("connection-status", cache.status());
                spot.connection(false);
                scheduleReconnect();
            });
            s.on(Socket.EVENT_CONNECT_ERROR, args -> {
                if (s != socket || stopping) return;
                telemetry.coin.error();
                telemetry.coin.close();
                String error = args.length == 0 ? "Connection error" : String.valueOf(args[0]);
                cache.connection("ERROR", market == null ? null : market.pair(), error);
                stream.publish("connection-status", cache.status());
                spot.connection(false);
                scheduleReconnect();
            });
            s.on("price-change", args -> {
                if (s == socket && s.connected()) handlePrices(false, args, market, resolver.knownCatalog().tracked());
            });
            s.on("currentPrices@spot#update", args -> {
                if (s != socket || !s.connected()) return;
                handlePrices(true, args, market, resolver.knownCatalog().tracked());
            });
            s.on("new-trade", args -> {
                if (s == socket && s.connected()) handleHistory("trade", args, market, historyMarkets);
            });
            s.on("candlestick", args -> {
                if (s == socket && s.connected()) handleHistory("candle", args, market, historyMarkets);
            });
            s.connect();
        } catch (Exception ex) {
            telemetry.coin.error();
            telemetry.coin.close();
            log.warn("Could not initialize CoinDCX socket: {}", ex.getMessage());
            cache.connection("ERROR", null, ex.getMessage());
            stream.publish("connection-status", cache.status());
            spot.connection(false);
            scheduleReconnect();
        }
    }

    private void join(String channel) {
        Socket s = socket;
        if (s != null && s.connected()) {
            s.emit("join", new JSONObject(java.util.Map.of("channelName", channel)));
            telemetry.coin.sent();
        }
    }

    void handlePrices(boolean batch, Object[] args, CoinDcxMarket bitcoin, List<CoinDcxMarket> markets) {
        telemetry.coin.message();
        if (args.length == 0) return;
        try {
            var updates = priceUpdates(payload(String.valueOf(args[0])), batch, markets);
            Instant received = Instant.now();
            for (var update : updates) {
                if (update.market().equals(bitcoin)) bitcoinPrice(bitcoin, update.value(), update.timestamp(), received);
                spot.socketPrice(update.market(), update.value(), update.timestamp(), received);
            }
        } catch (Exception error) {
            telemetry.coin.error();
            log.debug("Ignoring malformed CoinDCX price event", error);
        }
    }

    record PriceUpdate(CoinDcxMarket market, BigDecimal value, Instant timestamp) {
    }

    private List<PriceUpdate> priceUpdates(JsonNode root, boolean batch, List<CoinDcxMarket> markets) {
        JsonNode data = root.has("data") ? payload(root.get("data")) : root;
        List<PriceUpdate> updates = new ArrayList<>();
        if (batch) {
            JsonNode prices = data.path("prices");
            Instant timestamp = time(data, "ts");
            for (var market : markets) addPrice(updates, market, decimal(prices, market.symbol()), timestamp);
        } else {
            String channel = identifier(root, "channel", "channelName", "pair", "s", "symbol");
            if (data.isArray()) data.forEach(item -> addPairPrice(updates, item, channel, markets));
            else addPairPrice(updates, data, channel, markets);
        }
        return updates;
    }

    private static void addPairPrice(List<PriceUpdate> updates, JsonNode data, String channel, List<CoinDcxMarket> markets) {
        String instrument = identifier(data, "s", "symbol", "pair", "market", "channel", "channelName");
        if (instrument == null) instrument = channel;
        // Some per-pair events omit the identifier. The keyed spot feed handles those safely.
        for (var market : markets) {
            if (matches(market, instrument)) {
                addPrice(updates, market, decimal(data, "p"), time(data, "T"));
                return;
            }
        }
    }

    private static void addPrice(List<PriceUpdate> updates, CoinDcxMarket market, BigDecimal value, Instant timestamp) {
        if (value != null && value.signum() > 0 && timestamp != null) updates.add(new PriceUpdate(market, value, timestamp));
    }

    private static boolean matches(CoinDcxMarket market, String instrument) {
        return market != null && instrument != null && (instrument.equalsIgnoreCase(market.symbol())
                || instrument.equalsIgnoreCase(market.pair()) || instrument.equalsIgnoreCase(market.pair() + "@prices"));
    }

    private static String identifier(JsonNode node, String... keys) {
        for (String key : keys) if (node.hasNonNull(key)) return node.get(key).asText();
        return null;
    }

    private JsonNode payload(String value) {
        return payload(mapper.readTree(value));
    }

    private JsonNode payload(JsonNode value) {
        return value.isValueNode() && !value.isNull() ? mapper.readTree(value.asText()) : value;
    }

    private void bitcoinPrice(CoinDcxMarket market, BigDecimal price, Instant timestamp, Instant received) {
        var old = cache.quote();
        var quote = new BitcoinQuote(p.symbol(), market.pair(), price, old == null ? null : old.bidPrice(),
                old == null ? null : old.askPrice(), old == null ? null : old.high24h(), old == null ? null : old.low24h(),
                old == null ? null : old.volume24h(), old == null ? null : old.change24h(), timestamp, received, "SOCKET");
        boolean accepted = cache.quote(quote);
        cache.message(accepted);
        if (accepted) {
            persistence.quote(quote);
            stream.publish("quote", quote);
        }
    }

    void handleHistory(String kind, Object[] args, CoinDcxMarket primary, List<CoinDcxMarket> markets) {
        try {
            telemetry.coin.message();
            if (args.length == 0) return;
            JsonNode root = payload(String.valueOf(args[0]));
            JsonNode data = root.has("data") ? payload(root.get("data")) : root;
            String channel = identifier(root, "channel", "channelName", "pair", "s", "symbol");
            if (data.isArray()) {
                for (JsonNode item : data) handleHistoryData(kind, item, channel, primary, markets);
                return;
            }
            handleHistoryData(kind, data, channel, primary, markets);
        } catch (Exception e) {
            telemetry.coin.error();
            log.debug("Ignoring malformed CoinDCX {} event: {}", kind, e.getMessage());
        }
    }

    private void handleHistoryData(String kind, JsonNode n, String envelope, CoinDcxMarket primary,
                                   List<CoinDcxMarket> markets) {
        try {
            String channel = identifier(n, "channel", "channelName");
            String instrument = identifier(n, "s", "symbol", "pair", "market");
            String interval = identifier(n, "i");
            boolean tradeEvent = kind.equals("trade");
            if (!tradeEvent && interval == null) {
                String hint = channel == null ? envelope : channel;
                if (hint != null) {
                    for (String candidate : p.history().intervals()) {
                        if (hint.endsWith("_" + candidate)) interval = candidate;
                    }
                }
                if (interval == null) interval = p.candleInterval();
            }
            if (!tradeEvent && !p.history().intervals().contains(interval)) return;
            String suffix = tradeEvent ? "@trades" : "_" + interval;
            var market = historyMarket(markets, suffix, instrument, channel, envelope);
            if (market == null) return;
            boolean legacy = market.equals(primary);
            String symbol = legacy ? p.symbol() : market.symbol();
            Instant now = Instant.now();
            if (legacy) cache.message(false);
            if (tradeEvent) {
                BigDecimal tradePrice = decimal(n, "p"), quantity = decimal(n, "q");
                Instant tradeTime = time(n, "T");
                if (tradePrice == null || quantity == null || tradeTime == null) return;
                var trade = new BitcoinTrade(tradePrice, quantity, tradeTime, n.has("m") ? (n.path("m").isNumber() ? n.path("m").asInt() != 0 : n.path("m").asBoolean()) : null, symbol, now, n.hasNonNull("t") ? n.path("t").asText() : null);
                cache.trade(market.pair(), trade);
                persistence.trade(trade, market.pair());
                if (legacy) stream.publish("trade", trade);
                stream.publishSpotEvent(market.pair(), "trade", trade);
            } else {
                var candle = new BitcoinCandle(symbol, market.pair(), interval, time(n, "t"), time(n, "T"), decimal(n, "o"), decimal(n, "h"), decimal(n, "l"), decimal(n, "c"), decimal(n, "v"), decimal(n, "q"), n.path("x").asBoolean());
                if (candle.openTime() != null && candle.open() != null && candle.high() != null && candle.low() != null && candle.close() != null && candle.volume() != null) {
                    cache.candle(candle);
                    persistence.candle(candle);
                    if (legacy) stream.publish("candle", candle);
                    stream.publishSpotEvent(market.pair(), "candle", candle);
                }
            }
        } catch (Exception e) {
            telemetry.coin.error();
            log.debug("Ignoring malformed CoinDCX {} payload: {}", kind, e.getMessage());
        }
    }

    private static CoinDcxMarket historyMarket(List<CoinDcxMarket> markets, String suffix, String... identifiers) {
        if (java.util.Arrays.stream(identifiers).allMatch(java.util.Objects::isNull)) {
            return markets.size() == 1 ? markets.getFirst() : null;
        }
        return markets.stream().filter(market -> java.util.Arrays.stream(identifiers).allMatch(value ->
                value == null || value.equalsIgnoreCase(market.symbol()) || value.equalsIgnoreCase(market.pair())
                        || value.equalsIgnoreCase(market.pair() + suffix))).findFirst().orElse(null);
    }

    private static BigDecimal decimal(JsonNode n, String k) {
        try {
            return n.hasNonNull(k) ? new BigDecimal(n.get(k).asText()) : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static Instant time(JsonNode n, String k) {
        try {
            return n.hasNonNull(k) ? Instant.ofEpochMilli(Long.parseLong(n.get(k).asText())) : null;
        } catch (Exception e) {
            return null;
        }
    }

    private void scheduleReconnect() {
        if (stopping || !reconnectScheduled.compareAndSet(false, true)) return;
        long wait = backoff;
        backoff = Math.min((long) (backoff * p.socket().reconnectMultiplier()), p.socket().reconnectMaxDelayMs());
        reconnectFuture = scheduler.schedule(TraceTasks.capture(() -> {
            reconnectScheduled.set(false);
            connect();
        }), wait, TimeUnit.MILLISECONDS);
    }

    @org.springframework.context.event.EventListener(org.springframework.context.event.ContextClosedEvent.class)
    public void stop() {
        stopping = true;
        telemetry.coin.close();
        if (reconnectFuture != null) reconnectFuture.cancel(false);
        if (socket != null) socket.disconnect();
        scheduler.shutdownNow();
    }
}
