package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/** One per configured feed, never per symbol or socket instance. */
public final class FeedMetrics {
    private final boolean enabled;
    private final String provider;
    private final ObservationRegistry observations;
    private final Counter received, processed, dropped, duplicate, outOfOrder;
    private final Counter connections, disconnects, reconnects, incoming, outgoing, errors;
    private final AtomicInteger connected = new AtomicInteger();
    private final AtomicInteger subscriptions = new AtomicInteger();
    private final AtomicInteger instruments = new AtomicInteger();
    private final AtomicLong last = new AtomicLong();
    private final Timer processing, latency;
    private boolean opened;

    FeedMetrics(MeterRegistry registry, ObservationRegistry observations, String provider) {
        this.enabled = observations != ObservationRegistry.NOOP;
        this.provider = provider;
        this.observations = observations;
        String[] tags = {"provider", provider};
        received = registry.counter("market.ticks.received", tags);
        processed = registry.counter("market.ticks.processed", tags);
        dropped = registry.counter("market.ticks.dropped", tags);
        duplicate = registry.counter("market.ticks.duplicate", tags);
        outOfOrder = registry.counter("market.ticks.out.of.order", tags);
        processing = registry.timer("market.tick.processing", tags);
        latency = registry.timer("market.feed.latency", tags);
        freshness(registry, last, tags);
        connections = registry.counter("market.websocket.connections", tags);
        disconnects = registry.counter("market.websocket.disconnects", tags);
        reconnects = registry.counter("market.websocket.reconnects", tags);
        incoming = registry.counter("market.websocket.messages.received", tags);
        outgoing = registry.counter("market.websocket.messages.sent", tags);
        errors = registry.counter("market.websocket.errors", tags);
        Gauge.builder("market.websocket.connected", connected, AtomicInteger::get).tags(tags).register(registry);
        Gauge.builder("market.active.subscriptions", subscriptions, AtomicInteger::get).tags(tags).register(registry);
        Gauge.builder("market.instruments.tracked", instruments, AtomicInteger::get).tags(tags).register(registry);
    }

    static double age(AtomicLong timestamp) {
        long value = timestamp.get();
        return value == 0 ? Double.NaN : Math.max(0, System.currentTimeMillis() - value) / 1000d;
    }

    private static void freshness(MeterRegistry registry, AtomicLong value, String... tags) {
        Gauge.builder("market.feed.age.seconds", value, FeedMetrics::age).tags(tags).register(registry);
        Gauge.builder("market.feed.last.received.timestamp.seconds", value, v -> v.get() / 1000d)
                .tags(tags).register(registry);
    }

    public synchronized void open(int tracked, int subscribed) {
        if (!enabled) return;
        if (connected.getAndSet(1) == 0) {
            Observation.createNotStarted("market.flow", observations).contextualName("websocket.open")
                    .lowCardinalityKeyValue("provider", provider).observe(() -> connections.increment());
            if (opened) reconnects.increment();
            opened = true;
        }
        subscribed(tracked, subscribed);
    }

    public void subscribed(int tracked, int subscribed) {
        instruments.set(tracked);
        subscriptions.set(subscribed);
    }

    public synchronized void close() {
        if (connected.getAndSet(0) == 1) {
            Observation.createNotStarted("market.flow", observations).contextualName("websocket.close")
                    .lowCardinalityKeyValue("provider", provider).observe(() -> disconnects.increment());
        }
        subscriptions.set(0);
    }

    int activeClients() { return connected.get(); }

    public void error() { errors.increment(); }
    public void message() { incoming.increment(); }
    public void sent() { outgoing.increment(); }

    public long begin(Instant exchangeTime) {
        if (!enabled) return 0;
        long start = System.nanoTime();
        long now = System.currentTimeMillis();
        received.increment();
        last.set(now);
        if (exchangeTime != null) {
            long seconds = exchangeTime.getEpochSecond();
            if (seconds > 0 && seconds <= now / 1000) {
                latency.record(Math.max(0, now - exchangeTime.toEpochMilli()), TimeUnit.MILLISECONDS);
            }
        }
        return start;
    }

    public void finish(long start, boolean accepted) {
        if (!enabled) return;
        (accepted ? processed : dropped).increment();
        processing.record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
    }

    public void duplicate() { duplicate.increment(); }
    public void outOfOrder() { outOfOrder.increment(); }
}
