package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.MarketMetrics;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;
import static com.markews.data_ingestion.portfolio.OrderMarket.number;
import static com.markews.data_ingestion.portfolio.PortfolioData.IST;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class UpstoxOrderAdapter implements Adapter {
    static final class Rejection extends ResponseStatusException {
        Rejection(String code) { super(HttpStatus.CONFLICT, "Upstox rejected the request (" + code + ")."); }
    }

    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String HOST = "https://api-hft.upstox.com/v3/order/";
    private final MarketMetrics telemetry;
    private final String token;
    private final OrderMarket market;
    private final UpstoxPortfolioFeed feed;

    UpstoxOrderAdapter(String token, OrderMarket market, UpstoxPortfolioFeed feed) {
        this(token, market, feed, MarketMetrics.OFF);
    }

    UpstoxOrderAdapter(String token, OrderMarket market, UpstoxPortfolioFeed feed, MarketMetrics telemetry) {
        this.telemetry = telemetry;
        this.token = token;
        this.market = market;
        this.feed = feed;
    }

    private static Instant time(String date) {
        for (var pattern : List.of("uuuu-MM-dd HH:mm:ss", "dd-MMM-uuuu HH:mm:ss")) {
            try {
                return LocalDateTime.parse(date, DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH)).atZone(IST).toInstant();
            } catch (DateTimeParseException ignored) { }
        }
        return null;
    }

    private Instrument resolve(String key, BigDecimal multiplier) {
        if (!key.matches("(NSE|BSE|MCX)_(EQ|FO)\\|[A-Z0-9]+")) return null;
        var i = market.instrument(key);
        if (!positive(multiplier)) return i;
        return new Instrument(i.key(), i.symbol(), i.exchange(), i.expiry(), i.strike(), i.option(), i.underlying(),
                i.currency(), multiplier, i.lot(), i.tick(), i.units(), i.freezeQuantity());
    }

    @Override
    public Book reconcile(Book book, Instant now) {
        try {
            return map(book, feed.positions(token), feed.orders(token), feed.executions(token), now);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw unavailable();
        } catch (IOException | IllegalArgumentException error) {
            throw unavailable();
        }
    }

    private static ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Upstox orders unavailable. Check the account access token.");
    }

    Book map(Book book, JsonNode portfolio, JsonNode orders, JsonNode trades, Instant now) {
        var positions = new ArrayList<Position>();
        var pending = new ArrayList<Order>();
        var keys = new HashMap<String, String>();
        var history = new LinkedHashMap<String, Execution>();
        for (var trade : book.executions()) history.put(trade.id(), trade);
        for (var row : portfolio) {
            var qty = number(row, "quantity");
            var average = number(row, "average_price");
            if (qty == null || qty.signum() == 0 || !positive(average)) continue;
            var i = resolve(row.path("instrument_token").asString(""), number(row, "multiplier"));
            if (i == null) continue;
            var product = row.path("product").asString();
            positions.add(new Position(i.key() + ":" + product, i, product, qty.signum() > 0 ? Side.BUY : Side.SELL,
                    qty.abs(), average, null));
        }
        for (var row : orders) {
            String id = row.path("order_id").asString("");
            String key = row.path("instrument_token").asString("");
            keys.put(id, key);
            var status = row.path("status").asString("").toLowerCase(Locale.ROOT);
            var remaining = number(row, "pending_quantity");
            if (Set.of("cancelled", "rejected", "complete").contains(status) || !positive(remaining)) continue;
            var i = resolve(key, null);
            if (i == null) continue;
            var type = row.path("order_type").asString();
            var validity = row.path("validity").asString();
            var filled = row.path("filled_quantity").decimalValue();
            var price = number(row, "price");
            var trigger = number(row, "trigger_price");
            boolean editable = book.mode() == Mode.LIVE && status.equals("open") && type.equals("LIMIT")
                    && id.matches("[0-9]{1,32}") && i.eligible(now) && validity.equals("DAY")
                    && filled.signum() == 0 && remaining.compareTo(row.path("quantity").decimalValue()) == 0
                    && row.path("variety").asString("").equals("SIMPLE") && row.path("parent_order_id").isNull()
                    && !row.path("is_amo").asBoolean(true) && row.path("disclosed_quantity").asInt(-1) == 0
                    && !positive(trigger) && positive(price);
            pending.add(new Order(id, i, row.path("product").asString(), Side.valueOf(row.path("transaction_type").asString()),
                    type, Action.ENTRY, filled.signum() > 0 ? "PARTIAL" : status.equals("open") ? "OPEN" : "PENDING",
                    number(row, "quantity"), filled, remaining, positive(price) ? price : null, positive(trigger) ? trigger : null,
                    null, validity, time(row.path("order_timestamp").asString("")), editable, null));
        }
        for (var row : trades) {
            var orderId = row.path("order_id").asString();
            var key = keys.getOrDefault(orderId, row.path("instrument_token").asString(""));
            var date = time(row.path("exchange_timestamp").asString(""));
            var id = orderId + ":" + row.path("trade_id").asString();
            if (date == null || history.containsKey(id)) continue;
            var i = resolve(key, null);
            if (i != null) history.put(id, new Execution(id, i, row.path("product").asString(),
                    Side.valueOf(row.path("transaction_type").asString()), number(row, "quantity"), number(row, "average_price"),
                    orderId, date, null));
        }
        var executions = history.values().stream().sorted(java.util.Comparator.comparing(Execution::time))
                .skip(Math.max(0, history.size() - 1500)).toList();
        return book.orders().equals(pending) && book.positions().equals(positions) && book.executions().equals(executions)
                ? book : book.next(positions, pending, executions);
    }

    static Order validate(Book state, Command c, Instant now) {
        var o = state.orders().stream().filter(order -> order.id().equals(c.subject())).findFirst().orElse(null);
        check(state.mode() == Mode.LIVE && o != null && o.editable() && o.instrument().eligible(now)
                && (c.action() == Action.MODIFY || c.action() == Action.CANCEL)
                && c.type().equals(o.type()) && c.side() == o.side() && c.quantity().compareTo(o.remaining()) == 0
                && java.util.Objects.equals(c.expiry(), o.instrument().expiry()), "Unsupported or changed Upstox order.");
        if (c.action() == Action.MODIFY) {
            o.instrument().validate(o.type(), c.quantity(), c.limit(), c.trigger(), c.side());
            check(o.limit().compareTo(c.limit()) != 0, "New limit must differ from the open order.");
        }
        return o;
    }

    @Override
    public Book execute(Book state, Command c, Instant now) {
        var o = validate(state, c, now);
        boolean cancel = c.action() == Action.CANCEL;
        var request = HttpRequest.newBuilder().timeout(Duration.ofSeconds(8))
                .header("Authorization", "Bearer " + token).header("Accept", "application/json");
        if (cancel) request.uri(URI.create(HOST + "cancel?order_id=" + o.id())).DELETE();
        else request.uri(URI.create(HOST + "modify")).header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(Map.of(
                        "order_id", o.id(), "validity", o.validity(), "order_type", "LIMIT", "price", c.limit(), "trigger_price", 0))));
        try {
            var response = telemetry.upstoxApi.send(HTTP, request.build(), HttpResponse.BodyHandlers.ofString());
            var body = JSON.readTree(response.body());
            String code = body.path("errors").path(0).path("errorCode").asString("");
            if (response.statusCode() == 400 && code.matches("UDAPI[0-9]{1,9}")) throw new Rejection(code);
            check(response.statusCode() == 200 && body.path("status").asString("").equals("success")
                    && body.path("data").path("order_id").asString("").equals(o.id()),
                    "Upstox did not confirm. Review the order book.");
            var orders = feed.orders(token);
            if (cancel) {
                boolean cancelled = false;
                for (var row : orders) {
                    if (o.id().equals(row.path("order_id").asString("")))
                        cancelled = "cancelled".equalsIgnoreCase(row.path("status").asString(""));
                }
                check(cancelled, "Cancellation not confirmed. Review fills and outstanding orders at Upstox.");
            }
            return map(state, feed.positions(token), orders, feed.executions(token), Instant.now());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw unavailable();
        } catch (IOException | tools.jackson.core.JacksonException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Uncertain submission. Check Upstox before further changes.");
        }
    }
}
