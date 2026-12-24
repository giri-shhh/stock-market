package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

class MutualFundServiceTest {
    @Test
    void keepsCachedHistoryFactsAndTheOriginalNavDateDuringAnOutage() {
        var client = mock(MfNavClient.class);
        var store = mock(MutualFundStore.class);
        var service = new MutualFundService(client, store);
        int code = 120716;
        String date = "2026-12-04";
        var nav = new BigDecimal("181.0474");
        var scheme = new Scheme(code, "UTI Nifty 50", "UTI Mutual Fund", "INF789F01XA0", null, "Other Scheme",
            "Index Funds/ETFs", "Direct", "Growth", true, date, nav, 0.0, 0.0,
            new Facts("Open Ended", LocalDate.parse("2000-03-28"), new BigDecimal("23635.4331"), "Jul–Sep 2026", null),
            Instant.EPOCH, Instant.EPOCH, date, null);
        when(store.find(code)).thenReturn(scheme);
        when(store.history(code, null, date)).thenReturn(List.of(new Observation(code, "2025-12-04", nav, null),
            new Observation(code, date, nav, null)));
        when(client.history(code, LocalDate.parse(date).minusDays(7))).thenThrow(new MfNavClient.Failure("request failed"));
        when(client.detail(code)).thenThrow(new MfNavClient.Failure("waiting to retry"));

        var result = service.detail(code);
        assertThat(result.cached()).isTrue();
        assertThat(result.fund().navDate()).isEqualTo(date);
        assertThat(result.facts().averageAumCrore()).isEqualByComparingTo("23635.4331");
        assertThat(result.history()).hasSize(2);
        assertThat(result.performance().oneYear()).isZero();
        assertThat(result.performance().threeYear()).isNull();
    }
}
