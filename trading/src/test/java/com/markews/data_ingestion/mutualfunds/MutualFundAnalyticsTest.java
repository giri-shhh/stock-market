package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

class MutualFundAnalyticsTest {
    @Test
    void usesThePublishedNavBeforeTheAnniversaryAndActualElapsedDaysForCagr() {
        var history = List.of(point("2020-12-04", "60"), point("2022-12-02", "80"),
            point("2023-12-01", "90"), point("2024-12-03", "100"), point("2024-12-05", "110"),
            point("2025-12-04", "120"));

        var growth = MutualFundAnalytics.calculate(history, "Growth");
        assertThat(growth.oneYear()).isEqualTo(20);
        assertThat(growth.threeYear()).isCloseTo((Math.pow(1.5, 365.2425 / 1098) - 1) * 100, within(0.000001));
        assertThat(growth.fiveYear()).isNotNull();
        assertThat(growth.range().low()).isEqualByComparingTo("110");
        assertThat(growth.range().high()).isEqualByComparingTo("120");
        assertThat(growth.risk()).isNull();

        var idcw = MutualFundAnalytics.calculate(history, "IDCW");
        assertThat(idcw.oneYear()).isEqualTo(20);
        assertThat(idcw.threeYear()).isEqualTo(50);
        assertThat(idcw.fiveYear()).isEqualTo(100);
    }

    @Test
    void distinguishesFlatPerformanceFromInsufficientHistoryAndUndefinedChanges() {
        assertThat(MutualFundAnalytics.calculate(List.of(point("2025-01-01", "10")), "Growth").oneYear()).isNull();
        var flat = IntStream.rangeClosed(0, 365)
            .mapToObj(day -> point(LocalDate.parse("2024-12-04").plusDays(day).toString(), "20")).toList();
        var performance = MutualFundAnalytics.calculate(flat, "Growth");
        assertThat(performance.oneYear()).isZero();
        assertThat(performance.risk().volatility()).isZero();
        assertThat(performance.risk().maxDrawdown()).isZero();
        assertThat(performance.threeYear()).isNull();
        assertThat(MutualFundAnalytics.change(BigDecimal.ZERO, BigDecimal.TEN)).isEqualTo(-100);
        assertThat(MutualFundAnalytics.change(BigDecimal.TEN, BigDecimal.ZERO)).isNull();
    }

    @Test
    void reportsMedianOnlyWithEnoughComparableSchemes() {
        var risks = IntStream.rangeClosed(1, 6)
            .mapToObj(i -> new Risk("2025-01-01", "2026-01-01", i, -i * 2)).toList();
        assertThat(MutualFundAnalytics.peers(risks.subList(0, 4))).isEqualTo(new Peers(4, null, null));
        assertThat(MutualFundAnalytics.peers(risks)).isEqualTo(new Peers(6, 3.5, -7.0));
    }

    private static Observation point(String date, String nav) {
        return new Observation(120716, date, new BigDecimal(nav), null);
    }
}
