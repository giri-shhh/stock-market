package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ProspectusTest.*;
import static com.markews.data_ingestion.ipo.IpoDocument.Type.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.nio.file.*;
import java.time.*;
import java.util.*;
import java.util.stream.IntStream;

import com.markews.data_ingestion.upstox.UpstoxIpos;
import com.mongodb.client.*;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import okhttp3.mockwebserver.MockResponse;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

@EnabledIfEnvironmentVariable(named = "IPO_TEST_MONGODB_URI", matches = ".+")
class DocumentIntegrationTest {
    @TempDir Path dir;
    final ProspectusTest fixture = new ProspectusTest();
    final UpstoxIpos ipos = mock(UpstoxIpos.class);
    MongoClient client;
    DocumentStore store;
    DocumentQueue queue;
    DocumentDiscovery discovery;
    DocumentVersions versions;
    IpoDocumentController controller;

    @BeforeEach
    void setup() throws Exception {
        fixture.dir = dir;
        fixture.setup();
        client = MongoClients.create(System.getenv("IPO_TEST_MONGODB_URI"));
        store = new DocumentStore(new MongoTemplate(client, "ipo_test_" + UUID.randomUUID().toString().replace("-", "")));
        store.ensureIndexes();
        queue = new DocumentQueue(store, fixture.config);
        versions = versions(fixture.storage);
        discovery = new DocumentDiscovery(store, queue, ipos, fixture.config);
        controller = new IpoDocumentController(store, fixture.storage);
    }

    DocumentVersions versions(IpoDocumentStorage storage) {
        return new DocumentVersions(store, queue, fixture.client, fixture.validation, storage, new SimpleMeterRegistry());
    }

    @AfterEach
    void close() throws Exception {
        discovery.shutdown();
        store.db.getDb().drop();
        client.close();
        fixture.close();
    }

    UpstoxIpos.Detail detail(String rhp, String drhp) {
        var ipo = new UpstoxIpos.Ipo("acme", "Acme", null, null, "open", null, null, null, null, null, null);
        return new UpstoxIpos.Detail(ipo, null, null, null, null, List.of(), null, null, null, null, null, null, rhp, drhp);
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "IPO_TEST_LOCAL_DRHP", matches = ".+")
    void localProspectus() throws Exception {
        var path = fixture.storage.temporaryFile();
        Files.copy(Path.of(System.getenv("IPO_TEST_LOCAL_DRHP")), path, StandardCopyOption.REPLACE_EXISTING);
        int pages;
        try (var pdf = org.apache.pdfbox.Loader.loadPDF(path.toFile())) { pages = pdf.getNumberOfPages(); }
        var key = fixture.storage.key("sample", DRHP, 1);
        fixture.storage.store(key, path);
        var file = fixture.storage.retrieve(key);
        var now = Instant.now();
        store.db.insert(new IpoDocument("doc", "sample", "Local sample", DRHP, 1, "TEST", URL, List.of(URL),
                "LOCAL", key, "sample.pdf", "application/pdf", file.contentLength(), PdfValidation.checksum(file.getInputStream()),
                "SHA-256", null, null, pages, IpoDocument.Status.AVAILABLE, IpoDocument.Extraction.NOT_STARTED,
                true, true, now, now, now, now, now));
        var data = new ExtractionStore(store);
        var settings = ExtractionTest.config("1", null);
        var metrics = new SimpleMeterRegistry();
        var jobs = new ExtractionQueue(data, settings, metrics, fixture.config);
        var processor = new ExtractionProcessor(data, settings, fixture.config, jobs, fixture.storage, new ProspectusOcr(settings), metrics);
        try {
            assertThat(jobs.enqueue("doc", "extract")).isTrue();
            processor.process(jobs.claim());
            var r = data.latest("doc");
            assertThat(r.published).as("Failure %s", r.failureReason).isTrue();
            assertThat(r.processedPages).isEqualTo(pages);
            System.out.printf("Sample pages=%d native=%d blank=%d ocrRequired=%d failed=%d sections=%d tables=%d durationMs=%d status=%s warnings=%s%n",
                    pages, r.nativeTextPages, r.blankPages, r.ocrRequired, r.failedPages, r.detectedSections,
                    r.detectedTables, r.durationMs, r.status, r.warnings);
            for (var s : store.db.find(query(ExtractionStore.scope(r)).with(org.springframework.data.domain.Sort.by("sequence")),
                    ExtractionData.Section.class))
                System.out.printf("Heading %s %d-%d printed=%s %s%n", s.sectionType, s.startPage, s.endPage,
                        s.printedStartPage, s.detectionMethod);
            try (var results = store.db.stream(query(ExtractionStore.scope(r)), ExtractionData.Table.class)) {
                results.forEach(t -> System.out.printf("Region %d %s %dx%d at %.0f %.0f %.0f %.0f%n", t.startPage,
                        t.tableType, t.rowCount, t.columnCount, t.box.x(), t.box.y(), t.box.width(), t.box.height()));
            }
        } finally { processor.stop(); }
    }

    @Test
    void rediscoveryRetriesLegacySourceFailureOnlyOnce() {
        String url = "https://assets.upstox.com/ipo/documents/rhp/issuer.pdf";
        var interval = Duration.ofHours(2);
        assertThat(queue.enqueue("acme", "Acme", RHP, url, 100, interval, false, false)).isTrue();
        var job = queue.claim();
        queue.fail(job, new DocumentFailure(DocumentFailure.Code.UNTRUSTED_HOST));
        store.db.updateFirst(query(where("_id").is(job.id)), new Update().unset("sourceRevision"), IpoDocumentJob.class);
        assertThat(queue.enqueue("acme", "Acme", RHP, url, 100, interval, false, false)).isTrue();
        queue.fail(queue.claim(), new DocumentFailure(DocumentFailure.Code.UNTRUSTED_HOST));
        assertThat(queue.enqueue("acme", "Acme", RHP, url, 100, interval, false, false)).isFalse();
        assertThat(queue.claim()).isNull();
    }

    @Test
    void automaticHandoffAndPageSizeBounds() throws Exception {
        discovery.discover(detail(URL, null), false, false);
        fixture.respond(pdf(2, false));
        var doc = versions.process(queue.claim());
        var data = new ExtractionStore(store);
        var config = ExtractionTest.config("1", null);
        var jobs = new ExtractionQueue(data, config, new SimpleMeterRegistry(), fixture.config);
        jobs.reconcile(false);
        assertThat(store.db.getCollection("ipo_document_pages").listIndexes().into(new ArrayList<>()))
                .anyMatch(index -> "run_search".equals(index.getString("name")));
        assertThat(data.latest(doc.id()).status).isEqualTo(IpoDocument.Extraction.QUEUED);
        jobs.reconcile(false);
        assertThat(store.db.count(new org.springframework.data.mongodb.core.query.Query(), ExtractionData.Run.class)).isOne();
        var dense = new ExtractionData.Page();
        dense.id = "dense";
        dense.rawText = dense.ocrText = dense.normalizedText = "₹".repeat(PdfPageReader.MAX_TEXT);
        for (int i = 0; i < PdfPageReader.MAX_BLOCKS; i++) {
            var block = new ExtractionData.Block(i, "₹".repeat(20), new ExtractionData.Box(1, 2, 3, 4),
                    "F".repeat(120), 14, false, 95f);
            dense.blocks.add(block);
            dense.ocrBlocks.add(block);
        }
        store.db.insert(dense);
        var size = store.db.getCollection("ipo_document_pages").aggregate(List.of(
                org.bson.Document.parse("{ $project: { bytes: { $bsonSize: '$$ROOT' } } }"))).first();
        assertThat(size.getInteger("bytes")).isLessThan(8 * 1024 * 1024);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"", "normalizedText", "unrelated"})
    void extractionLeaseCheckpointsSearchAndPublication(String legacyField) throws Exception {
        var pages = store.db.getCollection("ipo_document_pages");
        if (!legacyField.isEmpty()) pages.createIndex(new org.bson.Document(legacyField, "text"),
                new com.mongodb.client.model.IndexOptions().defaultLanguage("none").name(legacyField + "_text"));
        var path = fixture.storage.temporaryFile();
        try (var sample = ExtractionTest.sample()) { sample.save(path.toFile()); }
        var key = fixture.storage.key("acme", RHP, 1);
        fixture.storage.store(key, path);
        var file = fixture.storage.retrieve(key);
        var now = Instant.now();
        var document = new IpoDocument("doc", "acme", "Example", RHP, 1, "TEST", URL, List.of(URL),
                "LOCAL", key, "sample.pdf", "application/pdf", file.contentLength(), PdfValidation.checksum(file.getInputStream()),
                "SHA-256", null, null, 5, IpoDocument.Status.AVAILABLE, IpoDocument.Extraction.NOT_STARTED,
                true, false, now, now, now, now, now);
        store.db.insert(document);
        var data = new ExtractionStore(store);
        var settings = ExtractionTest.config("1", null);
        var metrics = new SimpleMeterRegistry();
        var jobs = new ExtractionQueue(data, settings, metrics, fixture.config);
        var processor = new ExtractionProcessor(data, settings, fixture.config, jobs, fixture.storage, new ProspectusOcr(settings), metrics);
        var reader = new ExtractionReader(data, settings);
        var api = new ExtractionController(reader, settings);
        try {
            jobs.reconcile(true);
            assertThat(pages.listIndexes().into(new ArrayList<>())).filteredOn(i -> i.containsKey("textIndexVersion"))
                    .extracting(i -> i.getString("name")).containsExactly(legacyField.isEmpty() ? "run_search" : legacyField + "_text");
            assertThat(data.textSearchReady()).isEqualTo(!legacyField.equals("unrelated"));
            assertThat(jobs.enqueue("doc", "extract")).isFalse();
            var claims = IntStream.range(0, 6).parallel().mapToObj(i -> jobs.claim()).filter(Objects::nonNull).toList();
            assertThat(claims).hasSize(1);
            var lost = claims.getFirst();
            store.db.updateFirst(query(where("_id").is(lost.id)), new Update().set("lockedUntil", Instant.EPOCH), ExtractionData.Run.class);
            var resumed = jobs.claim();
            assertThat(resumed.attempts).isEqualTo(2);
            assertThatThrownBy(() -> jobs.checkpoint(lost)).isInstanceOf(IllegalStateException.class);
            processor.process(resumed);
            var active = data.active("doc");
            assertThat(active).as("failure %s", data.latest("doc").failureReason).isNotNull();
            assertThat(active.status).isEqualTo(IpoDocument.Extraction.COMPLETED);
            assertThat(active.detectedTables).isEqualTo(2);
            var stale = data.page(active, 1);
            assertThatThrownBy(() -> data.saveDerived(stale, lost)).isInstanceOf(com.mongodb.MongoWriteException.class);
            assertThat(api.summary("acme", "doc").active().id).isEqualTo(resumed.id);
            var results = api.search("acme", "doc", active.id, 2, "customer concentration", null, 1);
            assertThat(results.total()).isEqualTo(2);
            assertThat(results.items().getFirst().pageNumber()).isEqualTo(3);
            assertThat(api.search("acme", "doc", active.id, 1, "expenses", active.id + "-s2", 1).total()).isZero();
            assertThat(api.section("acme", "doc", active.id, active.id + "-s2", 2).text()).doesNotContain("expenses");
            assertThatThrownBy(() -> api.page("other", "doc", active.id, 1)).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
            assertThatThrownBy(() -> api.table("acme", "doc", active.id, "unrelated")).isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
            var mvc = MockMvcBuilders.standaloneSetup(api).build();
            mvc.perform(get("/api/v1/market/ipos/acme/documents/doc/extraction"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.active.lease").doesNotExist())
                    .andExpect(jsonPath("$.latest.detectedSections").value(7));
            assertThat(jobs.enqueue("doc", "extract")).isFalse();
            assertThat(jobs.enqueue("doc", "detect-tables")).isTrue();
            processor.process(jobs.claim());
            assertThat(data.active("doc").id).isNotEqualTo(active.id);
            assertThat(data.resolve("acme", "doc", active.id).id).isEqualTo(active.id);
            var admin = new ExtractionAdminController(null, fixture.config, data, jobs, null);
            assertThat(admin.statistics()).containsEntry("extracted", 1).containsEntry("processedPages", 5);
            var backfill = new ExtractionBackfill(data, settings, jobs);
            try {
                store.db.insert(new org.bson.Document("_id", ExtractionBackfill.ID).append("active", true)
                        .append("ipoId", "acme").append("due", new Date(0)).append("cursor", ""), DocumentStore.TRACKING);
                backfill.batch();
                assertThat(store.db.findById(ExtractionBackfill.ID, org.bson.Document.class, DocumentStore.TRACKING))
                        .containsEntry("visited", 1).containsEntry("queued", 0).containsEntry("active", false);
            } finally { backfill.shutdown(); }
            var next = new ExtractionQueue(data, ExtractionTest.config("2", null), metrics, fixture.config);
            assertThat(next.enqueue("doc", "extract")).isTrue();
            Files.delete(file.getFile().toPath());
            processor.process(next.claim());
            assertThat(data.latest("doc").status).isEqualTo(IpoDocument.Extraction.FAILED);
            assertThat(data.active("doc").status).isEqualTo(IpoDocument.Extraction.COMPLETED);
            assertThat(store.document("acme", "doc").downloadStatus()).isEqualTo(IpoDocument.Status.AVAILABLE);
        } finally { processor.stop(); }
    }

    @Test
    void bothAndNeitherAndBackfill() throws Exception {
        assertThat(discovery.discover(detail(null, " "), false, false)).isZero();
        assertThat(controller.status("acme").status()).isEqualTo("WAITING_FOR_DOCUMENT");
        assertThat(discovery.discover(detail(null, URL), false, false)).isOne();
        fixture.respond(pdf(1, false));
        versions.process(queue.claim());
        assertThat(controller.latest("acme", DRHP).preliminary()).isTrue();
        var both = detail(URL, URL);
        when(ipos.catalogPage("open", 1, 5)).thenReturn(new UpstoxIpos.Page<>(List.of(both.ipo()), 1, 1, 1, false));
        when(ipos.fetchDetail("acme")).thenReturn(both);
        var backfill = new DocumentBackfill(store, discovery, ipos, fixture.config);
        backfill.start();
        backfill.start();
        backfill.batch();
        assertThat(backfill.statistics()).containsEntry("queued", 1).containsEntry("visited", 1);
        backfill.shutdown();
        fixture.respond(pdf(1, false));
        versions.process(queue.claim());
        versions.reconcile();
        assertThat(controller.status("acme").primaryDocumentType()).isEqualTo(RHP);
        assertThat(controller.list("acme")).hasSize(2);
        assertThat(controller.summary(List.of("acme"))).containsEntry("acme", RHP);
        assertThat(queue.claim()).isNull();
    }

    @Test
    void versionsRevalidationAndServing() throws Exception {
        byte[] original = pdf(1, false);
        discovery.discover(detail(URL, null), false, false);
        fixture.respond(original);
        var first = versions.process(queue.claim());
        fixture.server.takeRequest();
        discovery.discover(detail(URL, null), true, false);
        fixture.server.enqueue(new MockResponse().setResponseCode(304));
        assertThat(versions.process(queue.claim()).id()).isEqualTo(first.id());
        assertThat(fixture.server.takeRequest().getHeader("If-None-Match")).isEqualTo("\"abc\"");
        var changed = detail(URL + "2", null);
        discovery.discover(changed, false, false);
        fixture.respond(original);
        versions.process(queue.claim());
        assertThat(store.document("acme", first.id()).sourceHistory()).containsExactly(URL, URL + "2");
        discovery.discover(changed, true, false);
        fixture.respond(pdf(2, false));
        var second = versions.process(queue.claim());
        versions.reconcile();
        assertThat(second.version()).isEqualTo(2);
        assertThat(controller.list("acme")).hasSize(2);
        assertThat(store.document("acme", first.id()).active()).isFalse();
        discovery.discover(changed, true, false);
        fixture.respond("HTML".getBytes());
        var refresh = queue.claim();
        assertThatThrownBy(() -> versions.process(refresh)).isInstanceOfSatisfying(DocumentFailure.class, e -> queue.fail(refresh, e));
        assertThat(controller.latest("acme", RHP).id()).isEqualTo(second.id());
        assertThat(controller.status("acme").jobs().getFirst().downloadStatus()).isEqualTo(IpoDocument.Status.INVALID_DOCUMENT);
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        String path = "/api/v1/market/ipos/acme/documents/" + first.id();
        mvc.perform(get(path + "/view").header("Range", "bytes=0-4")).andExpect(status().isPartialContent())
                .andExpect(content().bytes("%PDF-".getBytes()));
        mvc.perform(get(path + "/download")).andExpect(status().isOk()).andExpect(content().bytes(original))
                .andExpect(header().string("Content-Disposition", "attachment; filename=\"RHP-v1.pdf\""));
        mvc.perform(get(path.replace("acme", "other") + "/view")).andExpect(status().isNotFound());
        Files.delete(dir.resolve(first.storageKey()));
        mvc.perform(get(path + "/view")).andExpect(status().isNotFound());
    }

    @Test
    void concurrentClaimsRestartRetryAndLeaseFencing() {
        long created = IntStream.range(0, 12).parallel().filter(n ->
                queue.enqueue("acme", null, RHP, URL, 100, Duration.ofDays(1), false, false)).count();
        assertThat(created).isOne();
        var jobs = IntStream.range(0, 12).parallel().mapToObj(n -> queue.claim()).filter(Objects::nonNull).toList();
        assertThat(jobs).hasSize(1);
        var old = jobs.getFirst();
        store.db.updateFirst(query(where("_id").is(old.id)), new Update().set("lockedUntil", Instant.EPOCH), IpoDocumentJob.class);
        var restarted = new DocumentQueue(store, fixture.config);
        var newClaim = restarted.claim();
        assertThat(newClaim.lockedBy).isNotEqualTo(old.lockedBy);
        assertThatThrownBy(() -> queue.heartbeat(old)).isInstanceOf(IllegalStateException.class);
        var later = Instant.now().plusSeconds(3600);
        restarted.fail(newClaim, new DocumentFailure(DocumentFailure.Code.RATE_LIMITED, true, later));
        assertThat(restarted.claim()).isNull();
        assertThat(store.jobs("acme").getFirst().nextRetryAt).isEqualTo(later.truncatedTo(java.time.temporal.ChronoUnit.MILLIS));
    }

    @Test
    void changedUrlDuringDownloadIsNotLostAndStatisticsFollowThePointer() throws Exception {
        discovery.discover(detail(URL, null), false, false);
        var running = queue.claim();
        discovery.discover(detail(URL + "2", null), false, false);
        assertThat(queue.claim()).isNull();
        fixture.respond(pdf(1, false));
        var doc = versions.process(running);
        queue.resumeChanges();
        var next = queue.claim();
        assertThat(next.sourceUrl).isEqualTo(URL + "2");
        assertThat(next.documentId).isEqualTo(doc.id());
        var admin = new IpoDocumentAdminController(null, fixture.config, store, discovery, queue,
                new DocumentBackfill(store, discovery, ipos, fixture.config));
        assertThat(admin.statistics()).containsEntry("running", 1L).containsEntry("totalIpos", 1L)
                .containsEntry("availableRhp", 1L).containsEntry("storageBytes", doc.fileSizeBytes());
    }

    @Test
    void interruptedPublicationResumesFromValidatedReservation() throws Exception {
        discovery.discover(detail(URL, null), false, false);
        fixture.respond(pdf(1, false));
        var job = queue.claim();
        var interrupted = spy(fixture.storage);
        doAnswer(call -> {
            call.callRealMethod();
            throw new DataAccessResourceFailureException("database unavailable");
        }).when(interrupted).store(anyString(), any());
        assertThatThrownBy(() -> versions(interrupted).process(job)).isInstanceOf(DataAccessResourceFailureException.class);
        assertThat(controller.list("acme")).isEmpty();
        store.db.updateFirst(query(where("_id").is(job.id)), new Update().set("lockedUntil", Instant.EPOCH), IpoDocumentJob.class);
        var restored = versions.process(queue.claim());
        assertThat(restored.version()).isOne();
        assertThat(controller.latest("acme", RHP).available()).isTrue();
        assertThat(fixture.server.getRequestCount()).isOne();
    }
}
