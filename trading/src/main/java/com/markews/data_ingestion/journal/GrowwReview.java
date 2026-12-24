package com.markews.data_ingestion.journal;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;

import static com.markews.data_ingestion.journal.JournalMath.*;

final class GrowwReview {
    private GrowwReview() {}

    record Archive(Execution fill) {}
    record Execution(String id, String orderId, Instant time, String symbol, String exchange,
                     String segment, String product, String side, int quantity, String price) {}
    private record Instrument(String symbol, String exchange, String segment, String product) {}

    static void include(Map<String,List<Result>> days, List<Execution> executions,
                        List<JournalController.Trade> logged, String from, String to) {
        var groups = new LinkedHashMap<Instrument,List<Fill>>();
        executions.stream().sorted(Comparator.comparing(Execution::time).thenComparing(Execution::orderId)
                .thenComparing(Execution::id)).forEach(e -> {
            // Intraday positions cannot carry across sessions.
            String product = e.product().equals("MIS") ? "MIS:" + e.time().atZone(IST).toLocalDate() : e.product();
            var key = new Instrument(e.symbol(), e.exchange(), e.segment(), product);
            groups.computeIfAbsent(key, ignored -> new ArrayList<>()).add(new Fill(e.id(), e.time(),
                    e.side().equals("BUY") ? e.quantity() : -e.quantity(), new BigDecimal(e.price()), null, null, null));
        });
        var remaining = new ArrayList<>(logged);
        groups.forEach((key, fills) -> {
            var source = new Position(key.symbol(), "", "", null, key.exchange(), key.segment(), "GROWW", fills);
            for (var position : ExecutionMatcher.split(source)) {
                if (date(position.fills().getLast()).compareTo(from) < 0) continue;
                // Prefer a matching journal entry with user-supplied costs and stop.
                var match = remaining.stream().filter(t -> sameTrade(position, t.position())).findFirst();
                if (match.isPresent()) {
                    remaining.remove(match.get());
                    continue;
                }
                position.fills().stream().map(JournalMath::date).distinct()
                        .filter(day -> day.compareTo(from) >= 0 && day.compareTo(to) <= 0)
                        .forEach(day -> days.computeIfAbsent(day, ignored -> new ArrayList<>())
                                .add(calculate(position, null, day)));
            }
        });
    }

    private static boolean sameTrade(Position a, Position b) {
        if (!a.symbol().equalsIgnoreCase(b.symbol()) || !a.exchange().equalsIgnoreCase(b.exchange())
                || a.fills().size() != b.fills().size()) return false;
        for (int i = 0; i < a.fills().size(); i++) {
            var x = a.fills().get(i);
            var y = b.fills().get(i);
            if (x.units() != y.units() || x.price().compareTo(y.price()) != 0) return false;
            if (!x.id().equals(y.id()) && !x.time().truncatedTo(ChronoUnit.MINUTES)
                    .equals(y.time().truncatedTo(ChronoUnit.MINUTES))) return false;
        }
        return true;
    }
}
