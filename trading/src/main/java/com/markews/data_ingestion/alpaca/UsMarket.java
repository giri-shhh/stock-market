package com.markews.data_ingestion.alpaca;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;
import java.time.*;
import java.time.temporal.TemporalAdjusters;
import java.util.*;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

@Component
class UsMarket {
    static final ZoneId NY = ZoneId.of("America/New_York");
    static final Map<String,Integer> MINUTES = Map.ofEntries(Map.entry("1m",1), Map.entry("3m",3),
            Map.entry("5m",5), Map.entry("10m",10), Map.entry("15m",15), Map.entry("30m",30),
            Map.entry("1h",60), Map.entry("2h",120), Map.entry("4h",240),
            Map.entry("1D",1440), Map.entry("1W",10080), Map.entry("1M",43200));
    private volatile Map<LocalDate,Integer> days = Map.of();

    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        metrics.session(MarketMetrics.Session.US,
                () -> "REGULAR".equals(session(Instant.now())) ? 1 : 0);
    }

    void calendar(JsonNode rows, LocalDate start, LocalDate end) {
        if (!rows.isArray() || rows.isEmpty()) return;
        Map<LocalDate,Integer> result = new HashMap<>();
        start.datesUntil(end.plusDays(1)).forEach(d -> result.put(d,0));
        for (var row : rows) result.put(LocalDate.parse(row.path("date").asString()),
                LocalTime.parse(row.path("close").asString()).toSecondOfDay()/60);
        days = Map.copyOf(result);
    }

    int close(LocalDate date) {
        return days.getOrDefault(date, date.getDayOfWeek().getValue() > 5 ? 0 : 960);
    }

    String session(Instant instant) {
        var time = instant.atZone(NY);
        int minute = time.getHour()*60 + time.getMinute();
        if (time.getDayOfWeek().getValue() > 5) return "CLOSED";
        int close = close(time.toLocalDate());
        if (close == 0) return "HOLIDAY";
        if (minute < 240 || minute >= 1200) return "CLOSED";
        if (minute < 570) return "PRE_MARKET";
        return minute < close ? "REGULAR" : "AFTER_HOURS";
    }

    LocalDate tradingDay(LocalDate date) {
        while (close(date) == 0) date = date.minusDays(1);
        return date;
    }

    LocalDate regularDate(Instant now) {
        var local = now.atZone(NY);
        return tradingDay(local.toLocalTime().isBefore(LocalTime.of(9,30))
                ? local.toLocalDate().minusDays(1) : local.toLocalDate());
    }

    Map<String,Object> clock(Instant now) {
        var today = now.atZone(NY).toLocalDate();
        var result = new LinkedHashMap<String,Object>();
        result.put("session", session(now));
        result.put("exchangeTimezone", NY.getId());
        result.put("closeMinute", close(today));
        var sessionDate = regularDate(now);
        result.put("date", sessionDate.toString());
        result.put("regularClose",sessionDate.atStartOfDay(NY).plusMinutes(close(sessionDate)).toInstant());
        result.put("calendar", days.containsKey(today));
        result.put("now", now);
        result.put("nextMidnight",today.plusDays(1).atStartOfDay(NY).toInstant());
        for (int i = 0; i <= 15; i++) {
            var date = today.plusDays(i);
            if (close(date) == 0) continue;
            var open = date.atTime(9,30).atZone(NY).toInstant();
            var end = date.atStartOfDay(NY).plusMinutes(close(date)).toInstant();
            if (open.isAfter(now)) result.putIfAbsent("nextOpen", open);
            if (end.isAfter(now)) result.putIfAbsent("nextClose", end);
        }
        return result;
    }

    static String base(String interval) {
        int minutes = MINUTES.get(interval);
        return minutes >= 1440 ? "1D" : minutes < 5 ? "1m" : "5m";
    }

    Instant bucket(Instant at, String interval) {
        var day = at.atZone(NY).toLocalDate();
        int minutes = MINUTES.get(interval);
        if (minutes >= 1440) {
            if (interval.equals("1W")) day = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            if (interval.equals("1M")) day = day.withDayOfMonth(1);
            return day.atStartOfDay(NY).toInstant();
        }
        int offset = switch (session(at)) {
            case "PRE_MARKET" -> 240;
            case "REGULAR" -> 570;
            case "AFTER_HOURS" -> close(day);
            default -> 0;
        };
        var anchor = day.atStartOfDay(NY).plusMinutes(offset).toInstant();
        return anchor.plusSeconds(Math.floorDiv(at.getEpochSecond()-anchor.getEpochSecond(),60L*minutes)*60L*minutes);
    }

    record Bar(Instant timestamp, double open, double high, double low, double close, long volume,
            Double vwap, long tradeCount, boolean completed) {
        static Bar parse(JsonNode n) {
            var bar = new Bar(Instant.parse(n.path("t").asString()), n.path("o").asDouble(), n.path("h").asDouble(),
                    n.path("l").asDouble(), n.path("c").asDouble(), n.path("v").asLong(),
                    n.path("vw").isNumber() ? n.path("vw").asDouble() : null, n.path("n").asLong(), true);
            if (bar.low <= 0 || bar.high < bar.low || bar.open <= 0 || bar.close <= 0 || bar.volume < 0)
                throw new IllegalArgumentException();
            return bar;
        }

        Bar merge(Bar b) {
            long total = volume + b.volume;
            Double weighted = total > 0 && vwap != null && b.vwap != null
                    ? (vwap*volume + b.vwap*b.volume)/total : null;
            return new Bar(timestamp,open,Math.max(high,b.high),Math.min(low,b.low),b.close,total,weighted,
                    tradeCount + b.tradeCount,completed && b.completed);
        }
    }

    record Candle(long start, String session, double open, double high, double low, double close, long volume,
            Double vwap, long tradeCount, boolean completed, boolean provisional, long marketSessionOpen) {}

    List<Candle> aggregate(Collection<Bar> input, String interval, boolean extended) {
        var groups = new TreeMap<Instant,Bar>();
        for (Bar b : input) {
            if (MINUTES.get(interval) < 1440 && !extended && !"REGULAR".equals(session(b.timestamp))) continue;
            var start = bucket(b.timestamp, interval);
            groups.merge(start,b,Bar::merge);
        }
        return groups.entrySet().stream().map(e -> {
            var b = e.getValue();
            var day = b.timestamp.atZone(NY).toLocalDate();
            return new Candle(e.getKey().toEpochMilli(),day.toString(),b.open,b.high,b.low,b.close,b.volume,
                    b.vwap,b.tradeCount,b.completed,!b.completed,day.atTime(9,30).atZone(NY).toInstant().toEpochMilli());
        }).toList();
    }
}
