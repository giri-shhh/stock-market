package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static com.markews.data_ingestion.portfolio.PortfolioProviders.*;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import com.markews.data_ingestion.observability.MarketMetrics;
import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class GrowwPortfolio {
    MarketMetrics telemetry = MarketMetrics.OFF;
    private static final Duration TIMEOUT = Duration.ofSeconds(8);
    private static final Set<String> EXCHANGES = Set.of("NSE", "BSE");
    private static final Set<String> SEGMENTS = Set.of("CASH", "FNO");
    private static final Set<String> PRE_EXECUTION = Set.of("NEW", "ACKED", "TRIGGER_PENDING", "APPROVED");

    static final class Failure extends IOException {
        final SyncFailure kind;
        final Instant retryAt;

        Failure(SyncFailure kind, Instant retryAt) {
            super(kind.name());
            this.kind = kind;
            this.retryAt = retryAt;
        }
    }

    private final HttpClient http;
    private final JsonMapper json;
    private final UpstoxPortfolioFeed upstox;
    private final URI base;
    private final Clock clock;
    private final ConcurrentHashMap<String, RateGate> limits = new ConcurrentHashMap<>();

    GrowwPortfolio(HttpClient http, JsonMapper json, UpstoxPortfolioFeed upstox, URI base) {
        this(http, json, upstox, base, Clock.systemUTC());
    }

    GrowwPortfolio(HttpClient http, JsonMapper json, UpstoxPortfolioFeed upstox, URI base, Clock clock) {
        this.http = http;
        this.json = json;
        this.upstox = upstox;
        this.base = base;
        this.clock = clock;
    }

    record Execution(String id, String orderId, Instant time, String symbol, String exchange,
            String segment, String product, String side, int quantity, String price) {}

    record ExecutionBatch(List<Execution> fills, SyncFailure failure) {}

    ExecutionBatch executions(String setting, GrowwCredentials credentials) throws InterruptedException {
        var gate = limits.computeIfAbsent(setting, unused -> new RateGate());
        var cache = credentials.mode() == GrowwCredentials.Mode.ACCESS_TOKEN ? null : gate.tokens;
        var result = new java.util.LinkedHashMap<String, Execution>();
        SyncFailure failure = null;
        for (String segment : List.of("CASH", "FNO")) {
            List<JsonNode> orders;
            try {
                orders = pages(gate, cache, credentials, "/v1/order/list", segment, "order_list", 100);
            } catch (Failure | RuntimeException error) {
                failure = executionFailure(error, segment, "order list");
                if (failure != SyncFailure.INVALID_RESPONSE) break;
                continue;
            }
            for (var order : orders) {
                try {
                    for (var fill : orderFills(gate, cache, credentials, segment, order)) {
                        result.put(segment + ":" + fill.orderId() + ":" + fill.id(), fill);
                    }
                } catch (Failure | RuntimeException error) {
                    failure = executionFailure(error, segment, "order fills");
                    if (failure != SyncFailure.INVALID_RESPONSE)
                        return new ExecutionBatch(List.copyOf(result.values()), failure);
                }
            }
        }
        return new ExecutionBatch(List.copyOf(result.values()), failure);
    }

    private static SyncFailure executionFailure(Exception error, String segment, String stage) {
        var kind = error instanceof Failure f ? f.kind : SyncFailure.INVALID_RESPONSE;
        // Upstream errors and parser messages can contain private account data.
        org.slf4j.LoggerFactory.getLogger(GrowwPortfolio.class)
                .warn("Groww {} {} failed ({} / {})", segment, stage, kind,
                        error instanceof InvalidExecution ? error.getMessage() : error.getClass().getSimpleName());
        return kind;
    }

    private List<Execution> orderFills(RateGate gate, TokenCache cache, GrowwCredentials credentials,
            String segment, JsonNode order) throws Failure, InterruptedException {
        // Groww can omit the fill count before execution. A reported count always takes precedence.
        var count = order.path("filled_quantity");
        if ((count.isMissingNode() || count.isNull() || count.isString() && count.asText().isBlank())
                && PRE_EXECUTION.contains(order.path("order_status").asText())) return List.of();
        int filled = executionNumber(order, "filled_quantity").intValueExact();
        if (filled < 0) throw new InvalidExecution("negative filled_quantity");
        if (filled == 0) return List.of();
        String id = executionId(order, "groww_order_id");
        if (!id.matches("[A-Za-z0-9_-]{1,100}")) throw new InvalidExecution("invalid groww_order_id format");
        var fills = new java.util.LinkedHashMap<String, Execution>();
        int total = 0;
        for (var row : pages(gate, cache, credentials, "/v1/order/trades/" + id, segment, "trade_list", 50)) {
            String side = executionField(row, order, "transaction_type");
            int units = executionNumber(row, "quantity").intValueExact();
            var price = executionNumber(row, "price");
            if (!id.equals(executionId(row, "groww_order_id"))) throw new InvalidExecution("groww_order_id mismatch");
            if (!segment.equals(executionField(row, order, "segment"))) throw new InvalidExecution("segment mismatch");
            if (!Set.of("BUY", "SELL").contains(side)) throw new InvalidExecution("invalid transaction_type");
            if (units <= 0) throw new InvalidExecution("nonpositive quantity");
            if (price.signum() <= 0) throw new InvalidExecution("nonpositive price");
            var fill = new Execution(executionId(row, "groww_trade_id"), id,
                    executionTime(row),
                    executionField(order, row, "trading_symbol"), executionField(row, order, "exchange"),
                    segment, executionField(row, order, "product"), side, units, price.toPlainString());
            var previous = fills.putIfAbsent(fill.id(), fill);
            if (previous == null) total = Math.addExact(total, units);
            else if (!previous.equals(fill)) throw new InvalidExecution("conflicting groww_trade_id");
        }
        if (total != filled) throw new InvalidExecution("trade quantity sum differs from filled_quantity");
        return List.copyOf(fills.values());
    }

    // Only constant descriptions and field names may enter these diagnostics.
    private static final class InvalidExecution extends IllegalArgumentException {
        InvalidExecution(String reason) { super(reason); }
    }

    private static String executionId(JsonNode row, String field) {
        var node = row.path(field);
        String id = node.isIntegralNumber() ? node.asText() : optional(row, field);
        if (!label(id)) throw new InvalidExecution("missing or invalid " + field);
        return id;
    }

    private static BigDecimal executionNumber(JsonNode row, String field) {
        try {
            var value = mandatoryNumber(row, field);
            if (!field.equals("price")) value.intValueExact();
            return value;
        } catch (IllegalArgumentException | ArithmeticException invalid) {
            throw new InvalidExecution("missing or invalid " + field);
        }
    }

    private static Instant executionTime(JsonNode row) {
        String value = optional(row, "trade_date_time");
        if (value == null) throw new InvalidExecution("missing trade_date_time");
        try {
            return timestamp(value.replace(' ', 'T'));
        } catch (java.time.DateTimeException invalid) {
            throw new InvalidExecution("invalid trade_date_time");
        }
    }

    private static String executionField(JsonNode primary, JsonNode fallback, String field) {
        var node = primary.path(field);
        boolean missing = node.isNull() || node.isMissingNode() || node.isString() && node.asText().isBlank();
        String value = optional(missing ? fallback : primary, field);
        if (!label(value)) throw new InvalidExecution("missing or invalid " + field);
        return value;
    }

    private List<JsonNode> pages(RateGate gate, TokenCache cache, GrowwCredentials credentials,
            String path, String segment, String list, int size) throws Failure, InterruptedException {
        var rows = new ArrayList<JsonNode>();
        for (int page = 0; page < 100; page++) {
            var batch = read(gate, cache, credentials, path + "?segment=" + segment
                    + "&page=" + page + "&page_size=" + size, list);
            batch.forEach(rows::add);
            if (batch.size() < size) return rows;
        }
        throw new Failure(SyncFailure.INVALID_RESPONSE, null);
    }

    Snapshot fetch(String credentialSetting, GrowwCredentials credentials, Scope scope, Instant time)
            throws Failure, InterruptedException {
        var gate = limits.computeIfAbsent(credentialSetting, unused -> new RateGate());
        var cache = credentials.mode() == GrowwCredentials.Mode.ACCESS_TOKEN ? null : gate.tokens;
        try {
            return switch (scope) {
                case EQUITIES -> Snapshot.holdings(time,
                        holdings(read(gate, cache, credentials, "/v1/holdings/user", "holdings")));
                case POSITIONS -> {
                    var cash = read(gate, cache, credentials, "/v1/positions/user?segment=CASH", "positions");
                    var derivatives = read(gate, cache, credentials, "/v1/positions/user?segment=FNO", "positions");
                    var rows = new ArrayList<>(positions(cash, "CASH"));
                    rows.addAll(positions(derivatives, "FNO"));
                    yield Snapshot.positions(time, rows);
                }
                default -> throw new IllegalArgumentException("Unsupported Groww scope.");
            };
        } catch (RuntimeException invalid) {
            // Parser exceptions can contain upstream response text.
            throw new Failure(SyncFailure.INVALID_RESPONSE, null);
        }
    }

    private JsonNode read(RateGate gate, TokenCache cache, GrowwCredentials credentials, String path, String list)
            throws Failure, InterruptedException {
        if (cache == null) return read(gate, credentials.key(), credentials.manualFingerprint(), path, list);
        var token = cache.get(gate, credentials, null);
        try {
            return read(gate, token.value(), null, path, list);
        } catch (Failure failure) {
            if (failure.kind != SyncFailure.RECONNECT) throw failure;
        }
        token = cache.get(gate, credentials, token);
        try {
            return read(gate, token.value(), null, path, list);
        } catch (Failure failure) {
            if (failure.kind != SyncFailure.RECONNECT) throw failure;
            throw cache.reject(token);
        }
    }

    private JsonNode read(RateGate gate, String token, String manualFingerprint, String path, String list)
            throws Failure, InterruptedException {
        var request = HttpRequest.newBuilder(base.resolve(path)).timeout(TIMEOUT).GET()
                .header("Accept", "application/json").header("X-API-VERSION", "1.0")
                .header("Authorization", "Bearer " + token).build();
        for (int attempt = 0; ; attempt++) {
            gate.acquire(manualFingerprint);
            if (attempt > 0) telemetry.groww.retry();
            try {
                return response(gate, manualFingerprint, send(request), list);
            } catch (Failure error) {
                if (error.kind != SyncFailure.NETWORK || attempt == 1) throw error;
                Thread.sleep(350);
            }
        }
    }

    private HttpResponse<String> send(HttpRequest request) throws Failure, InterruptedException {
        var pending = telemetry.groww.sendAsync(http, request, HttpResponse.BodyHandlers.ofString());
        try {
            return pending.get(TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
        } catch (ExecutionException | TimeoutException failure) {
            pending.cancel(true);
            throw new Failure(SyncFailure.NETWORK, null);
        } catch (InterruptedException interrupted) {
            pending.cancel(true);
            throw interrupted;
        }
    }

    private JsonNode response(RateGate gate, String fingerprint, HttpResponse<String> response, String list) throws Failure {
        int status = response.statusCode();
        if (status == 401) {
            if (fingerprint != null) gate.reject(fingerprint);
            throw new Failure(SyncFailure.RECONNECT, null);
        }
        if (status == 402 || status == 403) throw new Failure(SyncFailure.ACCESS, null);
        if (status == 429) throw rateLimit(gate, response);
        if (status == 408 || status >= 500) throw new Failure(SyncFailure.NETWORK, null);
        var body = json.readTree(response.body());
        if (status == 200 && body != null && "SUCCESS".equals(body.path("status").asText())
                && body.path("payload").isObject()) {
            var rows = body.path("payload").path(list);
            if (("trade_list".equals(list) || "order_list".equals(list)) && (!rows.isArray() || rows.size() > 2000))
                throw new InvalidExecution("missing or invalid " + list);
            return array(rows);
        }
        if (body != null && "FAILURE".equals(body.path("status").asText())) {
            switch (body.path("error").path("code").asText()) {
                case "GA005" -> throw new Failure(SyncFailure.ACCESS, null);
                case "GA000", "GA003" -> throw new Failure(SyncFailure.NETWORK, null);
                default -> { }
            }
        }
        throw new Failure(SyncFailure.INVALID_RESPONSE, null);
    }

    private record AccessToken(String value, Instant expiresAt) {}

    private AccessToken exchange(RateGate gate, GrowwCredentials credentials, Instant now)
            throws Failure, InterruptedException {
        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(base.resolve("/v1/token/api/access")).timeout(TIMEOUT)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json").header("X-API-VERSION", "1.0")
                    .header("Authorization", "Bearer " + credentials.key())
                    .POST(HttpRequest.BodyPublishers.ofString(credentials.exchangeBody(json, now))).build();
        } catch (IllegalArgumentException invalidCredentials) {
            throw new Failure(SyncFailure.AUTHORIZATION, null);
        }
        var response = send(request);
        int status = response.statusCode();
        if (status == 400 || status == 401 || status == 403) throw new Failure(SyncFailure.AUTHORIZATION, null);
        if (status == 402) throw new Failure(SyncFailure.ACCESS, null);
        if (status == 429) throw rateLimit(gate, response);
        if (status == 408 || status >= 500) throw new Failure(SyncFailure.NETWORK, null);
        if (status != 200) throw new Failure(SyncFailure.INVALID_RESPONSE, null);
        try {
            var body = json.readTree(response.body());
            if ((body.path("isActive").isBoolean() && !body.path("isActive").asBoolean())
                    || "GA005".equals(body.path("error").path("code").asText())) {
                throw new Failure(SyncFailure.AUTHORIZATION, null);
            }
            String token = optional(body, "token");
            require(token != null && token.matches("[A-Za-z0-9._~+/-]+=*"), "Invalid Groww access token.");
            String expiry = optional(body, "expiry");
            return new AccessToken(token, expiry == null ? Instant.MAX : timestamp(expiry));
        } catch (RuntimeException invalid) {
            throw new Failure(SyncFailure.INVALID_RESPONSE, null);
        }
    }

    private static Instant timestamp(String value) {
        var date = DateTimeFormatter.ISO_DATE_TIME.parseBest(value, OffsetDateTime::from, LocalDateTime::from);
        return date instanceof OffsetDateTime withOffset ? withOffset.toInstant() : ((LocalDateTime) date).atZone(IST).toInstant();
    }

    private Failure rateLimit(RateGate gate, HttpResponse<String> response) {
        var until = retryAfter(response.headers().firstValue("Retry-After").orElse(""), clock.instant());
        gate.defer(until);
        return new Failure(SyncFailure.RATE_LIMIT, until);
    }

    private final class TokenCache {
        private String fingerprint;
        private AccessToken current;
        private Failure lastFailure;
        private Instant retryAt = Instant.EPOCH;

        synchronized AccessToken get(RateGate gate, GrowwCredentials credentials, AccessToken rejected)
                throws Failure, InterruptedException {
            var now = clock.instant();
            gate.checkRateLimit();
            var requested = credentials.exchangeFingerprint();
            if (!requested.equals(fingerprint)) {
                fingerprint = requested;
                current = null;
                lastFailure = null;
            }
            if (current != null && current != rejected && now.isBefore(current.expiresAt())) {
                return current;
            }
            if (lastFailure != null && now.isBefore(retryAt)) {
                throw new Failure(lastFailure.kind, lastFailure.retryAt);
            }
            current = null;
            try {
                current = exchange(gate, credentials, now);
                lastFailure = null;
                return current;
            } catch (Failure failure) {
                remember(failure);
                throw failure;
            }
        }

        synchronized Failure reject(AccessToken token) {
            var failure = new Failure(SyncFailure.AUTHORIZATION, null);
            if (current == token) {
                current = null;
                remember(failure);
            }
            return failure;
        }

        private void remember(Failure failure) {
            lastFailure = failure;
            // The parallel holdings and positions jobs share one token exchange, including short-lived failures.
            retryAt = clock.instant().plusSeconds(5);
        }
    }

    static Instant retryAfter(String value, Instant now) {
        try {
            if (value.matches("[0-9]+")) return now.plusSeconds(Long.parseLong(value));
            var until = ZonedDateTime.parse(value, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant();
            return until.isBefore(now) ? now : until;
        } catch (ArithmeticException | NumberFormatException | java.time.DateTimeException invalid) {
            return now.plusSeconds(5);
        }
    }

    private static List<Holding> holdings(JsonNode data) {
        var rows = new ArrayList<Holding>();
        for (var row : data) {
            String isin = required(row, "isin").toUpperCase(Locale.ROOT);
            require(isin.matches("IN[A-Z0-9]{10}"), "Invalid Groww ISIN.");
            String symbol = required(row, "trading_symbol");
            var quantity = nonnegative(row, "quantity");
            var quantities = new GrowwHolding(numeric(row, "pledge_quantity"), numeric(row, "demat_locked_quantity"),
                    numeric(row, "groww_locked_quantity"), numeric(row, "repledge_quantity"), numeric(row, "t1_quantity"),
                    numeric(row, "demat_free_quantity"), numeric(row, "corporate_action_additional_quantity"),
                    numeric(row, "active_demat_transfer_quantity"));
            decimals(quantities.pledge(), quantities.dematLocked(), quantities.growwLocked(), quantities.repledge(),
                    quantities.t1(), quantities.dematFree(), quantities.corporateActionAdditional(), quantities.activeDematTransfer());
            var cost = numeric(row, "average_price");
            // Preserve reported pledge separately from the common collateral estimate.
            var pledge = quantities.pledge();
            if (pledge != null && (pledge.signum() < 0 || pledge.compareTo(quantity) > 0)) pledge = null;
            rows.add(new Holding(isin, isin, symbol, Asset.INDIAN_STOCK, null, "INR", quantity,
                    null, null, cost, pledge, null, false, quantities));
        }
        return rows;
    }

    private List<Position> positions(JsonNode data, String requestedSegment) {
        var rows = new ArrayList<Position>();
        for (var row : data) {
            require(row.isObject(), "Invalid Groww position.");
            var segmentNode = row.path("segment");
            String segment = segmentNode.isMissingNode() || segmentNode.isNull()
                    ? requestedSegment : required(row, "segment");
            if ("COMMODITY".equals(segment) || "MCX".equals(segment)) continue;
            require(SEGMENTS.contains(segment), "Unknown Groww segment.");
            require(requestedSegment.equals(segment), "Unexpected Groww segment.");
            String exchange = required(row, "exchange");
            if ("MCX".equals(exchange)) continue;
            require(EXCHANGES.contains(exchange), "Unknown Groww exchange.");
            String symbol = required(row, "trading_symbol");
            String product = required(row, "product");
            String isin = optional(row, "symbol_isin");
            var quantity = mandatoryNumber(row, "quantity");
            boolean cash = "CASH".equals(segment);
            var master = cash ? null : upstox.derivative(exchange, symbol);
            String key = cash && isin != null && isin.matches("IN[A-Z0-9]{10}") ? exchange + "_EQ|" + isin
                    : master == null ? null : master.path("instrument_key").asText();
            String kind = master == null ? "" : master.path("instrument_type").asText();
            Contract contract = cash ? Contract.CASH
                    : kind.equals("FUT") || symbol.matches(".+[0-9]{2}[A-Z]{3}FUT") ? Contract.FUTURE
                    : Set.of("CE", "PE").contains(kind) || symbol.matches(".+[0-9](CE|PE)")
                            ? Contract.OPTION : Contract.UNKNOWN;
            String underlyingType = master == null ? "" : master.path("underlying_type").asText();
            Segment asset = cash || "EQUITY".equals(underlyingType) ? Segment.EQUITY
                    : "INDEX".equals(underlyingType) ? Segment.INDEX : Segment.OTHER;
            long expiryMillis = master == null ? 0 : master.path("expiry").asLong(0);
            String expiry = expiryMillis <= 0 ? null : Instant.ofEpochMilli(expiryMillis).atZone(IST).toLocalDate().toString();
            String id = exchange + ":" + segment + ":" + symbol + ":" + product;
            var details = new GrowwPosition(exchange, segment, product, isin,
                    master == null ? null : optional(master, "underlying_key"), numeric(row, "credit_price"),
                    numeric(row, "debit_price"), numeric(row, "carry_forward_credit_price"),
                    numeric(row, "carry_forward_debit_price"), numeric(row, "net_carry_forward_price"),
                    numeric(row, "realised_pnl"));
            decimals(details.creditPrice(), details.debitPrice(), details.carryForwardCreditPrice(),
                    details.carryForwardDebitPrice(), details.netCarryForwardPrice(), details.realizedPnl());
            // Groww reports net quantity in units. The provider's net price is an average, never a market mark.
            rows.add(new Position(id, key == null ? exchange + ":" + segment + ":" + symbol : key, symbol, asset,
                    contract, expiry, "INR", Unit.UNITS, quantity, BigDecimal.ONE, numeric(row, "net_price"),
                    null, null, null, null, null, details));
        }
        return rows;
    }

    private final class RateGate {
        private final TokenCache tokens = new TokenCache();
        private long nextRequest = System.nanoTime();
        private Instant retryAt = Instant.EPOCH;
        private String rejected;

        void acquire(String fingerprint) throws Failure, InterruptedException {
            for (;;) {
                long wait;
                synchronized (this) {
                    if (fingerprint != null && fingerprint.equals(rejected)) throw new Failure(SyncFailure.RECONNECT, null);
                    checkRateLimit();
                    long now = System.nanoTime();
                    wait = nextRequest - now;
                    if (wait <= 0) {
                        // Holdings and positions share Groww's limit of 500 non-trading requests per minute.
                        nextRequest = now + TimeUnit.MILLISECONDS.toNanos(200);
                        return;
                    }
                }
                TimeUnit.NANOSECONDS.sleep(wait);
            }
        }

        synchronized void checkRateLimit() throws Failure {
            if (retryAt.isAfter(clock.instant())) throw new Failure(SyncFailure.RATE_LIMIT, retryAt);
        }

        synchronized void defer(Instant until) {
            if (until.isAfter(retryAt)) retryAt = until;
        }

        synchronized void reject(String fingerprint) {
            rejected = fingerprint;
        }
    }
}
