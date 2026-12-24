package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMarket.*;

import java.time.*;
import java.util.*;
import org.bson.Document;

final class UsMetrics {
    private UsMetrics() {}

    static Double percent(double price, Double base) {
        return base == null || base <= 0 ? null : 100 * (price - base) / base;
    }

    static Double value(Document row, String key) {
        return row.get(key) instanceof Number n && Double.isFinite(n.doubleValue()) ? n.doubleValue() : null;
    }

    static Document quote(AlpacaPrices.Snapshot s, UsMarket market, LocalDate date) {
        var row = new Document("symbol",s.symbol()).append("date",date.toString()).append("feed",s.feed())
                .append("source",s.source()).append("lastTrade",s.lastTrade() == null ? null : s.lastTrade().toString());
        var day = s.daily();
        if (day == null || !day.timestamp().atZone(NY).toLocalDate().equals(date)) {
            row.put("source","STALE");
            return row;
        }
        double price = day.close();
        if (s.lastTrade() != null && s.price() != null && s.price() > 0) {
            var session = market.session(s.lastTrade());
            var traded = s.lastTrade().atZone(NY).toLocalDate();
            if (session.equals("REGULAR") && traded.equals(date) && s.session().equals("REGULAR")) price = s.price();
            if (session.equals("PRE_MARKET") && traded.isAfter(date)) {
                row.append("pre",s.price()).append("prePct",percent(s.price(),price));
            }
            if (session.equals("AFTER_HOURS") && traded.equals(date)) {
                row.append("after",s.price()).append("afterPct",percent(s.price(),price));
            }
        }
        var prev = s.previousClose();
        return row.append("price",price).append("previous",prev)
                .append("change",prev == null || prev <= 0 ? null : price-prev).append("percent",percent(price,prev))
                .append("open",day.open()).append("high",Math.max(price,day.high())).append("low",Math.min(price,day.low()))
                .append("volume",day.volume()).append("vwap",day.vwap())
                .append("dollar",day.vwap() == null ? null : day.vwap()*day.volume())
                .append("bid",s.bid()).append("ask",s.ask()).append("spread",s.spread());
    }

    // Only split-adjusted, completed sessions strictly before the displayed session.
    static Document history(Collection<Bar> bars, LocalDate date, UsMarket market) {
        var sessions = new TreeMap<LocalDate,Bar>();
        for (Bar b : bars) {
            var d = b.timestamp().atZone(NY).toLocalDate();
            if (d.isBefore(date) && b.completed()) sessions.put(d,b);
        }
        var prior = sessions.get(market.tradingDay(date.minusDays(1)));
        var data = new Document("asOf",date.toString()).append("version",2)
                .append("priorBase",prior == null ? null : prior.close());
        var periods = Map.of("week",date.minusWeeks(1),"month",date.minusMonths(1),"quarter",date.minusMonths(3),
                "half",date.minusMonths(6),"year",date.minusYears(1),"ytd",date.withDayOfYear(1).minusDays(1));
        periods.forEach((key,d) -> {
            var bar = sessions.get(market.tradingDay(d));
            if (bar != null) data.put(key+"Base",bar.close());
        });
        var year = sessions.tailMap(date.minusWeeks(52)).values();
        if (!year.isEmpty() && sessions.firstKey().compareTo(market.tradingDay(date.minusWeeks(52))) <= 0) {
            data.put("yearHigh",year.stream().mapToDouble(Bar::high).max().orElseThrow());
            data.put("yearLow",year.stream().mapToDouble(Bar::low).min().orElseThrow());
        }
        var list = new ArrayList<>(sessions.values());
        int size = list.size();
        if (!sessions.containsKey(market.tradingDay(date.minusDays(1)))) return data;
        for (int length : List.of(20,50,200)) {
            if (size < length) continue;
            var window = list.subList(size-length,size);
            data.put("sma"+length,window.stream().mapToDouble(Bar::close).average().orElseThrow());
            if (length == 20) data.put("avg",window.stream().mapToDouble(Bar::volume).average().orElseThrow());
        }
        if (size > 14) {
            double gain = 0, loss = 0, atr = 0;
            for (int i = 1; i < size; i++) {
                var b = list.get(i);
                double last = list.get(i-1).close(), diff = b.close()-last;
                int n = Math.min(i,14);
                gain += (Math.max(diff,0)-gain)/n;
                loss += (Math.max(-diff,0)-loss)/n;
                atr += (Math.max(b.high(),last)-Math.min(b.low(),last)-atr)/n;
            }
            if (gain+loss > 0) data.put("rsi",100*gain/(gain+loss));
            data.put("atr",atr);
        }
        return data;
    }

    static void previous(Document row, Double baseline) {
        var price = value(row,"price");
        if (price == null) return;
        row.put("previous",baseline);
        row.put("change",baseline == null || baseline <= 0 ? null : price - baseline);
        row.put("percent",percent(price,baseline));
        row.put("adjustedPrevious",true);
    }

    static void enrich(Document row, Document stats) {
        if (stats != null && Objects.equals(stats.get("asOf"),row.get("date"))) {
            if (stats.containsKey("priorBase")) previous(row,value(stats,"priorBase"));
            stats.forEach((key,v) -> {
                if (!key.endsWith("Base") && !key.equals("asOf") && !key.equals("version")) row.put(key,v);
            });
            var price = value(row,"price");
            if (price != null) {
                for (var field : List.of("week","month","quarter","half","year","ytd"))
                    row.put(field,percent(price,value(stats,field+"Base")));
                row.put("fromHigh",percent(price,value(stats,"yearHigh")));
                row.put("fromLow",percent(price,value(stats,"yearLow")));
            }
            var avg = value(row,"avg");
            var volume = value(row,"volume");
            if (avg != null && avg > 0 && volume != null) row.put("rvol",volume/avg);
        }
        var eps = value(row,"eps");
        var price = value(row,"price");
        if (eps != null && eps > 0 && price != null) row.put("pe",price/eps);
    }
}
