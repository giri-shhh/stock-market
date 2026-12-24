package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.FeedMetrics;
import java.io.ByteArrayOutputStream;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;

import com.google.protobuf.InvalidProtocolBufferException;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.FeedResponse;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import tools.jackson.databind.json.JsonMapper;

final class UpstoxSocket implements WebSocket.Listener {
    private static final int MAX_FRAME_BYTES = 2 * 1024 * 1024;
    private static final long IDLE_LIMIT = Duration.ofSeconds(90).toNanos();
    private static final long START_LIMIT = Duration.ofSeconds(15).toNanos();
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final ByteArrayOutputStream message = new ByteArrayOutputStream();
    private final List<Instrument> instruments;
    private final BiConsumer<UpstoxSocket, FeedResponse> handle;
    private final long started = System.nanoTime();
    private volatile long lastActivity = started;
    private volatile boolean receivedFeed;
    private volatile boolean closed;
    private final FeedMetrics metrics;
    private volatile WebSocket socket;
    private java.util.concurrent.CompletableFuture<WebSocket> send;
    private Set<String> upgraded = Set.of();
    private Set<String> depth = Set.of();
    private Set<String> full = Set.of();

    UpstoxSocket(List<Instrument> instruments, BiConsumer<UpstoxSocket, FeedResponse> handle, FeedMetrics metrics) {
        this.metrics = metrics;
        this.instruments = instruments;
        this.handle = handle;
    }

    @Override
    public synchronized void onOpen(WebSocket opened) {
        socket = opened;
        if (closed) {
            opened.abort();
            return;
        }
        metrics.open(instruments.size(), instruments.size());
        opened.request(1);
        send = java.util.concurrent.CompletableFuture.completedFuture(opened);
        for (String mode : List.of("full", "ltpc")) {
            var keys = instruments.stream().filter(instrument -> instrument.minuteCandles() == mode.equals("full"))
                    .map(Instrument::instrumentKey).toList();
            command("sub", mode, keys);
        }
    }

    synchronized void equityFullMode(Set<String> keys) {
        if (send == null || closed || upgraded.equals(keys)) return;
        upgraded = Set.copyOf(keys);
        reconcile();
    }

    synchronized void marketDepth(Set<String> keys) {
        if (send == null || closed || depth.equals(keys)) return;
        depth = Set.copyOf(keys);
        reconcile();
    }

    // A chain, order book and stock panel can all own the same full-mode key.
    private void reconcile() {
        var keys = new java.util.HashSet<>(depth);
        keys.addAll(upgraded);
        var base = instruments.stream().collect(java.util.stream.Collectors.toMap(Instrument::instrumentKey,
                Instrument::minuteCandles));
        var removed = full.stream().filter(key -> !keys.contains(key)).toList();
        var added = keys.stream().filter(key -> !full.contains(key)).toList();
        command("unsub", "full", removed.stream().filter(key -> !base.containsKey(key)).toList());
        command("change_mode", "ltpc", removed.stream().filter(key -> Boolean.FALSE.equals(base.get(key))).toList());
        command("sub", "full", added.stream().filter(key -> !base.containsKey(key)).toList());
        command("change_mode", "full", added.stream().filter(key -> Boolean.FALSE.equals(base.get(key))).toList());
        full = keys;
        int count = base.size() + (int) keys.stream().filter(key -> !base.containsKey(key)).count();
        metrics.subscribed(count, count);
    }

    private void command(String method, String mode, List<String> keys) {
        if (keys.isEmpty()) return;
        byte[] data = JSON.writeValueAsBytes(Map.of("guid", UUID.randomUUID().toString(), "method", method,
                "data", Map.of("mode", mode, "instrumentKeys", keys)));
        send = send.thenCompose(ws -> ws.sendBinary(ByteBuffer.wrap(data), true)).orTimeout(8, TimeUnit.SECONDS);
        send.thenRun(metrics::sent);
        send.exceptionally(error -> {
            metrics.error();
            abort();
            return null;
        });
    }

    @Override
    public CompletionStage<?> onBinary(WebSocket ws, ByteBuffer data, boolean last) {
        if (message.size() + data.remaining() > MAX_FRAME_BYTES) {
            metrics.error();
            abort();
            return null;
        }
        byte[] chunk = new byte[data.remaining()];
        data.get(chunk);
        message.writeBytes(chunk);
        if (last) {
            metrics.message();
            try {
                FeedResponse frame = FeedResponse.parseFrom(message.toByteArray());
                if (frame.hasMarketInfo() || frame.getFeedsCount() > 0) {
                    receivedFeed = true;
                    lastActivity = System.nanoTime();
                    handle.accept(this, frame);
                }
            } catch (InvalidProtocolBufferException invalid) {
                metrics.error();
                abort();
                return null;
            } finally {
                message.reset();
            }
        }
        ws.request(1);
        return null;
    }

    @Override
    public CompletionStage<?> onPing(WebSocket ws, ByteBuffer data) {
        lastActivity = System.nanoTime();
        return WebSocket.Listener.super.onPing(ws, data);
    }

    @Override
    public CompletionStage<?> onPong(WebSocket ws, ByteBuffer data) {
        lastActivity = System.nanoTime();
        return WebSocket.Listener.super.onPong(ws, data);
    }

    @Override
    public CompletionStage<?> onClose(WebSocket ws, int code, String reason) {
        markClosed();
        return null;
    }

    @Override
    public void onError(WebSocket ws, Throwable error) {
        metrics.error();
        abort();
    }

    boolean healthy() {
        long now = System.nanoTime();
        return !closed && (receivedFeed ? now - lastActivity < IDLE_LIMIT : now - started < START_LIMIT);
    }

    private synchronized void markClosed() {
        if (!closed && socket != null) metrics.close();
        closed = true;
    }

    void abort() {
        markClosed();
        var current = socket;
        if (current != null) current.abort();
    }
}
