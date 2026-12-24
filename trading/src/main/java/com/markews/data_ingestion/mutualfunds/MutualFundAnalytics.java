package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;

final class MutualFundAnalytics {
    static final int BASELINE_LOOKBACK_DAYS = 14;
    private static final int MIN_PEERS = 5;
    private static final double DAYS_PER_YEAR = 365.2425;

    private MutualFundAnalytics() {}

    static Performance calculate(List<Observation> history, String option) {
        if (history.isEmpty()) return new Performance(null, null, null, null, null);
        var latest = history.getLast();
        var asOf = LocalDate.parse(latest.navDate());
        var anniversary = asOf.minusYears(1);
        var start = anniversary.toString();
        var year = history.stream().filter(point -> point.navDate().compareTo(start) >= 0).toList();
        var baseline = baseline(history, anniversary);
        var rangeStart = asOf.minusWeeks(52);
        var rangePoints = history.stream().filter(point -> point.navDate().compareTo(rangeStart.toString()) >= 0).toList();
        var range = baseline(history, rangeStart) == null ? null
            : new NavRange(rangePoints.stream().map(Observation::nav).min(BigDecimal::compareTo).orElseThrow(),
                rangePoints.stream().map(Observation::nav).max(BigDecimal::compareTo).orElseThrow());
        boolean growth = "Growth".equals(option);
        boolean known = growth || "IDCW".equals(option);
        return new Performance(known && baseline != null ? change(latest.nav(), baseline.nav()) : null,
            known ? periodChange(history, latest, asOf.minusYears(3), growth) : null,
            known ? periodChange(history, latest, asOf.minusYears(5), growth) : null,
            range, baseline == null ? null : risk(year, anniversary, latest.navDate()));
    }

    private static Double periodChange(List<Observation> history, Observation latest, LocalDate target, boolean cagr) {
        var baseline = baseline(history, target);
        if (baseline == null || baseline.nav().signum() == 0) return null;
        if (!cagr) return change(latest.nav(), baseline.nav());
        var days = ChronoUnit.DAYS.between(LocalDate.parse(baseline.navDate()), LocalDate.parse(latest.navDate()));
        return (Math.pow(latest.nav().doubleValue() / baseline.nav().doubleValue(), DAYS_PER_YEAR / days) - 1) * 100;
    }

    private static Observation baseline(List<Observation> history, LocalDate target) {
        String cutoff = target.toString();
        String earliest = target.minusDays(BASELINE_LOOKBACK_DAYS).toString();
        for (int index = history.size() - 1; index >= 0; index--) {
            var point = history.get(index);
            if (point.navDate().compareTo(cutoff) <= 0) return point.navDate().compareTo(earliest) >= 0 ? point : null;
        }
        return null;
    }

    static Double change(BigDecimal latest, BigDecimal baseline) {
        return baseline.signum() == 0 ? null
            : latest.subtract(baseline).divide(baseline, java.math.MathContext.DECIMAL128).doubleValue() * 100;
    }

    private static Risk risk(List<Observation> year, LocalDate start, String through) {
        if (year.size() < 180) return null;
        var changes = new ArrayList<Double>(year.size() - 1);
        double peak = year.getFirst().nav().doubleValue(), maxDrawdown = 0;
        LocalDate previousDate = start;
        for (int index = 0; index < year.size(); index++) {
            var point = year.get(index);
            var date = LocalDate.parse(point.navDate());
            if (ChronoUnit.DAYS.between(previousDate, date) > BASELINE_LOOKBACK_DAYS) return null;
            var nav = point.nav().doubleValue();
            if (peak == 0 || (index > 0 && year.get(index - 1).nav().signum() == 0)) return null;
            peak = Math.max(peak, nav);
            maxDrawdown = Math.min(maxDrawdown, (nav / peak - 1) * 100);
            if (index > 0) changes.add(change(point.nav(), year.get(index - 1).nav()));
            previousDate = date;
        }
        double mean = changes.stream().mapToDouble(Double::doubleValue).average().orElseThrow();
        double sumSquares = changes.stream().mapToDouble(value -> Math.pow(value - mean, 2)).sum();
        double volatility = Math.sqrt(252 * sumSquares / (changes.size() - 1));
        return new Risk(start.toString(), through, volatility, maxDrawdown);
    }

    static Peers peers(List<Risk> risks) {
        int count = risks.size();
        if (count < MIN_PEERS) return new Peers(count, null, null);
        return new Peers(count, median(risks.stream().map(Risk::volatility).sorted().toList()),
            median(risks.stream().map(Risk::maxDrawdown).sorted().toList()));
    }

    private static double median(List<Double> sorted) {
        return (sorted.get((sorted.size() - 1) / 2) + sorted.get(sorted.size() / 2)) / 2;
    }
}
