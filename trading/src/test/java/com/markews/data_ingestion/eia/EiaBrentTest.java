package com.markews.data_ingestion.eia;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

class EiaBrentTest {
    private final ObjectMapper json = new ObjectMapper();
    private final EiaBrentClient client = mock(EiaBrentClient.class);
    private final EiaBrentStore store = mock(EiaBrentStore.class);
    private final LocalDate friday = LocalDate.parse("2026-11-13");
    private final LocalDate tuesday = LocalDate.parse("2026-11-17");
    private final List<EiaBrentClient.Observation> observations = List.of(
        new EiaBrentClient.Observation(friday, new BigDecimal("95.17")),
        new EiaBrentClient.Observation(tuesday, new BigDecimal("92.94")));

    @Test
    void parsesPublishedObservationsInOrderWithoutFillingGaps() {
        var response = json.readTree("""
            {"response":{"frequency":"daily","total":"4","data":[
                {"period":"2026-11-17","series":"RBRTE","value":"92.94"},
                {"period":"2026-11-16","series":"RBRTE","value":null},
                {"period":"2026-11-13","series":"RBRTE","value":95.17},
                {"period":"2026-11-13","series":"RBRTE","value":"95.170"}]}}
            """);
        assertThat(EiaBrentClient.parse(response, friday, tuesday)).isEqualTo(observations);
    }

    @Test
    void rejectsIncompleteResponsesAndConflictingDuplicateDates() {
        var incomplete = json.readTree("""
            {"response":{"frequency":"daily","total":"2","data":[
                {"period":"2026-11-17","series":"RBRTE","value":"92.94"}]}}
            """);
        var conflicting = json.readTree("""
            {"response":{"frequency":"daily","total":"2","data":[
                {"period":"2026-11-17","series":"RBRTE","value":"92.94"},
                {"period":"2026-11-17","series":"RBRTE","value":"92.95"}]}}
            """);
        assertThatThrownBy(() -> EiaBrentClient.parse(incomplete, friday, tuesday))
            .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> EiaBrentClient.parse(conflicting, friday, tuesday))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void overlapsSuccessfulSyncAcrossRestartAndRecoversFromRateLimit() {
        var lastSync = Instant.parse("2026-11-18T03:00:00Z");
        var overlap = LocalDate.parse("2026-10-19");
        when(client.enabled()).thenReturn(true);
        when(store.read()).thenReturn(new EiaBrentStore.Snapshot(observations, lastSync, false));
        when(client.fetch(any(), any()))
            .thenThrow(new HttpClientErrorException(HttpStatus.TOO_MANY_REQUESTS))
            .thenReturn(observations);

        assertThat(EiaBrentSync.syncStart(tuesday.plusDays(6), lastSync)).isEqualTo(overlap);
        assertThat(EiaBrentSync.syncStart(tuesday, null)).isEqualTo(tuesday.minusYears(5));
        new EiaBrentSync(client, store).sync();
        verify(store).markFailed(any());
        verify(store, never()).save(any(), any(), any());
        new EiaBrentSync(client, store).sync();
        verify(store).save(eq(observations), any(), any());
    }

    @Test
    void servesStoredQuoteAndDateAnchoredHistoryDuringFailedRefresh() {
        var lastSync = Instant.now();
        when(client.enabled()).thenReturn(true);
        when(store.read()).thenReturn(new EiaBrentStore.Snapshot(observations, lastSync, true));
        var controller = new EiaBrentController(store, client, 21_600_000);

        var quote = controller.quote();
        assertThat(quote.status()).isEqualTo(EiaBrentController.Status.DELAYED);
        assertThat(quote.latest()).isEqualTo(observations.getLast());
        assertThat(quote.previous()).isEqualTo(observations.getFirst());
        assertThat(quote.lastSuccessfulSyncAt()).isEqualTo(lastSync);
        assertThat(controller.history("1D")).containsExactly(observations.getLast());
        assertThat(controller.history("1W")).isEqualTo(observations);
        assertThatThrownBy(() -> controller.history("intraday")).isInstanceOf(ResponseStatusException.class);
    }
}
