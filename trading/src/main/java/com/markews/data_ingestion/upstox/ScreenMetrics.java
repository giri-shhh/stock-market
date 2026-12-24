package com.markews.data_ingestion.upstox;

import java.time.Instant;
import java.time.LocalDate;
import java.util.*;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

final class ScreenMetrics {
    record Metric(String id, String label, String group, boolean numeric) {}
    static final Map<String, Metric> ALL = new LinkedHashMap<>();
    static {
        group("Valuation", "pe:P/E Ratio|pb:P/B Ratio|peg:PEG|evEbitda:EV/EBITDA|ps:Price to sales|yield:Dividend yield %");
        group("Growth", "revenue:Revenue Growth YoY %|profit:Profit Growth YoY %|eps:EPS Growth YoY %|salesQ:Quarterly sales QoQ %|profitQ:Quarterly profit QoQ %|cagr3:Revenue CAGR 3Y %|cagr5:Revenue CAGR 5Y %");
        group("Profitability", "roce:ROCE %|roe:ROE %|roa:ROA %|operating:Operating margin %|net:Net profit margin %|ebitda:EBITDA margin %");
        group("Financial health", "de:Debt to equity|coverage:Interest coverage|current:Current ratio|fcf:Free cash flow ₹ Cr|ocf:Operating cash flow ₹ Cr");
        group("Technicals", "rsi:RSI (14)|macd:MACD|adx:ADX (14)|atr:ATR (14)|vwap:VWAP ₹|dma20:20 DMA|dma50:50 DMA|dma100:100 DMA|dma200:200 DMA|high:Distance to 52W high %|low:Distance to 52W low %|relative:Relative volume|bollinger:Bollinger %B");
        group("Performance", "changePct:Day change %|week:1W return %|month:1M return %|quarter:3M return %|half:6M return %|year:1Y return %|three:3Y return %|five:5Y return %|volatility:20D volatility %|beta:Beta");
        group("Ownership", "promoter:Promoter holding %|pledge:Promoter pledge %|fii:FII holding %|dii:DII holding %|institutional:Institutional change (pp)");
        group("Other", "marketCap:Market cap ₹ Cr|price:Price ₹|volume:Volume|change:Day change ₹");
        for (var name : List.of("symbol", "company", "sector", "industry", "exchange", "derivatives")) {
            ALL.put(name, new Metric(name, name.equals("derivatives") ? "F&O" :
                    Character.toUpperCase(name.charAt(0)) + name.substring(1), "Other", false));
        }
    }

    private static void group(String group, String items) {
        for (var item : items.split("[|]")) {
            var parts = item.split(":");
            ALL.put(parts[0], new Metric(parts[0], parts[1], group, true));
        }
    }

    static Map<String, Double> fundamentals(List<UpstoxStocks.Metric> ratios, List<UpstoxStocks.Quarter> reports) {
        var metrics = new HashMap<String, Double>();
        for (var ratio : ratios) {
            var key = switch (ratio.label().toLowerCase(Locale.ROOT).replace(" ", "")) {
                case "p/e" -> "pe";
                case "p/b", "p/bratio" -> "pb";
                case "peg", "roe", "roce", "roa", "beta" -> ratio.label().toLowerCase(Locale.ROOT);
                case "ev/ebitda" -> "evEbitda";
                case "p/s" -> "ps";
                case "dividendyield" -> "yield";
                case "debt/equity" -> "de";
                case "currentratio" -> "current";
                case "interestcoverage" -> "coverage";
                case "operatingmargin" -> "operating";
                case "netprofitmargin" -> "net";
                case "ebitdamargin" -> "ebitda";
                case "revenuegrowth(yoy)" -> "revenue";
                case "epsgrowth(yoy)" -> "eps";
                default -> null;
            };
            if (key != null) {
                double value = Double.parseDouble(ratio.value().replace("%", ""));
                if (Double.isFinite(value)) metrics.put(key, value);
            }
        }
        if (!reports.isEmpty()) {
            var latest = reports.getFirst();
            var quarters = new HashMap<java.time.YearMonth, Double>();
            reports.forEach(r -> quarters.put(java.time.YearMonth.from(r.periodEnd()), r.revenue().doubleValue()));
            var end = java.time.YearMonth.from(latest.periodEnd());
            double current = trailing(quarters, end);
            for (int years : List.of(3, 5)) {
                double prior = trailing(quarters, end.minusYears(years));
                if (current > 0 && prior > 0) metrics.put("cagr" + years, 100 * (Math.pow(current / prior, 1.0 / years) - 1));
            }
            for (var past : reports) {
                long months = java.time.temporal.ChronoUnit.MONTHS.between(past.periodEnd().withDayOfMonth(1),
                        latest.periodEnd().withDayOfMonth(1));
                if (months != 3 && months != 12) continue;
                growth(metrics, months == 3 ? "salesQ" : "revenue", latest.revenue(), past.revenue());
                growth(metrics, months == 3 ? "profitQ" : "profit", latest.netProfit(), past.netProfit());
            }
        }
        return metrics;
    }

    private static double trailing(Map<java.time.YearMonth, Double> quarters, java.time.YearMonth end) {
        double sum = 0;
        for (int i = 0; i < 4; i++) sum += quarters.getOrDefault(end.minusMonths(i * 3L), Double.NaN);
        return sum;
    }

    private static void growth(Map<String, Double> result, String key, Number now, Number before) {
        if (before.doubleValue() > 0) result.put(key, (now.doubleValue() / before.doubleValue() - 1) * 100);
    }

    record Day(LocalDate date, double high, double low, double close) {
        static Day fromBar(UpstoxMarketState.Bar bar) {
            return new Day(sessionDate(Instant.ofEpochMilli(bar.start())), bar.high().doubleValue(),
                    bar.low().doubleValue(), bar.close().doubleValue());
        }
    }

    static Map<String, Double> technicals(List<Day> days) {
        var result = new HashMap<String, Double>();
        int n = days.size();
        if (n < 2) return result;
        double last = days.getLast().close();
        for (int period : List.of(20, 50, 100, 200)) {
            if (n < period) break;
            var window = days.subList(n - period, n);
            double mean = window.stream().mapToDouble(Day::close).average().orElseThrow();
            result.put("dma" + period, mean);
            if (period == 20) {
                double sd = Math.sqrt(window.stream().mapToDouble(d -> Math.pow(d.close() - mean, 2)).sum() / period);
                if (sd > 0) result.put("bollinger", 50 + 25 * (last - mean) / sd);
            }
        }
        if (n >= 26) result.put("macd", ema(days, 12) - ema(days, 26));
        var date = days.getLast().date();
        var dates = Map.of("week", date.minusWeeks(1), "month", date.minusMonths(1),
                "quarter", date.minusMonths(3), "half", date.minusMonths(6), "year", date.minusYears(1),
                "three", date.minusYears(3), "five", date.minusYears(5));
        dates.forEach((key, target) -> {
            for (int i = n - 2; i >= 0; i--) {
                var d = days.get(i);
                if (d.date().isAfter(target)) continue;
                if (!d.date().isBefore(target.minusDays(7))) growth(result, key, last, d.close());
                break;
            }
        });
        double gain = 0, loss = 0, tr = 0, plus = 0, minus = 0, adx = 0, sum = 0, squares = 0;
        for (int i = 1; i < n; i++) {
            var a = days.get(i - 1);
            var b = days.get(i);
            double delta = b.close() - a.close(), up = b.high() - a.high(), down = a.low() - b.low();
            double weight = i <= 14 ? 1 : 13.0 / 14;
            gain = gain * weight + Math.max(0, delta);
            loss = loss * weight + Math.max(0, -delta);
            tr = tr * weight + Math.max(b.high(), a.close()) - Math.min(b.low(), a.close());
            plus = plus * weight + (up > down ? Math.max(0, up) : 0);
            minus = minus * weight + (down > up ? Math.max(0, down) : 0);
            if (i >= 14) {
                double dx = plus + minus == 0 ? 0 : 100 * Math.abs(plus - minus) / (plus + minus);
                adx = (i <= 27 ? adx : adx * weight) + dx / 14;
            }
            if (i >= n - 20) {
                double r = Math.log(b.close() / a.close());
                sum += r;
                squares += r * r;
            }
        }
        if (n >= 15) {
            if (gain + loss > 0) result.put("rsi", gain / (gain + loss) * 100);
            result.put("atr", tr / 14);
        }
        if (n >= 28) result.put("adx", adx);
        if (n >= 21) result.put("volatility", 100 * Math.sqrt(Math.max(0, squares - sum * sum / 20) * 252 / 19));
        result.values().removeIf(value -> !Double.isFinite(value));
        return result;
    }

    private static double ema(List<Day> days, int period) {
        double value = days.subList(0, period).stream().mapToDouble(Day::close).average().orElseThrow();
        for (int i = period; i < days.size(); i++) value += (days.get(i).close() - value) * 2 / (period + 1);
        return value;
    }

    static void scores(List<Map<String, Object>> rows) {
        var sectors = new HashMap<String, List<Map<String, Object>>>();
        for (var row : rows) {
            if (row.get("sector") instanceof String sector && !sector.isBlank() && !sector.equals("Unclassified"))
                sectors.computeIfAbsent(sector, ignored -> new ArrayList<>()).add(row);
        }
        var factors = Map.of("valuationScore", "pe", "qualityScore", "roe", "growthScore", "revenue", "momentumScore", "month");
        sectors.values().forEach(peers -> factors.forEach((score, metric) -> {
            var sorted = peers.stream().filter(row -> row.get(metric) instanceof Number n &&
                    (!metric.equals("pe") || n.doubleValue() > 0))
                    .sorted(Comparator.comparingDouble(row -> ((Number) row.get(metric)).doubleValue())).toList();
            if (sorted.size() < 6) return;
            for (int i = 0; i < sorted.size();) {
                int end = i + 1;
                while (end < sorted.size() && sorted.get(i).get(metric).equals(sorted.get(end).get(metric))) end++;
                double rank = 50.0 * (i + end - 1) / (sorted.size() - 1);
                for (; i < end; i++) sorted.get(i).put(score, Math.round(metric.equals("pe") ? 100 - rank : rank));
            }
        }));
    }
}
