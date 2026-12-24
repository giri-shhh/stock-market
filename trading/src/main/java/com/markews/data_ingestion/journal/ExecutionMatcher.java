package com.markews.data_ingestion.journal;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.List;
import static com.markews.data_ingestion.journal.JournalMath.*;

final class ExecutionMatcher {
    private ExecutionMatcher() {}

    // Each source group represents one instrument in one account, in execution order.
    static List<Position> split(Position source) {
        var result = new ArrayList<Position>();
        var current = new ArrayList<Fill>();
        int balance = 0;
        for (var fill : source.fills()) {
            int next = Math.addExact(balance, fill.units());
            if (balance != 0 && next != 0 && Integer.signum(balance) != Integer.signum(next)) {
                var closing = portion(fill, -balance);
                current.add(closing);
                result.add(position(source, current));
                current = new ArrayList<>();
                // The suffix is reserved for the opening side of the same broker execution.
                current.add(new Fill(fill.id() + "~open", fill.time(), next, fill.price(),
                        remainder(fill.brokerage(), closing.brokerage()), remainder(fill.taxes(), closing.taxes()),
                        remainder(fill.other(), closing.other())));
            } else {
                current.add(fill);
                if (next == 0) {
                    result.add(position(source, current));
                    current = new ArrayList<>();
                }
            }
            balance = next;
        }
        if (!current.isEmpty()) result.add(position(source, current));
        return result;
    }

    private static Position position(Position p, List<Fill> fills) {
        return new Position(p.symbol(), p.key(), p.underlying(), p.expiry(), p.exchange(), p.segment(), p.broker(), fills);
    }

    private static BigDecimal remainder(BigDecimal value, BigDecimal used) {
        return value == null ? null : value.subtract(used);
    }

    private static BigDecimal allocate(BigDecimal value, int units, int total) {
        return value == null ? null : value.multiply(BigDecimal.valueOf(units))
                .divide(BigDecimal.valueOf(total), 8, RoundingMode.HALF_UP);
    }

    private static Fill portion(Fill f, int units) {
        return new Fill(f.id(), f.time(), units, f.price(), allocate(f.brokerage(), units, f.units()),
                allocate(f.taxes(), units, f.units()), allocate(f.other(), units, f.units()));
    }
}
