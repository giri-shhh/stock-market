package com.markews.data_ingestion.observability;

import io.micrometer.context.ContextSnapshotFactory;
import io.opentelemetry.api.trace.Span;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;

/** Capture at submission, never at worker creation. No snapshot allocation on the untraced tick path. */
public final class TraceTasks {
    private static final ContextSnapshotFactory SNAPSHOTS = ContextSnapshotFactory.builder().build();

    private TraceTasks() {}

    public static Runnable capture(Runnable task) {
        return Span.current().getSpanContext().isValid() ? SNAPSHOTS.captureAll().wrap(task) : task;
    }

    public static Executor propagating(Executor executor) {
        return command -> executor.execute(capture(command));
    }

    public static void execute(Executor executor, Runnable task) {
        executor.execute(capture(task));
    }

    public static void submit(ExecutorService executor, Runnable task) {
        executor.submit(capture(task));
    }

    public static Thread startVirtual(Runnable task) {
        return Thread.startVirtualThread(capture(task));
    }
}
