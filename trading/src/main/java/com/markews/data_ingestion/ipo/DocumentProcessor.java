package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.io.IOException;
import java.time.Duration;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class DocumentProcessor {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(DocumentProcessor.class);
    private final IpoDocumentProperties config;
    private final DocumentStore store;
    private final DocumentQueue queue;
    private final DocumentVersions versions;
    private final IpoDocumentStorage storage;
    private final MeterRegistry metrics;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
    private final ScheduledExecutorService leases;
    private final Semaphore permits;
    private final AtomicBoolean polling = new AtomicBoolean();
    private final AtomicLong pending = new AtomicLong(), running = new AtomicLong(), failed = new AtomicLong();

    DocumentProcessor(IpoDocumentProperties config, DocumentStore store, DocumentQueue queue, DocumentVersions versions,
                      IpoDocumentStorage storage, MeterRegistry metrics) {
        this.config = config;
        this.store = store;
        this.queue = queue;
        this.versions = versions;
        this.storage = storage;
        this.metrics = metrics;
        permits = new Semaphore(config.download().maxConcurrent());
        leases = Executors.newScheduledThreadPool(config.download().maxConcurrent(), Thread.ofVirtual().factory());
        metrics.gauge("ipo.document.jobs.pending", pending);
        metrics.gauge("ipo.document.jobs.running", running);
        metrics.gauge("ipo.document.jobs.failed", failed);
    }

    @Scheduled(initialDelayString = "${market-pulse.ipo.documents.processing.polling-interval}",
               fixedDelayString = "${market-pulse.ipo.documents.processing.polling-interval}")
    void poll() {
        if (!config.processing().enabled() || !polling.compareAndSet(false, true)) return;
        TraceTasks.submit(workers, () -> {
            try {
                store.ensureIndexes();
                queue.resumeChanges();
                versions.reconcile();
                for (int i = 0; i < config.processing().batchSize() && permits.tryAcquire(); i++) {
                    try {
                        var job = queue.claim();
                        if (job == null) {
                            permits.release();
                            break;
                        }
                        TraceTasks.submit(workers, () -> {
                            try { run(job); }
                            finally { permits.release(); }
                        });
                    } catch (RuntimeException error) {
                        permits.release();
                        throw error;
                    }
                }
                pending.set(count("QUEUED", "RETRY_PENDING"));
                running.set(count("RUNNING"));
                failed.set(count("FAILED"));
            } catch (RuntimeException unavailable) {
                log.warn("IPO document queue unavailable errorCode=DATABASE_ERROR");
            } finally {
                polling.set(false);
            }
        });
    }

    private long count(String... states) {
        return store.db.count(query(where("status").in((Object[]) states)), IpoDocumentJob.class);
    }

    void run(IpoDocumentJob job) {
        long start = System.nanoTime();
        long period = config.processing().lockDuration().toMillis() / 3;
        var lease = leases.scheduleAtFixedRate(() -> {
            try { queue.heartbeat(job); }
            catch (RuntimeException lost) { log.warn("IPO heartbeat failed jobId={}", job.id); }
        }, period, period, TimeUnit.MILLISECONDS);
        IpoDocument document = null;
        DocumentFailure failure = null;
        var span = telemetry.flow("market.ipo.download").start();
        try (var scope = span.openScope()) {
            if (job.attemptCount > 1) telemetry.prospectus.retry();
            document = versions.process(job);
            metrics.counter("ipo.document.download.success").increment();
            try { versions.reconcile(); }
            catch (RuntimeException deferred) { log.warn("IPO active flag repair deferred jobId={}", job.id); }
        } catch (Exception error) {
            span.error(error);
            failure = DocumentFailure.classify(error, error instanceof IOException
                    ? DocumentFailure.Code.STORAGE_ERROR : DocumentFailure.Code.UNKNOWN_ERROR);
            metrics.counter("ipo.document.download.failure", "code", failure.code.name()).increment();
            if (failure.invalid()) metrics.counter("ipo.document.validation.failure").increment();
            try { queue.fail(job, failure); }
            catch (RuntimeException lost) { log.warn("IPO job awaiting lease recovery jobId={}", job.id); }
        } finally {
            span.stop();

            if (job.documentType == IpoDocument.Type.RHP) {
                (failure == null ? telemetry.downloads : telemetry.downloadFailures).increment();
            }
            lease.cancel(false);
            var elapsed = Duration.ofNanos(System.nanoTime() - start);
            metrics.timer("ipo.document.download.duration").record(elapsed);
            log.info("ipoId={} documentId={} documentType={} jobId={} version={} attemptCount={} fileSize={} processingDuration={} downloadStatus={} errorCode={}",
                    job.ipoId, document == null ? job.documentId : document.id(), job.documentType, job.id,
                    document == null ? null : document.version(), job.attemptCount, document == null ? null : document.fileSizeBytes(),
                    elapsed, failure == null ? "AVAILABLE" : "FAILED", failure == null ? null : failure.code);
        }
    }

    @Scheduled(initialDelayString = "1m", fixedDelayString = "1h")
    void cleanup() {
        try { storage.cleanup(); }
        catch (IOException error) { log.warn("IPO temporary file cleanup failed errorCode=STORAGE_ERROR"); }
    }

    @PreDestroy
    void shutdown() {
        workers.shutdownNow();
        leases.shutdownNow();
    }
}
