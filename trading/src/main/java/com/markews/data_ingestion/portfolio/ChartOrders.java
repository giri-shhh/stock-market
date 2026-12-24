package com.markews.data_ingestion.portfolio;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

final class ChartOrders {
    private ChartOrders() {}

    enum Mode { READ_ONLY, PAPER, LIVE }
    enum Side {
        BUY, SELL;
        Side opposite() { return this == BUY ? SELL : BUY; }
    }
    enum Action { ENTRY, EXIT, REVERSE, STOP, TARGET, CANCEL, MODIFY }
    record Account(String account, Mode mode) {}
    record Instrument(String key, String symbol, String exchange, LocalDate expiry, BigDecimal strike, String option,
                      String underlying, String currency, BigDecimal multiplier, BigDecimal lot, BigDecimal tick, String units,
                      BigDecimal freezeQuantity) {
        boolean sameContract(Instrument other) {
            return key.equals(other.key()) && java.util.Objects.equals(expiry, other.expiry())
                    && java.util.Objects.equals(option, other.option())
                    && (strike == null ? other.strike() == null : other.strike() != null && strike.compareTo(other.strike()) == 0);
        }

        boolean eligible(Instant now) {
            return key.matches("(NSE|BSE)_(EQ|FO)\\|[A-Z0-9]+") && positive(tick) && positive(lot)
                    && positive(multiplier) && (key.contains("_EQ|") || expiry != null && option != null
                    && now.isBefore(expiry.atTime(15, 30).atZone(PortfolioData.IST).toInstant()));
        }

        void validate(String type, BigDecimal qty, BigDecimal limit, BigDecimal trigger, Side side) {
            check(positive(qty) && qty.compareTo(new BigDecimal("100000000")) <= 0 && qty.remainder(lot).signum() == 0,
                    "Invalid quantity or lot size.");
            check(!positive(freezeQuantity) || qty.compareTo(freezeQuantity) <= 0, "Quantity exceeds the exchange freeze limit.");
            check(List.of("LIMIT", "MARKET", "SL", "SL-M").contains(type), "Unsupported order type.");
            check(("LIMIT".equals(type) || "SL".equals(type)) ? price(limit) : limit == null, "Invalid limit or tick size.");
            check(type.startsWith("SL") ? price(trigger) : trigger == null, "Invalid trigger or tick size.");
            if ("SL".equals(type)) check(side == Side.BUY ? limit.compareTo(trigger) >= 0 : limit.compareTo(trigger) <= 0,
                    "Limit price is on the wrong side of the trigger.");
        }

        private boolean price(BigDecimal price) {
            return positive(price) && price.compareTo(new BigDecimal("1000000000")) <= 0 && price.remainder(tick).signum() == 0;
        }
    }

    record Position(String id, Instrument instrument, String product, Side side, BigDecimal quantity,
                    BigDecimal average, Instant time) {}
    record Order(String id, Instrument instrument, String product, Side side, String type, Action intent,
                 String status, BigDecimal quantity, BigDecimal filled, BigDecimal remaining, BigDecimal limit,
                 BigDecimal trigger, String positionId, String validity, Instant time, boolean editable, Instant lastMatch) {}
    record Execution(String id, Instrument instrument, String product, Side side, BigDecimal quantity, BigDecimal price,
                     String orderId, Instant time, BigDecimal realised) {}
    record Book(String account, Mode mode, long version, List<Position> positions, List<Order> orders,
                List<Execution> executions) {
        Book next(List<Position> positions, List<Order> orders, List<Execution> executions) {
            return new Book(account, mode, version + 1, List.copyOf(positions), List.copyOf(orders), List.copyOf(executions));
        }
    }
    record Command(UUID id, long version, Action action, String subject, Side side, String type, BigDecimal quantity,
                   BigDecimal limit, BigDecimal trigger, LocalDate expiry, boolean confirmed) {
        void validate() {
            check(confirmed && id != null && action != null && subject != null && subject.length() <= 120 && side != null
                    && type != null && positive(quantity), "Invalid or unconfirmed order command.");
        }
    }
    interface Adapter {
        Book reconcile(Book state, Instant now);
        Book execute(Book state, Command command, Instant now);
    }

    static boolean positive(BigDecimal number) {
        return number != null && number.scale() >= -12 && number.scale() <= 16 && number.precision() <= 30 && number.signum() > 0;
    }

    static void check(boolean condition, String message) {
        if (!condition) throw new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
