package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

public final class OptionChainMetrics {
    private final Counter attempts, errors;
    private final Timer refresh;
    private final AtomicLong last = new AtomicLong();
    private final AtomicInteger strikes = new AtomicInteger();

    OptionChainMetrics(MeterRegistry registry, String provider) {
        String[] tags = {"provider", provider};
        attempts = registry.counter("market.option.chain.refresh.total", tags);
        errors = registry.counter("market.option.chain.errors", tags);
        refresh = registry.timer("market.option.chain.refresh", tags);
        Gauge.builder("market.option.chain.age.seconds", last, FeedMetrics::age).tags(tags).register(registry);
        Gauge.builder("market.option.chain.strikes", strikes, AtomicInteger::get).tags(tags).register(registry);
    }

    public void record(long start, int size) {
        refresh.record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
        attempts.increment();
        if (size < 0) {
            errors.increment();
        } else {
            strikes.set(size);
            last.set(System.currentTimeMillis());
        }
    }
}
