package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;
import static com.markews.data_ingestion.portfolio.ChartOrders.Action.*;
import static com.markews.data_ingestion.portfolio.PortfolioData.IST;
import static java.math.BigDecimal.ZERO;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.stereotype.Component;

@Component
class PaperOrderAdapter implements Adapter {
    private final OrderMarket market;
    PaperOrderAdapter(OrderMarket market) { this.market = market; }

    private static boolean fresh(PortfolioData.Quote quote, Instant now) {
        return quote != null && positive(quote.value()) && !Boolean.TRUE.equals(quote.stale()) && quote.at() != null
                && quote.at().isAfter(now.minusSeconds(90)) && !quote.at().isAfter(now.plusSeconds(5));
    }

    @Override
    public Book execute(Book book, Command c, Instant now) {
        var state = new State(book);
        if (c.action() == CANCEL || c.action() == MODIFY) {
            var old = state.orders.stream().filter(o -> o.id().equals(c.subject())).findFirst().orElse(null);
            check(old != null && old.editable(), "Order is no longer open.");
            state.orders.remove(old);
            if (c.action() == CANCEL) return state.save(book);
            check(old.side() == c.side() && old.type().equals(c.type()) && old.remaining().compareTo(c.quantity()) == 0
                    && !old.status().equals("TRIGGERED"), "Order changed or already triggered.");
            state.place(old.id(), old.instrument(), old.intent(), old.positionId(), c, old.filled(), now);
        } else if (c.action() == ENTRY) {
            var instrument = market.instrument(c.subject());
            check(state.positions.stream().noneMatch(p -> p.instrument().sameContract(instrument) && p.side() != c.side()),
                    "Use Exit or Reverse for an opposite position.");
            check(state.orders.stream().noneMatch(o -> o.instrument().sameContract(instrument) && o.intent() == ENTRY && o.side() != c.side()),
                    "Cancel opposing entries first.");
            state.place(c.id().toString(), instrument, ENTRY, null, c, ZERO, now);
        } else {
            var p = state.positions.stream().filter(item -> item.id().equals(c.subject())).findFirst().orElse(null);
            check(p != null && c.side() == p.side().opposite(), "Position has changed.");
            var reserved = state.orders.stream().filter(o -> p.id().equals(o.positionId()) && o.intent() == c.action())
                    .map(Order::remaining).reduce(ZERO, BigDecimal::add);
            check(c.action() == REVERSE || reserved.add(c.quantity()).compareTo(p.quantity()) <= 0, "Insufficient open units.");
            check(switch (c.action()) {
                case TARGET -> c.type().equals("LIMIT");
                case STOP -> c.type().startsWith("SL");
                case EXIT -> Set.of("MARKET", "LIMIT").contains(c.type());
                case REVERSE -> c.type().equals("MARKET") && state.orders.stream().noneMatch(o ->
                        o.instrument().sameContract(p.instrument()) && o.intent() == ENTRY);
                default -> false;
            }, "Unsupported action or unmanaged entries remain.");
            state.place(c.id().toString(), p.instrument(), c.action(), p.id(), c, ZERO, now);
        }
        return state.save(book);
    }

    @Override
    public Book reconcile(Book book, Instant now) {
        if (book.orders().isEmpty()) return book;
        var state = new State(book);
        state.orders.removeIf(o -> !o.instrument().eligible(now) || !o.time().atZone(IST).toLocalDate().equals(now.atZone(IST).toLocalDate())
                || !now.isBefore(now.atZone(IST).toLocalDate().atTime(15, 30).atZone(IST).toInstant()));
        var keys = state.orders.stream().map(o -> o.instrument().key()).collect(Collectors.toSet());
        if (!keys.isEmpty()) {
            var quotes = market.quotes(keys);
            for (var original : book.orders()) {
                var o = state.orders.stream().filter(item -> item.id().equals(original.id())).findFirst().orElse(null);
                if (o == null) continue;
                var quote = quotes.get(o.instrument().key());
                if (fresh(quote, now) && quote.at().isAfter(o.lastMatch() == null ? o.time() : o.lastMatch()))
                    state.match(o, quote, now);
            }
        }
        return state.orders.equals(book.orders()) ? book : state.save(book);
    }

    private final class State {
        final List<Position> positions;
        final List<Order> orders;
        final List<Execution> executions;

        State(Book book) {
            positions = new ArrayList<>(book.positions());
            orders = new ArrayList<>(book.orders());
            executions = new ArrayList<>(book.executions());
        }

        Book save(Book book) {
            return book.next(positions, orders, executions.subList(Math.max(0, executions.size() - 1500), executions.size()));
        }

        void place(String id, Instrument i, Action intent, String parent, Command c, BigDecimal filled, Instant now) {
            check(intent != ENTRY || orders.size() < 90 && positions.size() < 400, "Paper entry capacity reached.");
            check(orders.size() < 100 || c.type().equals("MARKET"), "Too many resting orders.");
            check(i.eligible(now) && Objects.equals(i.expiry(), c.expiry()), "Instrument expired or unsupported.");
            check(now.atZone(IST).toLocalTime().isBefore(java.time.LocalTime.of(15, 30)), "DAY session has ended.");
            i.validate(c.type(), c.quantity(), c.limit(), c.trigger(), c.side());
            var quote = market.quotes(Set.of(i.key())).get(i.key());
            check(fresh(quote, now) && quote.at().atZone(IST).toLocalDate().equals(now.atZone(IST).toLocalDate()),
                    "Fresh market price required.");
            if (intent == TARGET) check(c.side() == Side.SELL ? c.limit().compareTo(quote.value()) > 0
                    : c.limit().compareTo(quote.value()) < 0, "A resting target must be beyond the current market.");
            if (c.trigger() != null) check(c.side() == Side.BUY ? c.trigger().compareTo(quote.value()) > 0
                    : c.trigger().compareTo(quote.value()) < 0, "Trigger must be beyond the market price.");
            var units = intent == REVERSE ? c.quantity().add(position(i).quantity()) : c.quantity();
            if (intent == REVERSE) i.validate(c.type(), units, null, null, c.side());
            var order = new Order(id, i, "PAPER", c.side(), c.type(), intent, filled.signum() == 0 ? "OPEN" : "PARTIAL",
                    units.add(filled), filled, units, c.limit(), c.trigger(), parent, "DAY", now, true, null);
            orders.add(order);
            match(order, quote, now);
        }

        Position position(Instrument instrument) {
            return positions.stream().filter(p -> p.instrument().sameContract(instrument)).findFirst().orElse(null);
        }

        void match(Order order, PortfolioData.Quote quote, Instant now) {
            boolean buy = order.side() == Side.BUY;
            var price = quote.value();
            var trigger = order.trigger();
            if (trigger != null && !"TRIGGERED".equals(order.status())
                    && (buy ? price.compareTo(trigger) < 0 : price.compareTo(trigger) > 0)) return;
            if (order.limit() != null && (buy ? price.compareTo(order.limit()) > 0 : price.compareTo(order.limit()) < 0)) {
                if (trigger != null && !"TRIGGERED".equals(order.status()))
                    resize(order, order.remaining(), order.filled(), "TRIGGERED", quote.at());
                return;
            }
            var i = order.instrument();
            var old = position(i);
            if (order.positionId() != null && (old == null || !old.id().equals(order.positionId()) || order.side() == old.side())
                    || order.intent() == ENTRY && old != null && order.side() != old.side()) {
                orders.remove(order);
                return;
            }
            // Resting limits simulate one lot per distinct observation. Market instructions fill atomically.
            var size = order.limit() == null ? order.remaining() : order.remaining().min(i.lot());
            if (order.positionId() != null && order.intent() != REVERSE) size = size.min(old.quantity());
            resize(order, order.remaining().subtract(size), order.filled().add(size), trigger == null ? "PARTIAL" : "TRIGGERED", quote.at());
            BigDecimal realised = null;
            if (old != null) positions.remove(old);
            if (old == null || old.side() == order.side()) {
                var qty = old == null ? size : size.add(old.quantity());
                var average = old == null ? price : old.quantity().multiply(old.average()).add(price.multiply(size))
                        .divide(qty, MathContext.DECIMAL128);
                positions.add(new Position(old == null ? UUID.randomUUID().toString() : old.id(), i, "PAPER", order.side(),
                        qty, average, old == null ? now : old.time()));
            } else {
                realised = price.subtract(old.average()).multiply(size.min(old.quantity())).multiply(i.multiplier());
                if (old.side() == Side.SELL) realised = realised.negate();
                var left = old.quantity().subtract(size);
                if (left.signum() > 0) positions.add(new Position(old.id(), i, "PAPER", old.side(), left, old.average(), old.time()));
                if (left.signum() < 0) positions.add(new Position(UUID.randomUUID().toString(), i, "PAPER", order.side(), left.abs(), price, now));
                reconcileLinks(old.id(), left.max(ZERO));
            }
            executions.add(new Execution(UUID.randomUUID().toString(), i, "PAPER", order.side(), size, price, order.id(), now, realised));
        }

        // Each protective side is independently capped at remaining exposure in placement order.
        void reconcileLinks(String parent, BigDecimal left) {
            Map<Action, BigDecimal> capacity = new EnumMap<>(Action.class);
            for (var o : List.copyOf(orders)) {
                if (!parent.equals(o.positionId())) continue;
                var available = capacity.getOrDefault(o.intent(), left);
                var keep = available.min(o.remaining());
                capacity.put(o.intent(), available.subtract(keep));
                resize(o, keep, o.filled(), o.status(), o.lastMatch());
            }
        }

        void resize(Order o, BigDecimal remaining, BigDecimal filled, String status, Instant lastMatch) {
            if (remaining.signum() == 0) orders.remove(o);
            else orders.set(orders.indexOf(o), new Order(o.id(), o.instrument(), o.product(), o.side(), o.type(), o.intent(),
                    status, remaining.add(filled), filled, remaining, o.limit(), o.trigger(), o.positionId(), o.validity(),
                    o.time(), true, lastMatch));
        }
    }
}
