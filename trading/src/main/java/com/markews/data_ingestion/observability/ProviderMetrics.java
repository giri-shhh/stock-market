package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import java.io.IOException;
import java.net.SocketTimeoutException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import java.util.function.IntConsumer;
import org.springframework.http.client.ClientHttpRequestInterceptor;
import org.springframework.web.reactive.function.client.ExchangeFilterFunction;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/** Measures one network attempt. Cancellations do not change availability. */
public final class ProviderMetrics {
    private final boolean enabled;
    private final String provider;
    private final ObservationRegistry observations;
    private final Counter requests, errors, limited, timeouts, retries;
    private final Timer latency, cancelled, pages;
    private final AtomicLong lastSuccess = new AtomicLong();
    private final AtomicInteger available = new AtomicInteger(-1);

    ProviderMetrics(MeterRegistry registry, ObservationRegistry observations, String provider) {
        this.enabled = observations != ObservationRegistry.NOOP;
        this.provider = provider;
        this.observations = observations;
        String[] tags = {"provider", provider};
        requests = registry.counter("market.provider.requests", tags);
        errors = registry.counter("market.provider.errors", tags);
        limited = registry.counter("market.provider.rate.limit", tags);
        timeouts = registry.counter("market.provider.timeouts", tags);
        retries = registry.counter("market.provider.retries", tags);
        latency = registry.timer("market.provider.latency", "provider", provider, "status", "completed");
        cancelled = registry.timer("market.provider.latency", "provider", provider, "status", "cancelled");
        pages = registry.timer("market.provider.pagination", tags);
        Gauge.builder("market.provider.last.success.timestamp.seconds", lastSuccess,
                v -> v.get() == 0 ? Double.NaN : v.get() / 1000d).tags(tags).register(registry);
        Gauge.builder("market.provider.available", available, v -> v.get() < 0 ? Double.NaN : v.get())
                .tags(tags).register(registry);
    }

    public void retry() { retries.increment(); }

    private long start() {
        requests.increment();
        return System.nanoTime();
    }

    private void end(long start, int status, Throwable failure) {
        if (status < 0) return;
        latency.record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
        boolean success = failure == null && status >= 200 && status < 400;
        if (success) lastSuccess.set(System.currentTimeMillis());
        else errors.increment();
        if (status == 429) limited.increment();
        if (status == 408 || status == 504 || timeout(failure)) timeouts.increment();
        available.set(success ? 1 : 0);
    }

    private static boolean timeout(Throwable failure) {
        for (int depth = 0; failure != null && depth < 8; depth++, failure = failure.getCause()) {
            if (failure instanceof TimeoutException || failure instanceof HttpTimeoutException
                    || failure instanceof SocketTimeoutException) return true;
        }
        return false;
    }

    ClientHttpRequestInterceptor interceptor() {
        return (request, body, chain) -> {
            long started = start();
            try {
                var response = chain.execute(request, body);
                end(started, response.getStatusCode().value(), null);
                return response;
            } catch (IOException | RuntimeException failure) {
                end(started, 0, failure);
                throw failure;
            }
        };
    }

    private Observation startRequest() {
        return Observation.createNotStarted("market.flow", observations).contextualName("provider.request")
                .lowCardinalityKeyValue("provider", provider).start();
    }

    public <T> HttpResponse<T> send(HttpClient client, HttpRequest request, HttpResponse.BodyHandler<T> body)
            throws IOException, InterruptedException {
        if (!enabled) return client.send(request, body);
        long started = start();
        var span = startRequest();
        try (var scope = span.openScope()) {
            var response = client.send(request, body);
            span.lowCardinalityKeyValue("status", Integer.toString(response.statusCode()));
            end(started, response.statusCode(), null);
            return response;
        } catch (InterruptedException interrupted) {
            span.lowCardinalityKeyValue("status", "cancelled");
            cancel(started);
            throw interrupted;
        } catch (IOException | RuntimeException failure) {
            span.error(failure);
            end(started, 0, failure);
            throw failure;
        } finally {
            span.stop();
        }
    }

    public <T> CompletableFuture<HttpResponse<T>> sendAsync(HttpClient client, HttpRequest request,
                                                           HttpResponse.BodyHandler<T> body) {
        if (!enabled) return client.sendAsync(request, body);
        long started = start();
        var span = startRequest();
        try (var scope = span.openScope()) {
            var future = client.sendAsync(request, body);
            future.whenComplete((response, failure) -> {
                try {
                    if (future.isCancelled()) {
                        span.lowCardinalityKeyValue("status", "cancelled");
                        cancel(started);
                    } else {
                        if (failure != null) span.error(failure);
                        end(started, response == null ? 0 : response.statusCode(), failure);
                    }
                } finally {
                    span.stop();
                }
            });
            return future; // Preserve cancellation of the original transport.
        } catch (RuntimeException failure) {
            span.error(failure).stop();
            end(started, 0, failure);
            throw failure;
        }
    }

    private void cancel(long start) {
        cancelled.record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
    }

    ExchangeFilterFunction filter() {
        return (request, next) -> attempt(status -> next.exchange(request)
                .doOnNext(response -> status.accept(response.statusCode().value())));
    }

    /** Wrap the transport timeout inside this operator so it is distinct from a caller cancelling. */
    public <T> Mono<T> attempt(Function<IntConsumer, Mono<T>> exchange) {
        if (!enabled) return exchange.apply(ignored -> {});
        return Mono.defer(() -> {
            long started = start();
            var status = new AtomicInteger();
            // A downstream cancellation can race the provider response.
            return Mono.defer(() -> exchange.apply(code -> status.updateAndGet(old -> old < 0 ? old : code)))
                    .doOnSuccess(value -> end(started, status.getAndSet(-1), null))
                    .doOnError(error -> end(started, status.getAndSet(-1), error))
                    .doOnCancel(() -> {
                        if (status.getAndSet(-1) >= 0) cancel(started);
                    });
        });
    }

    public <T> Flux<T> pagination(Flux<T> source) {
        if (!enabled) return source;
        return Flux.defer(() -> {
            long started = System.nanoTime();
            return source.doFinally(signal -> pages.record(System.nanoTime() - started, TimeUnit.NANOSECONDS));
        });
    }
}
