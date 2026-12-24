package com.markews.data_ingestion.fred;

import java.math.BigDecimal;
import java.time.LocalDate;

enum FredSeries {
    DGS10(Unit.PERCENT),
    DGS2(Unit.PERCENT),
    T10Y2Y(Unit.PERCENTAGE_POINTS);

    static final String SOURCE = "FRED";
    final Unit unit;

    FredSeries(Unit unit) {
        this.unit = unit;
    }

    enum Unit { PERCENT, PERCENTAGE_POINTS }

    record Observation(LocalDate date, BigDecimal value) {}
}
