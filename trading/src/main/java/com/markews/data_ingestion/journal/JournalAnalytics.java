package com.markews.data_ingestion.journal;

import java.util.*;
import java.math.BigDecimal;
import static com.markews.data_ingestion.journal.JournalMath.*;
import static com.markews.data_ingestion.journal.JournalController.*;

final class JournalAnalytics {
    static Map<String,Object> report(List<Trade> trades, String from, String to, List<JournalStore.Row> reviews) {
        var groups = new LinkedHashMap<String, Map<String,List<Result>>>();
        var rows = new ArrayList<Result>();
        var positions = new ArrayList<Result>();
        for (var t : trades) {
            var p = t.position();
            var first = p.fills().getFirst();
            var entry = first.time().atZone(IST);
            var dates = p.fills().stream().map(JournalMath::date).distinct()
                    .filter(d -> d.compareTo(from)>=0 && d.compareTo(to)<=0).toList();
            if (dates.contains(t.result().date())) positions.add(t.result());
            for (var day : dates) {
                var r = calculate(p, level(t.fields(),"stop"), day);
                if (r.closed()==0 && dates.size()>1) continue;
                rows.add(r);
                var keys = new LinkedHashMap<String,String>();
                keys.put("Daily P&L", day);
                keys.put("Weekday", entry.getDayOfWeek().name());
                keys.put("Entry hour", entry.getHour()+":00");
                keys.put("Strategy", t.fields().getOrDefault("strategy",""));
                keys.put("Instrument", p.symbol());
                keys.put("Direction", first.units()>0 ? "Long" : "Short");
                keys.put("Option", p.symbol().endsWith("CE") ? "Call" : p.symbol().endsWith("PE") ? "Put" : "Other");
                keys.put("Holding time", r.minutes()<15 ? "<15m" : r.minutes()<60 ? "15–59m" : "1h+");
                keys.put("Realized R", r.r()==null ? "Unknown" : r.r().setScale(0, java.math.RoundingMode.FLOOR)+"R");
                var mistakes = t.fields().getOrDefault("mistakes","").split(",");
                keys.forEach((group,key) -> add(groups, group, key, r));
                for (var mistake : mistakes) if (!mistake.isBlank()) add(groups,"Mistakes",mistake.trim(),r);
            }
        }
        rows.sort(Comparator.comparing(Result::date));
        var charts = new LinkedHashMap<String,Object>();
        groups.forEach((title,buckets) -> {
            var chart = new TreeMap<String,Object>();
            buckets.forEach((key,values) -> chart.put(key, summary(values)));
            charts.put(title,chart);
        });
        var curve = new TreeMap<String,Object>();
        var drawdown = new TreeMap<String,Object>();
        BigDecimal equity = BigDecimal.ZERO, peak = BigDecimal.ZERO;
        for (var r : rows) {
            if (r.closed()>0 && r.net()==null) break;
            if (r.net()!=null) equity = equity.add(r.net());
            peak = peak.max(equity);
            curve.put(r.date(), Map.of("net", equity));
            drawdown.put(r.date(), Map.of("net", equity.subtract(peak)));
        }
        charts.put("Cumulative P&L", curve);
        charts.put("Drawdown", drawdown);
        var discipline = new TreeMap<String,Object>();
        for (var review : reviews) {
            var items = review.fields().getOrDefault("items", "").lines().filter(v -> !v.isBlank()).distinct().toList();
            long done = review.fields().getOrDefault("checked", "").lines().distinct().filter(items::contains).count();
            if (!items.isEmpty()) discipline.put(review.key(), Map.of("net", divide(BigDecimal.valueOf(done * 100), BigDecimal.valueOf(items.size()))));
        }
        if (!discipline.isEmpty()) charts.put("Discipline %", discipline);
        var totals = summary(positions);
        var daily = summary(rows);
        for (String key : List.of("gross","net","charges","brokerage","taxesAndOther","r","maxDrawdown"))
            totals.put(key,daily.get(key));
        totals.put("count", trades.size());
        return Map.of("summary",totals,"charts",charts);
    }

    static void add(Map<String, Map<String,List<Result>>> groups, String group, String key, Result r) {
        groups.computeIfAbsent(group, k -> new TreeMap<>()).computeIfAbsent(key.isBlank() ? "Unassigned" : key,
                k -> new ArrayList<>()).add(r);
    }
}
