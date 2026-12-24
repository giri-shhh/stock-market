package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.DocumentFailure.Code.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import java.util.function.Function;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import okhttp3.mockwebserver.*;
import okio.Buffer;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.encryption.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.http.HttpMethod;
import org.springframework.http.client.reactive.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.util.unit.DataSize;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Mono;

class ProspectusTest {
    static final String URL = "https://example.test/prospectus";
    @TempDir Path dir;
    IpoDocumentProperties config;
    LocalIpoDocumentStorage storage;
    MockWebServer server;
    ProspectusClient client;
    PdfValidation validation;

    @BeforeEach
    void setup() throws Exception {
        Duration minute = Duration.ofMinutes(1);
        config = new IpoDocumentProperties(true, Set.of("admin"),
                new IpoDocumentProperties.Storage(IpoDocumentProperties.Provider.LOCAL, dir, ".tmp"),
                new IpoDocumentProperties.Discovery(true, minute, minute, minute, minute, 7),
                new IpoDocumentProperties.Download(2, Duration.ofSeconds(2), Duration.ofSeconds(5),
                        DataSize.ofKilobytes(16), 2, Set.of("example.test", "www.sebi.gov.in", "assets.upstox.com")),
                new IpoDocumentProperties.Validation(2), new IpoDocumentProperties.Retry(4, minute, minute),
                new IpoDocumentProperties.Processing(true, minute, 5, minute),
                new IpoDocumentProperties.Backfill(false, 5, minute), new IpoDocumentProperties.Cleanup(Duration.ZERO));
        storage = new LocalIpoDocumentStorage(config);
        validation = new PdfValidation(config);
        server = new MockWebServer();
        server.start();
        var http = org.apache.hc.client5.http.impl.async.HttpAsyncClients.custom()
                .disableAutomaticRetries().disableRedirectHandling().build();
        client = new ProspectusClient(config.download(), new HttpComponentsClientHttpConnector(http) {
            @Override public Mono<ClientHttpResponse> connect(HttpMethod method, URI uri,
                    Function<? super ClientHttpRequest, Mono<Void>> callback) {
                return super.connect(method, server.url(uri.getPath()).uri(), callback);
            }
        });
    }

    @AfterEach
    void close() throws Exception {
        client.close();
        server.shutdown();
    }

    static byte[] pdf(int pages, boolean encrypted) throws Exception {
        try (var doc = new PDDocument(); var bytes = new ByteArrayOutputStream()) {
            for (int i = 0; i < pages; i++) doc.addPage(new PDPage());
            if (encrypted) doc.protect(new StandardProtectionPolicy("owner", "password", new AccessPermission()));
            doc.save(bytes);
            return bytes.toByteArray();
        }
    }

    void respond(byte[] bytes) {
        server.enqueue(new MockResponse().setHeader("Content-Type", "application/octet-stream")
                .setHeader("ETag", "\"abc\"").setBody(new Buffer().write(bytes)));
    }

    @Test
    void streamingAndValidation() throws Exception {
        var temp = storage.temporaryFile();
        var bytes = pdf(1, false);
        respond(bytes);
        client.download(URL, null, temp, (n, total) -> {});
        assertThat(Files.readAllBytes(temp)).isEqualTo(bytes);
        assertThat(server.takeRequest().getHeader("Authorization")).isNull();
        var result = validation.validate(temp);
        assertThat(result.pages()).isOne();
        assertThat(result.checksum()).hasSize(64);
        for (var bad : List.of("<html>".getBytes(), "%PDF-bad".getBytes(), pdf(3, false), new byte[0],
                pdf(1, true), new byte[17000])) {
            Files.write(temp, bad);
            assertThatThrownBy(() -> validation.validate(temp)).isInstanceOf(DocumentFailure.class);
        }
        assertThatThrownBy(() -> validation.validate(Files.write(temp, pdf(1, true))))
                .hasMessage("ENCRYPTED PDF");
    }

    @Test
    void resolvesOfficialDocumentsOnly() throws Exception {
        var temp = storage.temporaryFile();
        var bytes = pdf(1, false);
        String sebi = "https://www.sebi.gov.in";
        String path = "/sebi_data/attachdocs/dec-2026/rhp.PDF";
        String filing = "/filings/public-issues/dec-2026/issuer.html";
        server.enqueue(new MockResponse().setHeader("Content-Type", "text/html").setBody(
                "<a href='/sebi_data/abridged.pdf'>Short</a><iframe src='../../../web/?file=" + sebi + path + "'></iframe>"));
        respond(bytes);
        client.download(sebi + filing, null, temp, (n, total) -> {});
        assertThat(server.takeRequest().getPath()).isEqualTo(filing);
        assertThat(server.takeRequest().getPath()).isEqualTo(path);
        assertThat(Files.readAllBytes(temp)).isEqualTo(bytes);
        for (var target : List.of(path, URLEncoder.encode(sebi + path, java.nio.charset.StandardCharsets.UTF_8))) {
            respond(bytes);
            client.download(sebi + "/web/?file=" + target + "#page=2", null, temp, (n, total) -> {});
            assertThat(server.takeRequest().getPath()).isEqualTo(path);
        }
        respond(bytes);
        client.download("https://assets.upstox.com/ipo/documents/rhp/issuer.pdf", null, temp, (n, total) -> {});
        assertThat(server.takeRequest().getPath()).isEqualTo("/ipo/documents/rhp/issuer.pdf");
        for (var unsafe : List.of("https://assets.upstox.com/other.pdf",
                "https://assets.upstox.com/ipo/documents/%2e%2e/other.pdf",
                sebi + "/web/?file=https://example.test" + path, sebi + "/web/?file=//private.test" + path,
                sebi + "/web/?file=/sebi_data/%2e%2e/x.pdf", sebi + "/web/?file=/other.pdf"))
            assertThatThrownBy(() -> client.download(unsafe, null, temp, (n, total) -> {})).isInstanceOf(DocumentFailure.class);
        server.enqueue(new MockResponse().setBody("<iframe src='https://private.test" + path + "'></iframe>"));
        assertThatThrownBy(() -> client.download(sebi + filing, null, temp, (n, total) -> {})).hasMessage("INVALID PDF");
        assertThat(server.getRequestCount()).isEqualTo(6);
    }

    @Test
    void httpErrorsAndStreamingLimit() throws Exception {
        Path file = storage.temporaryFile();
        for (int code : List.of(403, 404, 429, 500)) {
            server.enqueue(new MockResponse().setResponseCode(code).setHeader("Retry-After", "60"));
            assertThatThrownBy(() -> client.download(URL, null, file, (n, total) -> {}))
                    .isInstanceOfSatisfying(DocumentFailure.class, failure -> {
                        assertThat(failure.transientFailure).isEqualTo(code >= 500 || code == 429 || code == 404);
                        assertThat(failure.retryAfter).isAfter(Instant.now());
                        assertThat(failure.code).isEqualTo(code == 429 ? RATE_LIMITED : HTTP_ERROR);
                    });
        }
        server.enqueue(new MockResponse().setChunkedBody("a".repeat(20000), 2048));
        assertThatThrownBy(() -> client.download(URL, null, file, (n, total) -> {})).hasMessage("FILE TOO LARGE");
        server.enqueue(new MockResponse().setBody("short").setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY));
        assertThatThrownBy(() -> client.download(URL, null, file, (n, total) -> {})).isInstanceOf(DocumentFailure.class);
        assertThat(DocumentFailure.classify(new org.apache.hc.client5.http.ConnectTimeoutException("timeout"), NETWORK_ERROR).code)
                .isEqualTo(CONNECTION_TIMEOUT);
    }

    @Test
    void rejectsUnsafeDestinations() throws Exception {
        for (String s : List.of("bad", "http://example.test", "https://user@example.test", "https://localhost", "https://example.test:123"))
            assertThatThrownBy(() -> client.trusted(URI.create(s))).isInstanceOf(DocumentFailure.class);
        for (String address : List.of("127.0.0.1", "192.168.0.1", "100.64.0.1", "::1", "fc00::1", "169.254.169.254"))
            assertThat(ProspectusClient.publicAddress(InetAddress.getByName(address))).isFalse();
        server.enqueue(new MockResponse().setResponseCode(302).setHeader("Location", "https://private.test/"));
        assertThatThrownBy(() -> client.download(URL, null, dir.resolve("temp"), (n, total) -> {})).hasMessage("UNTRUSTED HOST");
        assertThat(server.getRequestCount()).isOne();
    }

    @Test
    void storageCannotEscapeOverwriteOrLeaveStaleParts() throws Exception {
        assertThatThrownBy(() -> storage.key("../issuer", IpoDocument.Type.RHP, 1)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> storage.retrieve("../bad")).isInstanceOf(IOException.class);
        String key = storage.key("issuer", IpoDocument.Type.RHP, 1);
        storage.store(key, Files.writeString(storage.temporaryFile(), "one"));
        var part = Files.writeString(storage.temporaryFile(), "two");
        assertThatThrownBy(() -> storage.store(key, part)).isInstanceOf(FileAlreadyExistsException.class);
        assertThat(Files.readString(dir.resolve(key))).isEqualTo("one");
        Files.setLastModifiedTime(part, java.nio.file.attribute.FileTime.from(Instant.EPOCH));
        storage.cleanup();
        assertThat(part).doesNotExist();
    }

    @Test
    void disabledAndUnauthorized() throws Exception {
        new ApplicationContextRunner().withUserConfiguration(DocumentProcessor.class, IpoDocumentController.class)
                .withPropertyValues("market-pulse.ipo.documents.enabled=false").run(context ->
                        assertThat(context).doesNotHaveBean(DocumentProcessor.class).doesNotHaveBean(IpoDocumentController.class));
        var access = mock(PortfolioAccess.class);
        doThrow(new ResponseStatusException(org.springframework.http.HttpStatus.UNAUTHORIZED))
                .when(access).requireDocumentAdmin(null, config.adminOwners());
        var research = new ExtractionAdminController(access, config, null, null, null);
        var mvc = MockMvcBuilders.standaloneSetup(research).build();
        mvc.perform(post("/api/admin/ipos/documents/abc/reprocess")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/admin/ipos/extraction/backfill")).andExpect(status().isUnauthorized());
        var admin = new IpoDocumentAdminController(access, config, null, null, null, null);
        MockMvcBuilders.standaloneSetup(admin).build().perform(post("/api/admin/ipos/documents/backfill"))
                .andExpect(status().isUnauthorized());
    }
}
