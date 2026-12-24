package com.markews.data_ingestion.journal;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.*;
import java.util.*;
import java.util.function.Function;

import static java.math.BigDecimal.ZERO;
import static java.math.BigDecimal.valueOf;

final class JournalMath {
    static final ZoneId IST = ZoneId.of("Asia/Kolkata");

    record Fill(String id, Instant time, int units, BigDecimal price, BigDecimal brokerage, BigDecimal taxes,
                BigDecimal other) {
        BigDecimal fees() {
            return brokerage == null || taxes == null || other == null ? null : brokerage.add(taxes).add(other);
        }
    }
    record Position(String symbol, String key, String underlying, LocalDate expiry, String exchange,
                    String segment, String broker, List<Fill> fills) {}
    record Result(String date, int quantity, int closed, BigDecimal entry, BigDecimal exit,
                  BigDecimal gross, BigDecimal brokerage, BigDecimal taxesAndOther, BigDecimal charges, BigDecimal net, BigDecimal risk, BigDecimal r,
                  BigDecimal turnover, long minutes, boolean complete) {}

    static BigDecimal divide(BigDecimal a, BigDecimal b) {
        return b.signum() == 0 ? null : a.divide(b, 10, RoundingMode.HALF_UP).stripTrailingZeros();
    }

    // FIFO, signed underlying units. Allocate entry costs only as those units close.
    static Result calculate(Position p, BigDecimal stop, String day) {
        var fills = p.fills();
        int direction = Integer.signum(fills.getFirst().units());
        BigDecimal brokerage = ZERO;
        int entered = 0, closed = 0, matched = 0;
        BigDecimal buy = ZERO, sell = ZERO, gross = ZERO, costs = ZERO, turnover = ZERO, risk = ZERO;
        boolean known = true;
        var lots = new ArrayDeque<Fill>();
        for (var f : fills) {
            int count = Math.abs(f.units());
            var amount = f.price().multiply(valueOf(count));
            boolean include = day == null || date(f).equals(day);
            if (include) turnover = turnover.add(amount);
            if (Integer.signum(f.units()) == direction) {
                entered = Math.addExact(entered, count);
                buy = buy.add(amount);
                lots.add(f);
                if (stop != null) risk = risk.add(f.price().subtract(stop).abs().multiply(valueOf(count)));
                continue;
            }
            closed = Math.addExact(closed, count);
            sell = sell.add(amount);
            if (include) {
                matched += count;
                if (f.fees() == null) known = false;
                else { costs = costs.add(f.fees()); brokerage = brokerage.add(f.brokerage()); }
            }
            while (count > 0) {
                var lot = lots.removeFirst();
                int available = Math.abs(lot.units());
                int n = Math.min(count, available);
                var fee = lot.fees() == null ? null : divide(lot.fees().multiply(valueOf(n)), valueOf(available));
                var broker = fee == null ? ZERO : divide(lot.brokerage().multiply(valueOf(n)), valueOf(available));
                if (include) {
                    brokerage = brokerage.add(broker);
                    gross = gross.add(f.price().subtract(lot.price()).multiply(valueOf(direction * n)));
                    if (fee == null) known = false;
                    else costs = costs.add(fee);
                }
                if (available > n) lots.addFirst(new Fill(lot.id(), lot.time(), direction * (available - n),
                        lot.price(), fee == null ? null : lot.brokerage().subtract(broker),
                        fee == null ? null : lot.fees().subtract(fee).subtract(lot.brokerage().subtract(broker)), ZERO));
                count -= n;
            }
        }
        var net = known && matched > 0 ? gross.subtract(costs) : null;
        return new Result(day == null ? date(fills.getLast()) : day, entered, matched,
                divide(buy, valueOf(entered)), divide(sell, valueOf(closed)), gross, known ? brokerage : null, known ? costs.subtract(brokerage) : null, known ? costs : null, net,
                stop == null ? null : risk, net == null ? null : divide(net, risk), turnover,
                Duration.between(fills.getFirst().time(), fills.getLast().time()).toMinutes(), closed == entered && (day == null || date(fills.getLast()).equals(day)));
    }

    static String date(Fill fill) { return fill.time().atZone(IST).toLocalDate().toString(); }

    static BigDecimal sum(List<Result> rows, Function<Result, BigDecimal> field) {
        return rows.stream().map(field).filter(Objects::nonNull).reduce(ZERO, BigDecimal::add);
    }

    static Map<String, Object> summary(List<Result> rows) {
        return summary(rows, false);
    }

    static Map<String, Object> summary(List<Result> rows, boolean allowGross) {
        var out = new LinkedHashMap<String, Object>();
        var settled = rows.stream().filter(r -> r.closed > 0).toList();
        boolean known = settled.stream().allMatch(r -> r.net != null);
        boolean beforeFees = allowGross && !known;
        Function<Result,BigDecimal> pnl = beforeFees ? Result::gross : Result::net;
        var rated = settled.stream().filter(r -> pnl.apply(r) != null && r.complete).toList();
        var wins = rated.stream().filter(r -> pnl.apply(r).signum() > 0).toList();
        var losses = rated.stream().filter(r -> pnl.apply(r).signum() < 0).toList();
        var gain = sum(wins, pnl);
        var loss = sum(losses, pnl);
        if (beforeFees) out.put("beforeFees", 1);
        var multiples = settled.stream().filter(r -> r.r != null).toList();
        out.put("count", rows.size());
        out.put("wins", wins.size());
        out.put("losses", losses.size());
        out.put("flat", rated.size() - wins.size() - losses.size());
        out.put("gross", sum(rows, Result::gross));
        out.put("brokerage", known ? sum(rows, Result::brokerage) : null);
        out.put("taxesAndOther", known ? sum(rows, Result::taxesAndOther) : null);
        out.put("charges", known ? sum(rows, Result::charges) : null);
        out.put("net", known ? sum(rows, Result::net) : null);
        out.put("turnover", sum(rows, Result::turnover));
        out.put("r", multiples.isEmpty() ? null : sum(multiples, Result::r));
        out.put("missingR", settled.size() - multiples.size());
        out.put("averageR", divide(sum(multiples, Result::r), valueOf(multiples.size())));
        out.put("winRate", divide(valueOf(100L * wins.size()), valueOf(rated.size())));
        out.put("profitFactor", divide(gain, loss.abs()));
        out.put("expectancy", divide(gain.add(loss), valueOf(rated.size())));
        out.put("averageWin", divide(gain, valueOf(wins.size())));
        out.put("averageLoss", divide(loss, valueOf(losses.size())));
        out.put("largestWin", wins.stream().map(pnl).max(BigDecimal::compareTo).orElse(null));
        out.put("largestLoss", losses.stream().map(pnl).min(BigDecimal::compareTo).orElse(null));
        out.put("meanMinutes", rated.stream().mapToLong(Result::minutes).average().orElse(0));
        var equity = ZERO;
        var peak = ZERO;
        var drawdown = ZERO;
        int w = 0, l = 0, best = 0, worst = 0;
        for (var row : settled) {
            if (row.net == null) continue;
            equity = equity.add(row.net);
            peak = peak.max(equity);
            drawdown = drawdown.max(peak.subtract(equity));
            if (!row.complete) continue;
            w = row.net.signum() > 0 ? w + 1 : 0;
            l = row.net.signum() < 0 ? l + 1 : 0;
            best = Math.max(best, w);
            worst = Math.max(worst, l);
        }
        out.put("maxDrawdown", known ? drawdown : null);
        out.put("winningStreak", best);
        out.put("losingStreak", worst);
        return out;
    }
}
