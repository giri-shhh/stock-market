package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.MarketWarsSessions.at;
import static com.markews.data_ingestion.upstox.UpstoxPivotHistory.Periodicity.DAILY;
import static com.markews.data_ingestion.upstox.UpstoxPivotHistory.Periodicity.MONTHLY;
import static com.markews.data_ingestion.upstox.UpstoxPivotHistory.Periodicity.WEEKLY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;

import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class UpstoxPivotHistoryTest {
    private static LocalDate date(String key) { return LocalDate.parse(key); }

    private static Bar bar(LocalDate date, int close) {
        return new Bar(at(date, LocalTime.MIDNIGHT), BigDecimal.valueOf(100), BigDecimal.valueOf(110),
                BigDecimal.valueOf(90), BigDecimal.valueOf(close), null);
    }

    @Test
    void includesAnObservedSpecialSessionAndRetainsAMissingRegularTradingDate() throws Exception {
        var friday = date("2026-11-20");
        var sunday = friday.plusDays(2);
        var monday = friday.plusDays(3);
        var tuesday = friday.plusDays(4);
        var wednesday = friday.plusDays(5);
        var specialOpen = at(sunday, LocalTime.of(18, 15));
        var specialClose = at(sunday, LocalTime.of(19, 15));
        var data = JsonMapper.builder().build().readTree("""
                [{"date":"2026-11-22","open_exchanges":[{"exchange":"NSE","start_time":%s,"end_time":%s}]},
                 {"date":"2026-11-23","closed_exchanges":["NSE"],"open_exchanges":[]}]
                """.formatted(specialOpen, specialClose));
        var daily = Map.of(friday, bar(friday, 106), sunday, bar(sunday, 103), wednesday, bar(wednesday, 101));
        var history = UpstoxPivotHistory.build(DAILY, wednesday, wednesday, daily, daily, UpstoxPivotHistory.parseHolidays(data));
        var tail = history.periods().subList(history.periods().size() - 4, history.periods().size());
        assertEquals(List.of(friday, sunday, tuesday, wednesday), tail.stream().map(UpstoxPivotHistory.Period::date).toList());
        assertEquals(BigDecimal.valueOf(103), tail.get(1).completed().close());
        assertNull(tail.get(2).completed());
        assertNull(tail.get(3).completed());
        assertTrue(history.sessions().contains(new UpstoxPivotHistory.Session(sunday, specialOpen, specialClose)));
        assertTrue(history.sessions().stream().noneMatch(session -> session.date().equals(monday)));
    }

    @Test
    void returnsNativeCompletedWeeklyAndMonthlyCandlesAndLeavesTheOpenPeriodEmpty() {
        var current = date("2026-12-03");
        var week = date("2026-11-30");
        var previousWeek = week.minusWeeks(1);
        var month = date("2026-12-01");
        var previousMonth = month.minusMonths(1);
        var weekly = UpstoxPivotHistory.build(WEEKLY, current, current, Map.of(),
                Map.of(previousWeek, bar(previousWeek, 106), week, bar(week, 101)), Map.of());
        var monthly = UpstoxPivotHistory.build(MONTHLY, current, current, Map.of(),
                Map.of(previousMonth, bar(previousMonth, 108), month, bar(month, 100)), Map.of());
        assertEquals(week, weekly.periods().getLast().date());
        assertEquals(week.plusWeeks(1), weekly.periods().getLast().next());
        assertNull(weekly.periods().getLast().completed());
        assertEquals(BigDecimal.valueOf(106), weekly.periods().get(weekly.periods().size() - 2).completed().close());
        assertEquals(month, monthly.periods().getLast().date());
        assertEquals(month.plusMonths(1), monthly.periods().getLast().next());
        assertNull(monthly.periods().getLast().completed());
        assertEquals(BigDecimal.valueOf(108), monthly.periods().get(monthly.periods().size() - 2).completed().close());
    }
}
