package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.LongTaskTimer;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationHandler;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.scheduling.support.ScheduledTaskObservationContext;

final class ScheduledJobMetrics implements ObservationHandler<ScheduledTaskObservationContext> {
    private final MeterRegistry registry;
    private final ConcurrentHashMap<String, Job> jobs = new ConcurrentHashMap<>();

    ScheduledJobMetrics(MeterRegistry registry) { this.registry = registry; }

    private static final class Job {
        final AtomicLong last = new AtomicLong();
        final Counter executions, failures;
        final Timer elapsed;
        final LongTaskTimer active;

        Job(MeterRegistry registry, String name) {
            String[] tags = {"job_name", name};
            executions = registry.counter("market.job.executions", tags);
            failures = registry.counter("market.job.failures", tags);
            elapsed = registry.timer("market.job.execution", tags);
            active = registry.more().longTaskTimer("market.job.active", tags);
            Gauge.builder("market.job.running", active, LongTaskTimer::activeTasks).tags(tags).register(registry);
            Gauge.builder("market.job.last.success.timestamp.seconds", last, t -> t.get() / 1000d).tags(tags).register(registry);
        }
    }

    private record Run(Job job, LongTaskTimer.Sample sample, long start) {}

    @Override
    public boolean supportsContext(Observation.Context context) {
        return context instanceof ScheduledTaskObservationContext;
    }

    @Override
    public void onStart(ScheduledTaskObservationContext context) {
        var method = context.getMethod();
        var name = method.getDeclaringClass().getSimpleName() + "." + method.getName();
        var job = jobs.computeIfAbsent(name, key -> new Job(registry, key));
        context.put(Run.class, new Run(job, job.active.start(), System.nanoTime()));
    }

    @Override
    public void onStop(ScheduledTaskObservationContext context) {
        Run run = context.get(Run.class);
        if (run == null) return;
        run.sample.stop();
        var job = run.job;
        job.executions.increment();
        job.elapsed.record(System.nanoTime() - run.start, TimeUnit.NANOSECONDS);
        if (context.getError() != null) job.failures.increment();
        else if (context.isComplete()) job.last.set(System.currentTimeMillis());
    }
}
