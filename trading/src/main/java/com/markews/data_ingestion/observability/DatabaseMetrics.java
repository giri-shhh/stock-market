package com.markews.data_ingestion.observability;

import com.mongodb.event.CommandEvent;
import com.mongodb.event.CommandStartedEvent;
import com.mongodb.event.CommandListener;
import com.mongodb.event.CommandSucceededEvent;
import com.mongodb.event.CommandFailedEvent;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import io.micrometer.observation.contextpropagation.ObservationThreadLocalAccessor;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/** The driver supplies monotonic elapsed times for both synchronous and reactive clients. */
final class DatabaseMetrics implements CommandListener {
    private record Operation(Timer duration, Counter errors) {}
    private record CommandKey(int request) {}
    private final Map<String, Operation> operations;

    private final ObservationRegistry observations;

    DatabaseMetrics(MeterRegistry registry, ObservationRegistry observations) {
        this.observations = observations;
        operations = Stream.of("find", "aggregate", "getMore", "insert", "update", "delete", "bulkWrite",
                "findAndModify", "count", "distinct", "other").collect(Collectors.toUnmodifiableMap(name -> name,
                name -> new Operation(registry.timer("market.database.operation", "operation", name),
                        registry.counter("market.database.errors", "operation", name))));
    }

    // The driver carries this context across asynchronous callbacks. Never trace a standalone tick write.
    @Override
    public void commandStarted(CommandStartedEvent event) {
        var context = event.getRequestContext();
        if (context == null || !context.hasKey(ObservationThreadLocalAccessor.KEY)) return;
        Observation parent = context.get(ObservationThreadLocalAccessor.KEY);
        String name = operations.containsKey(event.getCommandName()) ? event.getCommandName() : "other";
        context.put(new CommandKey(event.getRequestId()), Observation.createNotStarted("market.flow", observations)
                .parentObservation(parent).contextualName("mongodb." + name).lowCardinalityKeyValue("operation", name).start());
    }

    private static void finish(CommandEvent event, Throwable failure) {
        var context = event.getRequestContext();
        if (context == null || !context.hasKey(ObservationThreadLocalAccessor.KEY)) return;
        var key = new CommandKey(event.getRequestId());
        if (!context.hasKey(key)) return;
        Observation span = context.get(key);
        context.delete(key);
        if (failure != null) span.error(failure);
        span.stop();
    }

    @Override
    public void commandSucceeded(CommandSucceededEvent event) {
        finish(event, null);
        record(event.getCommandName(), event.getElapsedTime(TimeUnit.NANOSECONDS), false);
    }

    @Override
    public void commandFailed(CommandFailedEvent event) {
        finish(event, event.getThrowable());
        record(event.getCommandName(), event.getElapsedTime(TimeUnit.NANOSECONDS), true);
    }

    private void record(String name, long duration, boolean failed) {
        var operation = operations.getOrDefault(name, operations.get("other"));
        operation.duration.record(duration, TimeUnit.NANOSECONDS);
        if (failed) operation.errors.increment();
    }
}
