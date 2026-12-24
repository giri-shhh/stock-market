package com.markews.data_ingestion.fred;

import static com.markews.data_ingestion.fred.FredClientTest.KEY;
import static com.markews.data_ingestion.fred.FredClientTest.url;
import static com.markews.data_ingestion.fred.FredSeries.DGS10;
import static com.markews.data_ingestion.fred.FredSeries.DGS2;
import static com.markews.data_ingestion.fred.FredSeries.T10Y2Y;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.mongodb.client.MongoClients;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class FredSyncTest {
    private static final FredProperties SETTINGS = new FredProperties(true, "0 0 19 * * *", 12, 7);
    private static final Instant FIRST_SYNC = Instant.parse("2026-11-28T00:00:30Z");
    private static final LocalDate BACKFILL = LocalDate.parse("2025-11-27");
    private static final LocalDate FRIDAY = LocalDate.parse("2026-11-27");
    private static final LocalDate OVERLAP = FRIDAY.minusDays(7);
    private static final String YIELD = """
        {"count":3,"observations":[{"date":"2026-11-25","value":"4.20"},
            {"date":"2026-11-26","value":"."},{"date":"2026-11-27","value":"4.25"}]}
        """;
    private static final String SPREAD = """
        {"count":2,"observations":[{"date":"2026-11-25","value":"-0.12"},{"date":"2026-11-27","value":"-0.08"}]}
        """;
    private static final String EMPTY = """
        {"count":0,"observations":[]}
        """;
    private static final String MISSING = """
        {"count":1,"observations":[{"date":"2026-11-30","value":"."}]}
        """;

    @Test
    void startsEachSeriesFromItsOwnWatermarkAndKeepsSyncingAfterAProviderFailure() {
        var store = mock(FredStore.class);
        when(store.read(DGS10)).thenReturn(new FredStore.Snapshot(List.of(
            new FredSeries.Observation(FRIDAY, new BigDecimal("4.25"))), FIRST_SYNC, false));
        when(store.read(DGS2)).thenReturn(new FredStore.Snapshot(List.of(), null, false));
        when(store.read(T10Y2Y)).thenReturn(new FredStore.Snapshot(List.of(), null, false));
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(url(DGS10, OVERLAP))).andRespond(withStatus(HttpStatus.SERVICE_UNAVAILABLE));
        expect(server, DGS2, BACKFILL, EMPTY);
        expect(server, T10Y2Y, BACKFILL, SPREAD);
        var metrics = new SimpleMeterRegistry();

        sync(new FredClient(builder, KEY), store, metrics, FIRST_SYNC);

        verify(store).markFailed(DGS10, FIRST_SYNC);
        verify(store).save(DGS2, List.of(), FIRST_SYNC, FIRST_SYNC);
        verify(store).save(eq(T10Y2Y), any(), eq(FIRST_SYNC), eq(FIRST_SYNC));
        assertThat(metrics.get("fred.treasury.sync").tags("series", "DGS10", "outcome", "failure").timer().count())
            .isEqualTo(1);
        assertThat(metrics.get("fred.treasury.sync").tags("series", "T10Y2Y", "outcome", "success").timer().count())
            .isEqualTo(1);
        server.verify();
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "FRED_TEST_MONGODB_URI", matches = ".+")
    void persistsIdempotentCorrectionsAndLateDataAndServesCachedValuesDuringProviderFailure() {
        try (var mongo = MongoClients.create(System.getenv("FRED_TEST_MONGODB_URI"))) {
            var template = new MongoTemplate(mongo, "fred_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                verifySyncLifecycle(new FredStore(template));
                var observations = template.findById("FRED:DGS10", Document.class, "fred_daily_observations")
                    .get("observations", Document.class);
                assertThat(observations).doesNotContainKey("2026-11-26");
                assertThat(observations.get("2026-11-30", Document.class).getDate("ingestedAt").toInstant())
                    .isEqualTo(FIRST_SYNC.plusSeconds(4 * 86_400));
            } finally {
                template.getDb().drop();
            }
        }
    }

    private void verifySyncLifecycle(FredStore store) {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        expect(server, DGS10, BACKFILL, YIELD);
        expect(server, DGS2, BACKFILL, EMPTY);
        expect(server, T10Y2Y, BACKFILL, SPREAD);
        expect(server, DGS10, OVERLAP, YIELD);
        expect(server, DGS2, BACKFILL.plusDays(1), EMPTY);
        expect(server, T10Y2Y, OVERLAP, SPREAD);
        expect(server, DGS10, OVERLAP, MISSING);
        expect(server, DGS2, BACKFILL.plusDays(3), EMPTY);
        expect(server, T10Y2Y, OVERLAP, SPREAD);
        expect(server, DGS10, OVERLAP, """
            {"count":2,"observations":[{"date":"2026-11-27","value":"4.24"},{"date":"2026-11-30","value":"4.29"}]}
            """);
        expect(server, DGS2, BACKFILL.plusDays(4), """
            {"count":1,"observations":[{"date":"2026-12-01","value":"4.05"}]}
            """);
        server.expect(requestTo(url(T10Y2Y, OVERLAP))).andRespond(withStatus(HttpStatus.SERVICE_UNAVAILABLE));
        var client = new FredClient(builder, KEY);
        var metrics = new SimpleMeterRegistry();
        var controller = new FredTreasuryController(store, SETTINGS);

        sync(client, store, metrics, FIRST_SYNC);
        var saturday = FIRST_SYNC.plusSeconds(86_400);
        sync(client, store, metrics, saturday);
        assertThat(store.read(DGS10).observations()).hasSize(2);
        assertThat(controller.quote(DGS10, saturday)).satisfies(quote -> {
            assertThat(quote.status()).isEqualTo(FredTreasuryController.Status.READY);
            assertThat(quote.changeBps()).isEqualByComparingTo("5");
        });
        assertThat(controller.quote(DGS10, saturday.plusSeconds(27 * 3600)).status())
            .isEqualTo(FredTreasuryController.Status.DELAYED);

        var monday = saturday.plusSeconds(2 * 86_400);
        sync(client, store, metrics, monday);
        var late = controller.quote(DGS10, monday);
        assertThat(late.latest().date()).isEqualTo(FRIDAY);
        assertThat(late.lastSuccessfulSyncAt()).isEqualTo(monday);
        assertThat(late.status()).isEqualTo(FredTreasuryController.Status.READY);

        var tuesday = monday.plusSeconds(86_400);
        sync(client, store, metrics, tuesday);
        var quotes = List.of(controller.quote(DGS10, tuesday), controller.quote(DGS2, tuesday), controller.quote(T10Y2Y, tuesday));
        assertThat(quotes).extracting(quote -> quote.latest().date()).containsExactly(
            FRIDAY.plusDays(3), FRIDAY.plusDays(4), FRIDAY);
        assertThat(store.read(DGS10).observations()).hasSize(3);
        assertThat(quotes.getFirst().previous().value()).isEqualByComparingTo("4.24");
        assertThat(quotes.getFirst().changeBps()).isEqualByComparingTo("5");
        assertThat(quotes.get(1).changeBps()).isNull();
        assertThat(quotes.getLast().latest().value()).isEqualByComparingTo("-0.08");
        assertThat(quotes.getLast().changeBps()).isEqualByComparingTo("4");
        assertThat(quotes.getLast().lastSuccessfulSyncAt()).isEqualTo(monday);
        assertThat(quotes.getLast().status()).isEqualTo(FredTreasuryController.Status.DELAYED);
        server.verify();
    }

    private static void expect(MockRestServiceServer server, FredSeries series, LocalDate from, String response) {
        server.expect(requestTo(url(series, from))).andRespond(withSuccess(response, MediaType.APPLICATION_JSON));
    }

    private static void sync(FredClient client, FredStore store, SimpleMeterRegistry metrics, Instant time) {
        new FredSync(client, store, SETTINGS, metrics, Clock.fixed(time, ZoneOffset.UTC)).sync();
    }
}
