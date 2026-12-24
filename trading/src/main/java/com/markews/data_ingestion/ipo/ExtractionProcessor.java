package com.markews.data_ingestion.ipo;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.ExtractionData.Stage.*;
import static com.markews.data_ingestion.ipo.ExtractionStore.scope;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.io.IOException;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.io.IOUtils;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.slf4j.*;
import org.springframework.dao.DataAccessException;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class ExtractionProcessor {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(ExtractionProcessor.class);
    private final ExtractionStore store;
    private final ExtractionProperties config;
    private final ExtractionQueue queue;
    private final IpoDocumentStorage storage;
    private final ProspectusOcr ocr;
    private final MeterRegistry metrics;
    private final Semaphore slots;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
    private final ScheduledExecutorService timers = Executors.newScheduledThreadPool(2, Thread.ofVirtual().factory());
    private final AtomicBoolean polling = new AtomicBoolean();
    private final AtomicLong pending = new AtomicLong(), running = new AtomicLong();
    private final long heartbeat;
    private Instant nextScan = Instant.EPOCH;
    private volatile Instant retryAfter = Instant.EPOCH;
    private int consecutiveFailures;

    ExtractionProcessor(ExtractionStore store, ExtractionProperties config, IpoDocumentProperties documents,
                        ExtractionQueue queue, IpoDocumentStorage storage, ProspectusOcr ocr, MeterRegistry metrics) {
        this.store = store;
        this.config = config;
        this.queue = queue;
        this.storage = storage;
        this.ocr = ocr;
        this.metrics = metrics;
        slots = new Semaphore(config.processing().maxConcurrentDocuments());
        heartbeat = documents.processing().lockDuration().toMillis() / 3;
        metrics.gauge("ipo.extraction.jobs.pending", pending);
        metrics.gauge("ipo.extraction.jobs.running", running);
    }

    @Scheduled(initialDelayString = "5s", fixedDelayString = "5s")
    void poll() {
        if (!config.enabled() || Instant.now().isBefore(retryAfter) || !polling.compareAndSet(false, true)) return;
        TraceTasks.submit(workers, () -> {
            try {
                boolean scan = Instant.now().isAfter(nextScan);
                queue.reconcile(scan);
                if (scan) nextScan = Instant.now().plus(config.processing().reconciliationInterval());
                while (slots.tryAcquire()) {
                    Run job;
                    try { job = queue.claim(); }
                    catch (RuntimeException e) { slots.release(); throw e; }
                    if (job == null) { slots.release(); break; }
                    TraceTasks.submit(workers, () -> {
                        try { process(job); }
                        finally { slots.release(); }
                    });
                }
                pending.set(store.db.count(query(where("status").is("QUEUED")), Run.class));
                running.set(store.db.count(query(where("status").is("PROCESSING")), Run.class));
                consecutiveFailures = 0;
            } catch (RuntimeException e) {
                long delay = Math.min(300, 5L << Math.min(6, ++consecutiveFailures));
                retryAfter = Instant.now().plusSeconds(delay);
                Throwable cause = e;
                while (cause.getCause() != null && !(cause instanceof com.mongodb.MongoException)) cause = cause.getCause();
                log.warn("IPO extraction poll failed cause={} mongoCode={} retrySeconds={}",
                        cause.getClass().getSimpleName(), cause instanceof com.mongodb.MongoException m ? m.getCode() : null, delay);
            } finally { polling.set(false); }
        });
    }

    @PreDestroy
    void stop() {
        workers.shutdownNow();
        timers.shutdownNow();
    }

    private void stage(Run r, Stage stage) throws InterruptedException {
        if (Thread.interrupted()) throw new InterruptedException();
        r.currentStage = stage;
        queue.checkpoint(r);
    }

    void process(Run r) {
        long started = System.nanoTime();
        Thread worker = Thread.currentThread();
        var timedOut = new AtomicBoolean();
        var deadline = timers.schedule(() -> { timedOut.set(true); worker.interrupt(); },
                config.processing().jobTimeout().toMillis(), TimeUnit.MILLISECONDS);
        var lease = timers.scheduleAtFixedRate(() -> {
            try { queue.renew(r); }
            catch (RuntimeException lost) { worker.interrupt(); }
        }, heartbeat, heartbeat, TimeUnit.MILLISECONDS);
        var span = telemetry.flow("market.ipo.extract").start();
        try (var scope = span.openScope()) {
            execute(r);
            if (timedOut.get() || Thread.interrupted()) throw new InterruptedException();
            r.published = true;
            r.currentStage = COMPLETED;
            r.progress = 100;
        } catch (Exception e) {
            span.error(e);
            Thread.interrupted();
            if (workers.isShutdown()) return;
            r.status = IpoDocument.Extraction.FAILED;
            r.failureReason = timedOut.get() ? "EXTRACTION_TIMEOUT" : e instanceof DataAccessException ? "DATABASE_WRITE_FAILED"
                    : switch (r.currentStage) {
                        case LOADING_DOCUMENT -> "STORAGE_FILE_MISSING";
                        case READING_METADATA -> "INVALID_PDF";
                        case CLASSIFYING_SECTIONS, DETECTING_TABLE_OF_CONTENTS -> "SECTION_DETECTION_FAILED";
                        case DETECTING_TABLES -> "TABLE_DETECTION_FAILED";
                        case VALIDATING_RESULTS -> "LOW_EXTRACTION_QUALITY";
                        default -> "PDF_READ_ERROR";
                    };
        } finally {
            span.stop();
            if (r.documentType == IpoDocument.Type.RHP) {
                telemetry.rhpProcessing.record(System.nanoTime() - started, TimeUnit.NANOSECONDS);
                if (r.status == IpoDocument.Extraction.FAILED) telemetry.processingErrors.increment();
            }
            deadline.cancel(false);
            lease.cancel(false);
        }
        r.outstanding = false;
        r.completedAt = Instant.now();
        r.durationMs = Duration.between(r.startedAt, r.completedAt).toMillis();
        try {
            queue.checkpoint(r);
            queue.project(r.documentId);
            metrics.timer("ipo.extraction.duration").record(r.durationMs, TimeUnit.MILLISECONDS);
            metrics.counter("ipo.extraction.documents." + (r.status == IpoDocument.Extraction.COMPLETED
                    ? "completed" : r.published ? "partial" : "failed")).increment();
            metrics.summary("ipo.extraction.quality").record(r.qualityScore);
            metrics.counter("ipo.extraction.pages.processed").increment(r.processedPages);
            metrics.counter("ipo.extraction.pages.failed").increment(r.failedPages);
            metrics.counter("ipo.extraction.pages.ocr").increment(r.ocrPages);
            metrics.counter("ipo.extraction.sections.detected").increment(r.detectedSections);
            metrics.counter("ipo.extraction.tables.detected").increment(r.detectedTables);
            log.info("ipoId={} documentId={} runId={} stage={} page={} durationMs={} status={} errorCode={}",
                    r.ipoId, r.documentId, r.id, r.currentStage, r.processedPages, r.durationMs, r.status, r.failureReason);
        } catch (RuntimeException lost) { log.warn("IPO extraction awaiting recovery runId={}", r.id); }
    }

    private void execute(Run r) throws IOException, InterruptedException {
        stage(r, LOADING_DOCUMENT);
        var doc = store.db.findById(r.documentId, IpoDocument.class);
        if (doc == null || !storage.exists(doc.storageKey()) ||
                !storage.key(r.ipoId, r.documentType, r.documentVersion).equals(doc.storageKey())) throw new IOException();
        var file = storage.retrieve(doc.storageKey());
        stage(r, READING_METADATA);
        if (file.contentLength() != doc.fileSizeBytes() || !PdfValidation.checksum(file.getInputStream()).equals(r.documentChecksum)
                || r.totalPages > config.processing().maxPages() || !queue.hash.equals(r.configurationHash)
                || !config.extractorVersion().equals(r.extractorVersion)) throw new IOException();
        var detector = new SectionDetector(r, config.sections());
        try (var pdf = Loader.loadPDF(file.getFile(), IOUtils.createTempFileOnlyStreamCache())) {
            if (pdf.isEncrypted() || pdf.getNumberOfPages() != r.totalPages) throw new IOException();
            if (config.sections().enabled()) detector.outline(pdf);
            extract(pdf, r);
        }
        int batch = config.processing().pageBatchSize();
        boolean normalized = "NORMALIZED".equals(r.lastCheckpoint);
        var text = new FinancialText(config.text());
        if (!normalized) {
            stage(r, DETECTING_HEADERS);
            try (var pages = store.pages(r, batch)) { pages.forEach(text::observe); }
            stage(r, NORMALIZING_TEXT);
        } else stage(r, DETECTING_TABLE_OF_CONTENTS);
        try (var pages = store.pages(r, batch)) {
            for (var it = pages.iterator(); it.hasNext();) {
                var p = it.next();
                if (!normalized) text.normalize(p, r.totalPages);
                if (config.sections().enabled()) detector.contents(p);
                if (Thread.interrupted()) throw new InterruptedException();
                if (!normalized) store.saveDerived(p, r);
            }
        }
        r.lastCheckpoint = "NORMALIZED";
        r.progress = 78;
        if (config.sections().enabled()) {
            stage(r, DETECTING_TABLE_OF_CONTENTS);
            stage(r, CLASSIFYING_SECTIONS);
            try (var pages = store.pages(r, batch)) { pages.forEach(detector::detect); }
            detector.finish();
        }
        r.detectedSections = detector.sections.size();
        r.progress = 85;
        stage(r, DETECTING_TABLES);
        var tables = new FinancialTableDetector(config.tables());
        long scores = 0;
        int uncertain = 0, critical = 0;
        r.detectedTables = r.financialTables = 0;
        try (var pages = store.pages(r, batch)) {
            for (var it = pages.iterator(); it.hasNext();) {
                if (Thread.interrupted()) throw new InterruptedException();
                var p = it.next();
                p.sectionIds.clear();
                if (detector.printed(p.pageNumber) != null) p.printedPageNumber = detector.printed(p.pageNumber);
                var sections = detector.sections.stream().filter(s -> s.startPage <= p.pageNumber && s.endPage >= p.pageNumber).toList();
                for (var s : sections) {
                    p.sectionIds.add(s.id);
                    if (!p.status.equals("EXTRACTED") && s.sectionType.name().matches(".*(FINANCIAL|BALANCE_SHEET|INCOME_STATEMENT|CASH_FLOW).*")
                            && !p.status.equals("BLANK")) critical++;
                    for (Block b : p.layout()) if (!p.excluded.contains(b.order()) && s.contains(p.pageNumber, b.order()))
                        s.wordCount += b.text().split("\\s+").length;
                }
                scores += p.qualityScore;
                List<Table> detected = List.of();
                if (config.tables().enabled()) {
                    try { detected = tables.detect(p, sections); }
                    catch (RuntimeException badTable) { p.warnings.add("TABLE_DETECTION_FAILED"); }
                }
                p.tableCount = detected.size();
                r.detectedTables += p.tableCount;
                for (var t : detected) {
                    r.tableCategories.add(t.tableType);
                    if (t.tableType != TableType.OTHER) r.financialTables++;
                    r.warnings.addAll(t.warnings);
                    if (t.reviewRequired) uncertain++;
                    store.saveDerived(t, r);
                }
                r.warnings.addAll(p.warnings);
                store.saveDerived(p, r);
                if (p.pageNumber % config.processing().progressUpdatePages() == 0) {
                    r.progress = 85 + p.pageNumber * 12 / r.totalPages;
                    queue.checkpoint(r);
                }
            }
        }
        stage(r, PERSISTING_RESULTS);
        for (var s : detector.sections) store.saveDerived(s, r);
        stage(r, VALIDATING_RESULTS);
        if (store.db.count(query(scope(r)), Page.class) != r.totalPages ||
                store.db.count(query(scope(r)), Section.class) != r.detectedSections ||
                store.db.count(query(scope(r)), Table.class) != r.detectedTables) throw new IOException();
        ExtractionQuality.validate(r, detector.sections, config, scores, uncertain, critical);
        r.lastCheckpoint = "VALIDATED";
    }

    private void extract(PDDocument pdf, Run r) throws InterruptedException {
        Run prior = r.sourceRun == null ? null : store.resolve(r.ipoId, r.documentId, r.sourceRun);
        stage(r, EXTRACTING_TEXT);
        var settings = config.processing();
        int batch = Math.min(settings.pageBatchSize(), settings.progressUpdatePages());
        // Raw pages are insert-only checkpoints. Resume after a partial batch by reading already inserted IDs.
        while (r.processedPages < r.totalPages) {
            var writes = store.db.bulkOps(BulkOperations.BulkMode.ORDERED, Page.class);
            int count = 0;
            for (int i = 0; i < batch && r.processedPages < r.totalPages; i++) {
                if (Thread.interrupted()) throw new InterruptedException();
                int number = r.processedPages + 1;
                Page p = r.attempts > 1 ? store.page(r, number) : null;
                if (p == null) {
                    p = prior == null ? null : store.page(prior, number);
                    if (p == null || r.action.equals("retry-failed-pages") && p.status.equals("FAILED")
                            || r.action.equals("retry-ocr") && p.status.equals("OCR_REQUIRED")) {
                        p = new Page();
                        p.pageNumber = number;
                        try {
                            new PdfPageReader(p).read(pdf);
                            if (ocr.classify(p)) {
                                queue.stageOnly(r, RUNNING_OCR);
                                ocr.recognize(pdf, p);
                                queue.stageOnly(r, EXTRACTING_TEXT);
                            }
                        } catch (DataAccessException database) {
                            throw database;
                        } catch (IOException | RuntimeException badPage) {
                            p.status = "FAILED";
                            p.extractionMethod = "NONE";
                            p.warnings.add("PAGE_EXTRACTION_FAILED");
                            log.warn("ipoId={} documentId={} runId={} stage={} page={} errorCode=PAGE_EXTRACTION_FAILED",
                                    r.ipoId, r.documentId, r.id, r.currentStage, number);
                        }
                    }
                    p.id = r.id + "-p" + number;
                    p.ipoId = r.ipoId;
                    p.documentId = r.documentId;
                    p.extractionRunId = r.id;
                    p.createdAt = Instant.now();
                    p.sectionIds.clear();
                    p.warnings.remove("TABLE_DETECTION_FAILED");
                    writes.insert(p);
                    count++;
                }
                r.processedPages++;
                switch (p.status) {
                    case "FAILED" -> r.failedPages++;
                    case "BLANK", "GRAPHICS" -> r.blankPages++;
                    case "OCR_REQUIRED" -> r.ocrRequired++;
                    default -> { if (!p.recognizedLayout.isEmpty()) r.ocrPages++; else r.nativeTextPages++; }
                }
            }
            queue.renew(r);
            if (count > 0) writes.execute();
            r.progress = 65 * r.processedPages / r.totalPages;
            r.lastCheckpoint = "PAGE_" + r.processedPages;
            queue.checkpoint(r);
        }
    }
}
