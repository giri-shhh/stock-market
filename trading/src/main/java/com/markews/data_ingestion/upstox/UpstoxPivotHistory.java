package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import java.io.IOException;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import com.markews.data_ingestion.upstox.MarketWarsSessions.Schedule;
import com.markews.data_ingestion.upstox.UpstoxCommodityData.Interval;
import com.markews.data_ingestion.upstox.UpstoxIndices.Cache;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@Service
class UpstoxPivotHistory {
    static final int SOURCE_PERIODS = 25;
    private final UpstoxClient client;
    private final UpstoxIndices indices;
    private final UpstoxStocks stocks;
    private final List<Instrument> instruments;
    private final Cache<SeriesKey, List<Bar>> nativeBars = new Cache<>();
    private final Cache<Integer, Map<LocalDate, Schedule>> holidayCalendar = new Cache<>();
    private final Cache<LocalDate, Schedule> timings = new Cache<>();

    UpstoxPivotHistory(UpstoxClient client, UpstoxIndices indices, UpstoxStocks stocks, UpstoxWatchlist config) {
        this.client = client;
        this.indices = indices;
        this.stocks = stocks;
        instruments = config.watchlist().stream().filter(instrument -> "NSE_INDEX".equals(instrument.segment())
                || "NSE_EQ".equals(instrument.segment())).toList();
    }

    enum Periodicity {
        DAILY(Interval.DAY), WEEKLY(Interval.WEEK), MONTHLY(Interval.MONTH);

        private final Interval interval;

        Periodicity(Interval interval) { this.interval = interval; }

        LocalDate key(LocalDate date) { return interval.align(date); }

        LocalDate next(LocalDate date) {
            return switch (this) {
                case DAILY -> date.plusDays(1);
                case WEEKLY -> date.plusWeeks(1);
                case MONTHLY -> date.plusMonths(1);
            };
        }

        LocalDate earlier(LocalDate date, int periods) {
            return switch (this) {
                case DAILY -> date.minusDays(periods);
                case WEEKLY -> date.minusWeeks(periods);
                case MONTHLY -> date.minusMonths(periods);
            };
        }
    }

    record Period(LocalDate date, LocalDate next, Bar completed) {}
    record Session(LocalDate date, long open, long close) {}
    record History(List<Period> periods, List<Session> sessions) {}
    private record SeriesKey(String instrument, Periodicity periodicity) {}

    History load(String id, Periodicity periodicity, LocalDate through) {
        var today = LocalDate.now(IST);
        if (through.isAfter(today) || through.isBefore(today.minusDays(60))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Session is outside the intraday chart window");
        }
        var instrument = instruments.stream().filter(item -> id.equals(item.index() ? item.id() : UpstoxStocks.stockId(item)))
                .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        var daily = instrument.index() ? indices.daily(id) : stocks.daily(id);
        var dailyByDate = byDate(daily, Periodicity.DAILY);
        var exceptions = indices.provider(holidayCalendar, today.getYear(), Duration.ofHours(6), Map.of(),
                () -> parseHolidays(client.marketHolidays()));

        var calendar = new HashMap<>(exceptions);
        var active = schedule(through);
        if (active != null) calendar.put(through, active);
        if (!daily.isEmpty()) {
            // The annual feed covers this year. Verify ambiguous older weekdays and observed weekend sessions.
            for (var day = through.minusDays(1); !day.isBefore(through.minusDays(42)); day = day.minusDays(1)) {
                if (calendar.containsKey(day)) continue;
                boolean weekday = day.getDayOfWeek().getValue() <= 5;
                boolean observed = dailyByDate.containsKey(day);
                boolean ambiguous = periodicity == Periodicity.DAILY && weekday && !observed
                        && (day.getYear() != today.getYear() || exceptions.isEmpty());
                if (!ambiguous && (weekday || !observed)) continue;
                var earlier = schedule(day);
                if (earlier != null) calendar.put(day, earlier);
            }
        }
        var completed = periodicity == Periodicity.DAILY ? dailyByDate
                : byDate(indices.provider(nativeBars, new SeriesKey(instrument.instrumentKey(), periodicity),
                        Duration.ofMinutes(5), List.of(), () -> client.pivotBars(instrument, periodicity.interval,
                                periodicity.earlier(periodicity.key(today), SOURCE_PERIODS + 10), today)), periodicity);
        return build(periodicity, through, today, dailyByDate, completed, calendar);
    }

    private Schedule schedule(LocalDate date) {
        return indices.provider(timings, date, Duration.ofHours(18), null,
                () -> MarketWarsSessions.fromExchange(date, client.exchangeTimings(date)));
    }

    private static Map<LocalDate, Bar> byDate(List<Bar> bars, Periodicity periodicity) {
        var result = new HashMap<LocalDate, Bar>();
        bars.forEach(bar -> result.put(periodicity.key(MarketWarsSessions.date(bar.start())), bar));
        return result;
    }

    static Map<LocalDate, Schedule> parseHolidays(JsonNode data) throws IOException {
        if (!data.isArray()) throw new IOException("Missing exchange holiday calendar");
        var calendar = new HashMap<LocalDate, Schedule>();
        for (var item : data) {
            LocalDate date;
            try { date = LocalDate.parse(item.path("date").asText()); }
            catch (DateTimeParseException invalid) { throw new IOException("Invalid exchange holiday date", invalid); }
            var open = item.path("open_exchanges");
            if (open.isArray()) {
                var special = MarketWarsSessions.fromExchange(date, open);
                if (!special.windows().isEmpty()) { calendar.put(date, special); continue; }
            }
            for (var closed : item.path("closed_exchanges")) {
                if ("NSE".equals(closed.asText())) calendar.put(date, new Schedule(date, List.of(), true));
            }
        }
        return Map.copyOf(calendar);
    }

    static History build(Periodicity periodicity, LocalDate through, LocalDate today, Map<LocalDate, Bar> daily,
                         Map<LocalDate, Bar> completed, Map<LocalDate, Schedule> calendar) {
        var periods = new ArrayList<Period>();
        var current = periodicity.key(today);
        var anchor = periodicity.key(through);
        for (int offset = 0; periods.size() < SOURCE_PERIODS && offset <= SOURCE_PERIODS * 3; offset++) {
            var date = periodicity.earlier(anchor, offset);
            var next = periodicity.next(date);
            boolean trades = date.datesUntil(next).anyMatch(day -> bounds(day, calendar, daily) != null);
            if (trades || offset == 0) periods.add(new Period(date, next, date.isBefore(current) ? completed.get(date) : null));
        }
        periods.sort(Comparator.comparing(Period::date));
        var sessions = through.minusDays(28).datesUntil(through.plusDays(1)).map(day -> bounds(day, calendar, daily))
                .filter(Objects::nonNull).toList();
        return new History(List.copyOf(periods), sessions);
    }

    private static Session bounds(LocalDate date, Map<LocalDate, Schedule> calendar, Map<LocalDate, Bar> daily) {
        var schedule = calendar.get(date);
        if (schedule != null && schedule.windows().isEmpty()) return null;
        if (schedule == null) schedule = MarketWarsSessions.fallback(date, false);
        if (!schedule.windows().isEmpty()) return new Session(date, schedule.open(), schedule.close());
        if (!daily.containsKey(date)) return null;
        // A native bar confirms that an older special session traded even if its yearly notice has rolled off.
        return new Session(date, MarketWarsSessions.at(date, LocalTime.of(9, 15)),
                MarketWarsSessions.at(date, LocalTime.of(15, 30)));
    }
}
