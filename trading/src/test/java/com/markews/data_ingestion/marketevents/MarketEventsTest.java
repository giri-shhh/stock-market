package com.markews.data_ingestion.marketevents;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.mongodb.client.MongoClients;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

class MarketEventsTest {
    private static final String DAILY_CRON = "0 0 6 * * *";
    private static final Instant VERIFIED = Instant.parse("2026-11-01T08:00:00Z");
    private static final String HEADER =
        "eventKey,source,title,category,referencePeriod,eventDate,timeIST,status,sourceUrl";
    private static final String RBI_ROW =
        "dec-2026,RBI,\"RBI MPC decision, December\",MPC,,2026-12-05,,TENTATIVE,https://www.rbi.org.in/Scripts/FS_PressRelease.aspx?prid=62422";
    private static final String MOSPI_ROW =
        "cpi-nov,MOSPI,India CPI,CPI,November 2026,2026-12-05,16:00,CONFIRMED,https://www.mospi.gov.in/advance-release-calendar";

    @Test
    void parsesFoldedZonedUtcAndDateOnlyReleasesAndRejectsRegionalEvents() throws IOException {
        var events = BlsCalendarParser.parse(fixture(), VERIFIED);
        assertThat(events).extracting(MarketEvent::eventKey).containsExactly(
            "BLS:cpi-summer@bls", "BLS:ppi-winter@bls", "BLS:employment@bls", "BLS:cpi-date-only@bls");
        assertThat(events.get(0).startsAt().atZone(MarketEvent.IST).toLocalTime()).isEqualTo(LocalTime.of(18, 0));
        assertThat(events.get(1).startsAt().atZone(MarketEvent.IST).toLocalTime()).isEqualTo(LocalTime.of(19, 0));
        assertThat(events.get(0).referencePeriod()).isEqualTo("June 2026");
        assertThat(events.get(2).startsAt()).isEqualTo(Instant.parse("2026-12-05T02:30:00Z"));
        assertThat(events.get(2).eventDate()).isEqualTo("2026-12-04");
        assertThat(events.get(2).displayDate()).isEqualTo("2026-12-05");
        assertThat(events.get(3).status()).isEqualTo(MarketEvent.Status.TENTATIVE);
        assertThat(events.get(3).startsAt()).isNull();
    }

    @Test
    void rejectsAnInvalidIndiaFileBeforeWritingAndKeepsTheKeyWhenTimeChanges(@TempDir Path dir) throws IOException {
        var original = IndiaCalendarImport.parse(List.of("\uFEFF" + HEADER, RBI_ROW, MOSPI_ROW), VERIFIED);
        var rescheduled = IndiaCalendarImport.parse(List.of(HEADER, RBI_ROW.replace("2026-12-05,,", "2026-12-06,10:00,")), VERIFIED);
        assertThat(original.getFirst().title()).isEqualTo("RBI MPC decision, December");
        assertThat(original.getFirst().startsAt()).isNull();
        assertThat(rescheduled.getFirst().eventKey()).isEqualTo(original.getFirst().eventKey());
        assertThat(rescheduled.getFirst().startsAt()).isEqualTo(Instant.parse("2026-12-06T04:30:00Z"));

        var repository = mock(MarketEventRepository.class);
        var invalid = dir.resolve("invalid.csv");
        Files.write(invalid, List.of(HEADER, RBI_ROW, MOSPI_ROW.replace("www.mospi.gov.in", "www.mospi.gov.in.example.org")));
        assertThatThrownBy(() -> IndiaCalendarImport.importFile(invalid, repository)).hasMessageContaining("CSV line 3");
        assertThatThrownBy(() -> IndiaCalendarImport.parse(List.of(HEADER, RBI_ROW, RBI_ROW), VERIFIED))
            .hasMessageContaining("duplicate eventKey");
        verifyNoInteractions(repository);
    }

    @Test
    void aFailedMalformedOrEmptyBlsFetchNeverWrites() {
        var repository = mock(MarketEventRepository.class);
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var sync = new BlsCalendarSync(builder.build(), repository, DAILY_CRON);
        server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withServerError());
        server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess("unbalanced", MediaType.TEXT_PLAIN));
        server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess(
            "BEGIN:VCALENDAR\nEND:VCALENDAR", MediaType.TEXT_PLAIN));
        sync.sync();
        sync.sync();
        sync.sync();
        server.verify();
        verify(repository, never()).apply(anyList(), any());
        verify(repository, times(3)).recordFailure(eq(MarketEvent.Source.BLS), any());
    }

    @Test
    void syncsOnStartupWhenEnabled() throws IOException {
        var repository = mock(MarketEventRepository.class);
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var client = builder.build();
        new BlsCalendarSync(client, repository, "-").syncOnStartup();
        verifyNoInteractions(repository);

        server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess(fixture(), MediaType.TEXT_PLAIN));
        new BlsCalendarSync(client, repository, DAILY_CRON).syncOnStartup();
        server.verify();
        verify(repository).apply(anyList(), any(Instant.class));
    }

    @Test
    void validatesRequestLimits() {
        var repository = mock(MarketEventRepository.class);
        var controller = new MarketEventsController(repository);
        assertThatThrownBy(() -> controller.upcoming(0, 5, null, null)).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> controller.upcoming(7, -1, null, null)).isInstanceOf(ResponseStatusException.class);
        verifyNoInteractions(repository);
    }

    @Test
    void parsesPublishedDatesAndKeepsSourceDateSeparateFromIstDisplayDate() throws IOException {
        var events = IndiaCalendarImport.parse(Files.readAllLines(Path.of("docs/reviewed-market-events-2026-27.csv")), VERIFIED);
        assertThat(events).filteredOn(e -> e.eventKey().equals("FED:2026-oct-minutes")).singleElement().satisfies(event -> {
            assertThat(event.eventDate()).isEqualTo("2026-11-18");
            assertThat(event.displayDate()).isEqualTo("2026-11-19");
            assertThat(event.startsAt()).isEqualTo(Instant.parse("2026-11-18T19:00:00Z"));
        });
        assertThat(events).filteredOn(e -> e.eventKey().equals("NYSE:2026-thanksgiving")).singleElement().satisfies(event -> {
            assertThat(event.displayDate()).isEqualTo("2026-11-26");
            assertThat(event.timing()).isEqualTo(MarketEvent.Timing.ALL_DAY);
            assertThat(event.startsAt()).isNull();
        });
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "MARKET_EVENTS_TEST_MONGO_URI", matches = ".+")
    void upsertsIntoMongoAndReadsTheIstWindow(@TempDir Path dir) throws IOException {
        String database = "market_events_test_" + UUID.randomUUID().toString().replace("-", "");
        try (var client = MongoClients.create(System.getenv("MARKET_EVENTS_TEST_MONGO_URI"))) {
            try {
                var mongo = new MongoTemplate(client, database);
                var repository = new MarketEventRepository(mongo);
                var builder = RestClient.builder();
                var server = MockRestServiceServer.bindTo(builder).build();
                var sync = new BlsCalendarSync(builder.build(), repository, DAILY_CRON);
                String fixture = fixture();
                String moved = fixture.replace("20261215T083000", "20261216T083000")
                    .replace("STATUS:CONFIRMED", "STATUS:CANCELLED");
                server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess(fixture, MediaType.TEXT_PLAIN));
                server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess(fixture, MediaType.TEXT_PLAIN));
                server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withSuccess(moved, MediaType.TEXT_PLAIN));
                server.expect(requestTo(BlsCalendarSync.FEED_URL)).andRespond(withServerError());

                var file = dir.resolve("india.csv");
                Files.write(file, List.of(HEADER, RBI_ROW.replace("2026-12-05,,", "2026-12-06,10:00,"), MOSPI_ROW));
                IndiaCalendarImport.importFile(file, repository);
                IndiaCalendarImport.importFile(file, repository);
                Files.write(file, List.of(HEADER, RBI_ROW, MOSPI_ROW));
                IndiaCalendarImport.importFile(file, repository);
                sync.sync();
                sync.sync();

                var stored = mongo.getCollection(MarketEventRepository.EVENTS);
                assertThat(stored.countDocuments()).isEqualTo(6);
                assertThat(stored.find(new Document("eventKey", "RBI:dec-2026")).first())
                    .doesNotContainKey("startsAt").containsEntry("eventDate", "2026-12-05");
                assertThat(stored.listIndexes()).anyMatch(index -> Boolean.TRUE.equals(index.get("unique"))
                    && new Document("eventKey", 1).equals(index.get("key")));

                var today = LocalDate.parse("2026-12-05");
                var morning = Instant.parse("2026-12-04T18:30:00Z");
                assertThat(repository.upcoming(morning, today, 1, 10, null, null))
                    .extracting(MarketEvent::eventKey).containsExactly("RBI:dec-2026", "BLS:employment@bls", "MOSPI:cpi-nov");
                assertThat(repository.upcoming(Instant.parse("2026-12-05T21:00:00Z"), today, 1, 10, null, null))
                    .extracting(MarketEvent::eventKey).containsExactly("RBI:dec-2026");
                assertThat(repository.upcoming(morning, today, 1, 1, MarketEvent.Country.IN, MarketEvent.Category.CPI))
                    .extracting(MarketEvent::eventKey).containsExactly("MOSPI:cpi-nov");

                sync.sync();
                var successful = repository.freshness();
                sync.sync();
                assertThat(repository.freshness()).extracting(MarketEventRepository.SourceFreshness::lastSuccessfulSyncAt)
                    .containsExactlyElementsOf(successful.stream().map(MarketEventRepository.SourceFreshness::lastSuccessfulSyncAt).toList());
                assertThat(repository.freshness()).filteredOn(row -> row.source() == MarketEvent.Source.BLS)
                    .singleElement().satisfies(row -> assertThat(row.lastFailedSyncAt()).isAfterOrEqualTo(row.lastSuccessfulSyncAt()));
                assertThat(stored.countDocuments()).isEqualTo(6);
                assertThat(repository.upcoming(morning, today, 30, 10, MarketEvent.Country.US, null))
                    .extracting(MarketEvent::displayDate).containsExactly("2026-12-16");
                assertThat(stored.countDocuments(new Document("country", "IN"))).isEqualTo(2);
                assertThat(repository.range(LocalDate.parse("2026-12-14"), LocalDate.parse("2026-12-17"),
                    List.of(MarketEvent.Group.MACRO), null, MarketEvent.Country.US, null, null, 10))
                    .extracting(MarketEvent::eventKey, MarketEvent::displayDate)
                    .containsExactly(org.assertj.core.groups.Tuple.tuple("BLS:ppi-winter@bls", "2026-12-16"));

                var marketHeader = HEADER.replace("timeIST", "sourceTime") + ",timing,endDate,sourceTimezone,ticker";
                var holiday = "test-holiday,NYSE,New York holiday,HOLIDAY,,2026-12-24,,SCHEDULED,"
                    + "https://www.nyse.com/trade/hours-calendars,ALL_DAY,2026-12-26,America/New_York,";
                var timed = new MarketEvent("BLS:overnight", MarketEvent.Source.BLS, "overnight", "Timed event",
                    MarketEvent.Country.US, MarketEvent.Category.CPI, null, "2026-12-24", Instant.parse("2026-12-24T18:00:00Z"),
                    "America/New_York", MarketEvent.Status.CANCELLED, "https://www.bls.gov/", VERIFIED, "2026-12-24",
                    MarketEvent.Timing.TIMED, Instant.parse("2026-12-24T19:30:00Z"), null, null, null, null, null, null);
                repository.apply(IndiaCalendarImport.parse(List.of(marketHeader, holiday), VERIFIED), VERIFIED);
                repository.apply(List.of(timed), VERIFIED);
                var from = LocalDate.parse("2026-12-25");
                assertThat(repository.range(from, from.plusDays(1), null, null, MarketEvent.Country.US, null, null, 10))
                    .extracting(MarketEvent::timing).containsExactly(MarketEvent.Timing.ALL_DAY, MarketEvent.Timing.TIMED);
                assertThat(repository.range(from, from.plusDays(1), List.of(MarketEvent.Group.HOLIDAYS), null,
                    null, "NYSE", null, 10)).extracting(MarketEvent::displayDate).containsExactly("2026-12-24");
                assertThat(repository.range(from, from.plusDays(1), null, MarketEvent.Impact.HIGH, null, null, null, 10))
                    .extracting(MarketEvent::status).containsExactly(MarketEvent.Status.CANCELLED);
                assertThat(repository.range(from.plusDays(1), from.plusDays(2), null, null, null, null, null, 10)).isEmpty();
                server.verify();
            } finally {
                client.getDatabase(database).drop();
            }
        }
    }

    private static String fixture() throws IOException {
        try (var input = Objects.requireNonNull(MarketEventsTest.class.getResourceAsStream("/market-events/bls.ics"))) {
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
