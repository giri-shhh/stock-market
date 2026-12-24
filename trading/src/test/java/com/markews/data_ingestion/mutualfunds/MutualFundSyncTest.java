package com.markews.data_ingestion.mutualfunds;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

class MutualFundSyncTest {
    @Test
    void backfillsMissedDatesAndOnlyAdvancesAfterASuccessfulWriteThenRevisitsRecentDates() {
        var latest = LocalDate.parse("2026-12-04");
        var clock = Clock.fixed(Instant.parse("2026-12-04T15:00:00Z"), ZoneOffset.UTC);
        var store = mock(MutualFundStore.class);
        var provider = mock(MfNavClient.class);
        var service = new MutualFundSync(provider, store, clock, Duration.ofHours(2));
        var failed = latest.minusDays(6);
        var rows = List.of(new MutualFundData.Listing(null, null,
            new MutualFundData.Observation(1, latest.toString(), BigDecimal.ONE, 0.0)));

        when(store.checkpoint()).thenReturn(latest.minusDays(10), latest.minusDays(7), latest);
        when(store.catalogSyncedOn()).thenReturn(latest);
        when(store.hasBaseline(any())).thenReturn(true);
        when(provider.latestDate()).thenReturn(latest);
        when(provider.snapshot(latest)).thenReturn(rows);
        when(provider.snapshot(failed)).thenThrow(new MfNavClient.Failure("could not read final page")).thenReturn(List.of());

        assertThatThrownBy(service::sync).isInstanceOf(MfNavClient.Failure.class);
        verify(store).advanceCheckpoint(latest.minusDays(9));
        verify(store).advanceCheckpoint(latest.minusDays(7));
        verify(store, never()).advanceCheckpoint(failed);

        service.sync();
        var order = inOrder(store);
        order.verify(store).saveSnapshot(rows, true);
        order.verify(store).advanceCheckpoint(latest);
        service.sync();
        verify(provider, times(3)).snapshot(failed);
        verify(store, times(2)).saveSnapshot(rows, true);
        verify(store).advanceCheckpoint(latest);
        verify(store, times(2)).cacheScreenerReturns(latest.minusDays(6), latest);
    }
}
