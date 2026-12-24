package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;

import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import tools.jackson.databind.JsonNode;

final class MarketWarsSessions {
    enum Phase { LOADING, PRE_OPEN, LIVE, PAUSED, AWAITING_CLOSE, CLOSED, HOLIDAY }

    record Window(long start, long end) {
        boolean contains(long time) { return time >= start && time < end; }
    }

    record Schedule(LocalDate date, List<Window> windows, boolean holiday) {
        long open() { return windows.isEmpty() ? 0 : windows.getFirst().start(); }
        long close() { return windows.isEmpty() ? 0 : windows.getLast().end(); }
        boolean tradesAt(long time) { return windows.stream().anyMatch(window -> window.contains(time)); }

        Phase phase(long time, boolean officialClose, UpstoxMarketState.Market market) {
            if (windows.isEmpty()) return holiday ? Phase.HOLIDAY : Phase.CLOSED;
            if (time < open()) return Phase.PRE_OPEN;
            if (time >= close()) return officialClose ? Phase.CLOSED : Phase.AWAITING_CLOSE;
            return tradesAt(time) && market != UpstoxMarketState.Market.PRE_OPEN
                    && market != UpstoxMarketState.Market.CLOSED ? Phase.LIVE : Phase.PAUSED;
        }
    }

    static Schedule fromExchange(LocalDate date, JsonNode data) throws IOException {
        if (!data.isArray()) throw new IOException("Missing exchange timings");
        var windows = new ArrayList<Window>();
        for (var row : data) {
            if (!"NSE".equals(row.path("exchange").asText())) continue;
            var start = UpstoxClient.time(row.path("start_time"));
            var end = UpstoxClient.time(row.path("end_time"));
            if (start == null || end == null || !end.isAfter(start)
                    || !start.atZone(IST).toLocalDate().equals(date) || !end.atZone(IST).toLocalDate().equals(date)) {
                throw new IOException("Invalid NSE session");
            }
            windows.add(new Window(start.toEpochMilli(), end.toEpochMilli()));
        }
        windows.sort(Comparator.comparingLong(Window::start));
        return new Schedule(date, List.copyOf(windows), windows.isEmpty() && weekday(date));
    }

    static Schedule fallback(LocalDate date, boolean holiday) {
        return new Schedule(date, holiday || !weekday(date) ? List.of() : List.of(new Window(
                at(date, LocalTime.of(9, 15)), at(date, LocalTime.of(15, 30)))), holiday);
    }

    static long at(LocalDate date, LocalTime time) {
        return date.atTime(time).atZone(IST).toInstant().toEpochMilli();
    }

    static LocalDate date(long time) { return Instant.ofEpochMilli(time).atZone(IST).toLocalDate(); }
    private static boolean weekday(LocalDate date) { return date.getDayOfWeek().getValue() <= 5; }
}
