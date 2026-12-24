package com.markews.data_ingestion.alpaca;

import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.net.http.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
class AlpacaSocket {
    private static final List<String> CHANNELS = List.of("trades","quotes","bars","updatedBars","dailyBars","statuses");
    private final UsMarket market;
    private final HttpClient http = HttpClient.newHttpClient();
    private final AlpacaClient client;
    private final AlpacaPrices prices;
    private final AlpacaSubscriptions subscriptions;
    private final AlpacaHistory history;
    private final UsInstruments instruments;
    private WebSocket socket;
    private Instant deadline, retry = Instant.EPOCH, ping = Instant.EPOCH, pong;
    private int attempts;
    private boolean stopped;
    private Set<String> expected = Set.of();
    volatile Set<String> actual = Set.of();
    volatile String state = "DISCONNECTED", error = "";
    volatile Instant lastEvent;

    AlpacaSocket(UsMarket market, AlpacaClient client, AlpacaPrices prices, AlpacaSubscriptions subscriptions,
            AlpacaHistory history, UsInstruments instruments) {
        this.market = market;
        this.client = client;
        this.prices = prices;
        this.subscriptions = subscriptions;
        this.history = history;
        this.instruments = instruments;
        client.metrics.gauge("alpaca.websocket.connected",this,s -> s.socket != null && s.deadline == null ? 1 : 0);
        client.metrics.gauge("alpaca.websocket.subscribed.symbols",this,s -> s.actual.size());
    }

    @Scheduled(fixedDelay = 500)
    synchronized void tick() {
        var now = Instant.now();
        if (!client.available() && socket != null) disconnect(true);
        if (stopped || !client.available() || state.equals("FAILED")) return;
        if (!client.config.streamUrl().endsWith("/"+client.config.getFeed())) {
            error = "Stream URL and feed do not match";
            state = "FAILED";
            return;
        }
        if (deadline != null) {
            if (now.isAfter(deadline)) disconnect(false);
            return;
        }
        if (socket == null) {
            if (now.isBefore(retry)) return;
            state = "CONNECTING";
            deadline = now.plusSeconds(25);
            http.newWebSocketBuilder().connectTimeout(client.config.getTimeout())
                    .buildAsync(URI.create(client.config.streamUrl()),new Listener())
                    .exceptionally(e -> { synchronized (this) { if (socket == null) disconnect(false); } return null; });
            return;
        }
        if (pong != null && pong.isBefore(now)) {
            disconnect(false);
            return;
        }
        if (ping.isBefore(now)) {
            ping = now.plusSeconds(30);
            pong = now.plusSeconds(15);
            socket.sendPing(java.nio.ByteBuffer.allocate(0));
        }
        var target = subscriptions.desired();
        if (target.equals(actual)) return;
        var remove = new LinkedHashSet<>(actual);
        remove.removeAll(target);
        var add = new LinkedHashSet<>(target);
        add.removeAll(actual);
        boolean adding = remove.isEmpty();
        expected = new LinkedHashSet<>(actual);
        if (adding) expected.addAll(add);
        else expected.removeAll(remove);
        var payload = new HashMap<String,Object>();
        payload.put("action",adding ? "subscribe" : "unsubscribe");
        CHANNELS.forEach(c -> payload.put(c,adding ? add : remove));
        state = "SUBSCRIBING";
        deadline = now.plusSeconds(15);
        socket.sendText(client.json.writeValueAsString(payload),true);
        client.telemetry.alpaca.sent();
    }

    synchronized void receive(String payload) {
        client.telemetry.alpaca.message();
        for (var n : client.json.readTree(payload)) {
            lastEvent = Instant.now();
            client.received.increment();
            switch (n.path("T").asString("")) {
                case "success" -> {
                    if ("authenticated".equals(n.path("msg").asString(""))) {
                        state = "AUTHENTICATED";
                        deadline = null;
                        if (attempts > 0) recover();
                        attempts = 0;
                        error = "";
                    }
                }
                case "subscription" -> {
                    for (var channel : CHANNELS) {
                        Set<String> confirmed = new HashSet<>();
                        for (JsonNode name : n.path(channel)) confirmed.add(name.asString());
                        if (!confirmed.equals(expected)) { disconnect(false); return; }
                    }
                    actual = Set.copyOf(expected);
                    client.telemetry.alpaca.subscribed(actual.size(), actual.size() * CHANNELS.size());
                    deadline = null;
                    state = "CONNECTED";
                }
                case "error" -> {
                    client.telemetry.alpaca.error();
                    int code = n.path("code").asInt();
                    error = "Stream error " + code;
                    disconnect(Set.of(400,401,402,403,405,409,410).contains(code));
                    return;
                }
                default -> {
                    try { prices.event(n); }
                    catch (RuntimeException e) { client.dropped.increment(); }
                }
            }
        }
    }

    private synchronized void disconnect(boolean permanent) {
        client.telemetry.alpaca.close();
        var old = socket;
        socket = null;
        expected = actual = Set.of();
        deadline = pong = null;
        if (old != null) old.abort();
        var settings = client.config.getWebsocket();
        if (stopped) state = "DISCONNECTED";
        else if (permanent || !settings.isReconnectEnabled()) state = "FAILED";
        else {
            state = "RECONNECTING";
            client.metrics.counter("alpaca.websocket.reconnects").increment();
            long backoff = settings.getReconnectInitialDelay().toMillis() * (1L << Math.min(attempts++,12));
            retry = Instant.now().plusMillis(Math.min(settings.getReconnectMaxDelay().toMillis(),
                    (long)(backoff*ThreadLocalRandom.current().nextDouble(.8,1.2))));
        }
    }

    @Scheduled(cron = "${alpaca.sync.reconcile-cron:0 */15 4-19 * * MON-FRI}", zone = "America/New_York")
    void reconcile() {
        if (client.config.getSync().isReconciliationEnabled()
                && !"HOLIDAY".equals(market.session(Instant.now()))) recover();
    }


    @Scheduled(cron = "${alpaca.sync.close-cron:0 10 13,16,20 * * MON-FRI}", zone = "America/New_York")
    void afterClose() {
        int close = market.close(LocalDate.now(UsMarket.NY));
        if (client.config.getSync().isReconciliationEnabled() && close > 0
                && LocalTime.now(UsMarket.NY).toSecondOfDay() >= close*60) {
            recover();
            prices.refresh(subscriptions.active()).subscribe();
        }
    }

    private void recover() {
        history.schedule(subscriptions.active(),1,true,true,"raw");
        instruments.schedule(true,true);
    }

    @PreDestroy synchronized void stop() {
        stopped = true;
        disconnect(false);
        http.shutdown();
    }

    final class Listener implements WebSocket.Listener {
        final StringBuilder frame = new StringBuilder();
        public void onOpen(WebSocket ws) {
            synchronized (AlpacaSocket.this) {
                if (stopped || !client.available() || !"CONNECTING".equals(state)) { ws.abort(); return; }
                socket = ws;
                client.telemetry.alpaca.open(0, 0);
                state = "AUTHENTICATING";
                deadline = Instant.now().plusSeconds(10);
                ws.sendText(client.authentication(),true);
                client.telemetry.alpaca.sent();
                ws.request(1);
            }
        }
        public CompletionStage<?> onText(WebSocket ws, CharSequence text, boolean last) {
            synchronized (AlpacaSocket.this) {
                if (socket != ws) return null;
                if (frame.length()+text.length() > 2_097_152) { disconnect(false); return null; }
                frame.append(text);
                if (last) {
                    receive(frame.toString());
                    frame.setLength(0);
                }
                ws.request(1);
            }
            return null;
        }
        public CompletionStage<?> onPong(WebSocket ws, java.nio.ByteBuffer data) {
            synchronized (AlpacaSocket.this) { if (socket == ws) pong = null; }
            ws.request(1);
            return null;
        }
        public CompletionStage<?> onClose(WebSocket ws, int code, String reason) {
            synchronized (AlpacaSocket.this) { if (socket == ws) disconnect(false); }
            return null;
        }
        public void onError(WebSocket ws, Throwable cause) { client.telemetry.alpaca.error(); onClose(ws,0,""); }
    }
}
