package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import com.markews.data_ingestion.service.CoinDcxMarketResolver;
import com.markews.data_ingestion.service.SpotMarketService;
import com.markews.data_ingestion.twelvedata.TwelveDataMarkets;
import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@Component
class PortfolioProviders {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        telemetry = metrics;
        groww.telemetry = metrics;
    }
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private final PortfolioAccess access;
    private final UpstoxPortfolioFeed upstox;
    private final CoinDcxMarketResolver resolver;
    private final SpotMarketService spot;
    private final TwelveDataMarkets usMarket;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
    private final JsonMapper json = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private final GrowwPortfolio groww;

    PortfolioProviders(PortfolioAccess access, UpstoxPortfolioFeed upstox, CoinDcxMarketResolver resolver,
            SpotMarketService spot, TwelveDataMarkets usMarket) {
        this.access = access;
        this.upstox = upstox;
        this.resolver = resolver;
        this.spot = spot;
        this.usMarket = usMarket;
        this.groww = new GrowwPortfolio(http, json, upstox, URI.create("https://api.groww.in"));
    }

    @PreDestroy
    void close() { http.shutdownNow(); }

    static Set<Scope> supported(Broker broker) {
        return switch (broker) {
            case UPSTOX -> EnumSet.of(Scope.EQUITIES, Scope.MUTUAL_FUNDS, Scope.POSITIONS, Scope.FUNDS);
            case GROWW -> EnumSet.of(Scope.EQUITIES, Scope.POSITIONS);
            case INDMONEY -> EnumSet.of(Scope.EQUITIES);
            case COINDCX -> EnumSet.of(Scope.CRYPTO_SPOT, Scope.FUNDS, Scope.POSITIONS);
        };
    }

    boolean enabled(PortfolioAccess.Connection connection) {
        if (connection.provider() == Broker.GROWW) return access.growwCredentials(connection).configured();
        return !access.credential(connection.tokenEnv()).isBlank()
                && (connection.provider() != Broker.COINDCX || !access.credential(connection.secretEnv()).isBlank());
    }

    Snapshot fetch(PortfolioAccess.Connection connection, Scope scope, Instant time) throws Exception {
        String token = access.credential(connection.tokenEnv());
        return switch (connection.provider()) {
            case UPSTOX -> switch (scope) {
                case EQUITIES -> Snapshot.holdings(time, holdings(upstox.holdings(token), Broker.UPSTOX));
                case MUTUAL_FUNDS -> Snapshot.holdings(time, mutualFunds(upstox.mutualFunds(token)));
                case POSITIONS -> Snapshot.positions(time, positions(upstox.positions(token)));
                case FUNDS -> Snapshot.funds(time, funds(upstox.funds(token)));
                default -> throw new IllegalArgumentException("Unsupported Upstox scope.");
            };
            case GROWW -> fetchGroww(connection, access.growwCredentials(connection), scope, time);
            case INDMONEY -> {
                var request = request("https://api.indstocks.com/portfolio/holdings")
                        .header("Authorization", token).build();
                yield Snapshot.holdings(time, holdings(read(request, "success").path("data"), Broker.INDMONEY));
            }
            case COINDCX -> {
                if (scope == Scope.POSITIONS) yield Snapshot.positions(time, cryptoPositions(connection, time));
                var rows = coinDcx(connection, "/exchange/v1/users/balances", "{\"timestamp\":" + time.toEpochMilli() + "}");
                var holdings = new ArrayList<Holding>();
                BigDecimal cash = BigDecimal.ZERO;
                var seen = new HashSet<String>();
                for (var row : rows) {
                    String asset = required(row, "currency").toUpperCase(Locale.ROOT);
                    require(seen.add(asset), "Duplicate currency in CoinDCX balances.");
                    var available = nonnegative(row, "balance");
                    var locked = nonnegative(row, "locked_balance");
                    var quantity = available.add(locked);
                    if (asset.equals("INR")) cash = quantity;
                    else if (quantity.signum() > 0) {
                        holdings.add(new Holding(asset, "CRYPTO:" + asset, asset, Asset.CRYPTO_SPOT, null, "INR",
                                quantity, cryptoMark(asset), null, null, null, null, false));
                    }
                }
                yield scope == Scope.FUNDS ? Snapshot.funds(time, new Funds(cash, null, null, BigDecimal.ZERO))
                        : Snapshot.holdings(time, holdings);
            }
        };
    }

    GrowwPortfolio.ExecutionBatch executions(PortfolioAccess.Connection connection) throws Exception {
        return groww.executions(connection.tokenEnv(), access.growwCredentials(connection));
    }

    Snapshot fetchGroww(PortfolioAccess.Connection connection, GrowwCredentials credentials, Scope scope, Instant time)
            throws GrowwPortfolio.Failure, InterruptedException {
        return groww.fetch(connection.tokenEnv(), credentials, scope, time);
    }

    private List<Holding> holdings(JsonNode data, Broker provider) {
        var rows = new ArrayList<Holding>();
        for (var row : array(data)) {
            String isin = required(row, "isin").toUpperCase(Locale.ROOT);
            require(isin.matches("IN[A-Z0-9]{10}"), "Invalid provider ISIN.");
            String name = required(row, provider == Broker.INDMONEY ? "symbol" : "trading_symbol");
            String providerId = switch (provider) {
                case UPSTOX -> required(row, "instrument_token");
                case INDMONEY -> required(row, "security_id");
                default -> throw new IllegalArgumentException("Unsupported holdings provider.");
            };
            var quantity = nonnegative(row, provider == Broker.INDMONEY ? "total_qty" : "quantity");
            if (quantity.signum() == 0) continue;
            String instrumentKey = provider == Broker.UPSTOX ? providerId : "NSE_EQ|" + isin;
            var cached = upstox.mark(instrumentKey);
            var price = cached == null ? quote(row, "last_price", null, provider.label + " holdings") : cached.quote();
            var previous = cached == null ? null : cached.previousClose();
            var pnl = price == null || previous == null ? null : price.value().subtract(previous).multiply(quantity);
            var pledged = numeric(row, "collateral_quantity");
            rows.add(new Holding(providerId, isin, name, Asset.INDIAN_STOCK, null, "INR", quantity, price, null,
                    numeric(row, provider == Broker.INDMONEY ? "avg_price" : "average_price"), pledged, pnl,
                    "MTF".equals(row.path("product").asText())));
        }
        return rows;
    }

    static List<Holding> mutualFunds(JsonNode data) {
        var rows = new ArrayList<Holding>();
        for (var row : array(data)) {
            String isin = required(row, "instrument_key").toUpperCase(Locale.ROOT);
            require(isin.matches("IN[A-Z0-9]{10}"), "Invalid scheme ISIN.");
            String folio = required(row, "folio").toUpperCase(Locale.ROOT);
            var quantity = nonnegative(row, "quantity");
            if (quantity.signum() == 0) continue;
            var date = optional(row, "last_price_date");
            var time = date == null ? null : LocalDate.parse(date).atStartOfDay(IST).toInstant();
            rows.add(new Holding(isin + ":" + folio, isin, required(row, "fund"), Asset.MUTUAL_FUND, folio,
                    "INR", quantity, quote(row, "last_price", time, "Upstox NAV"), null, numeric(row, "average_price"),
                    numeric(row, "pledged_quantity"), null, false));
        }
        return rows;
    }

    private List<Position> positions(JsonNode data) {
        var rows = new ArrayList<Position>();
        for (var row : array(data)) {
            var quantity = mandatoryNumber(row, "quantity");
            if (quantity.signum() == 0) continue;
            String key = required(row, "instrument_token");
            String name = required(row, "trading_symbol");
            String exchange = required(row, "exchange");
            boolean cash = key.contains("_EQ|");
            var master = cash ? null : upstox.instrument(key);
            String kind = master == null ? "" : master.path("instrument_type").asText();
            Contract contract = cash ? Contract.CASH : kind.equals("FUT") || name.endsWith("FUT") ? Contract.FUTURE
                    : Set.of("CE", "PE").contains(kind) || name.endsWith("CE") || name.endsWith("PE")
                            ? Contract.OPTION : Contract.UNKNOWN;
            Segment segment = exchange.equals("MCX") ? Segment.MCX : cash ? Segment.EQUITY
                    : master.path("underlying_type").asText().equals("INDEX") ? Segment.INDEX
                    : master.path("underlying_type").asText().equals("EQUITY") ? Segment.EQUITY : Segment.OTHER;
            var expiryMillis = master == null ? 0 : master.path("expiry").asLong(0);
            String expiry = expiryMillis <= 0 ? null : Instant.ofEpochMilli(expiryMillis).atZone(IST).toLocalDate().toString();
            var underlyingKey = master == null ? "" : master.path("underlying_key").asText();
            var underlying = contract == Contract.OPTION ? upstox.mark(underlyingKey) : null;
            var market = upstox.mark(key);
            rows.add(new Position(key + ":" + required(row, "product"), key, name, segment, contract, expiry, "INR",
                    Unit.UNITS, quantity, cash ? BigDecimal.ONE : numeric(row, "multiplier"), numeric(row, "average_price"),
                    market == null ? quote(row, "last_price", null, "Upstox positions") : market.quote(),
                    underlying == null ? null : underlying.quote(), null, null, numeric(row, "unrealised")));
        }
        return rows;
    }

    static Funds funds(JsonNode data) {
        var trade = data.path("available_to_trade");
        var pledge = trade.path("pledge_available_to_trade").path("margin_from_pledge");
        // The endpoint reports trading availability and used margin. Neither is the cash ledger or MTF principal.
        return new Funds(null, numeric(pledge, "total"), mandatoryNumber(trade, "total"), null);
    }

    private List<Position> cryptoPositions(PortfolioAccess.Connection connection, Instant time) throws Exception {
        var rows = new ArrayList<Position>();
        var seen = new HashSet<String>();
        for (String mode : List.of("INR", "USDT")) {
            boolean complete = false;
            for (int page = 1; page <= 21; page++) {
                require(Instant.now().isBefore(time.plusSeconds(60)), "CoinDCX position pagination timed out.");
                String body = "{\"timestamp\":" + time.toEpochMilli() + ",\"page\":\"" + page
                        + "\",\"size\":\"50\",\"margin_currency_short_name\":[\"" + mode + "\"]}";
                var batch = coinDcx(connection, "/exchange/v1/derivatives/futures/positions", body);
                for (var row : batch) {
                    String id = mode + ":" + required(row, "id");
                    require(seen.add(id), "Repeated CoinDCX position page.");
                    var quantity = mandatoryNumber(row, "active_pos");
                    if (quantity.signum() == 0) continue;
                    String pair = required(row, "pair");
                    require(pair.endsWith("_USDT"), "Unsupported CoinDCX quote currency.");
                    long millis = row.path("updated_at").asLong(0);
                    rows.add(new Position(id, pair, pair, Segment.CRYPTO, Contract.PERPETUAL, null, "USDT", Unit.UNITS,
                            quantity, BigDecimal.ONE, numeric(row, "avg_price"),
                            quote(row, "mark_price", millis > 0 ? Instant.ofEpochMilli(millis) : null, "CoinDCX position update"),
                            null, cryptoMark("USDT"), numeric(row, "locked_margin"), null));
                }
                require(batch.size() <= 50, "Unexpected CoinDCX page size.");
                if (batch.size() < 50) {
                    complete = true;
                    break;
                }
            }
            require(complete, "CoinDCX position pagination did not complete.");
        }
        return rows;
    }

    Quote cryptoMark(String asset) {
        var market = resolver.knownCatalog().findTracked(asset + "INR");
        if (market == null) return null;
        var current = spot.snapshot(market).quote();
        return current == null ? null : new Quote(current.lastPrice(), current.priceTimestamp(), "CoinDCX " + market.symbol());
    }

    UpstoxPortfolioFeed.Mark marketMark(String instrumentId) { return upstox.mark(instrumentId); }
    Map<String, UpstoxPortfolioFeed.Mark> equityMarks(Set<String> isins) { return upstox.equityMarks(isins); }
    Quote usMark(String instrumentId) { return usMarket.portfolioQuote(instrumentId); }

    private JsonNode coinDcx(PortfolioAccess.Connection connection, String path, String body) throws Exception {
        var hmac = Mac.getInstance("HmacSHA256");
        hmac.init(new SecretKeySpec(access.credential(connection.secretEnv()).getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        var signature = HexFormat.of().formatHex(hmac.doFinal(body.getBytes(StandardCharsets.UTF_8)));
        var request = request("https://api.coindcx.com" + path).header("Content-Type", "application/json")
                .header("X-AUTH-APIKEY", access.credential(connection.tokenEnv())).header("X-AUTH-SIGNATURE", signature)
                .POST(HttpRequest.BodyPublishers.ofString(body)).build();
        return array(read(request, null));
    }

    private static HttpRequest.Builder request(String url) {
        return HttpRequest.newBuilder(URI.create(url)).header("Accept", "application/json").timeout(Duration.ofSeconds(8));
    }

    private JsonNode read(HttpRequest request, String status) throws IOException, InterruptedException {
        var provider = "api.coindcx.com".equals(request.uri().getHost()) ? telemetry.coinApi : telemetry.indmoney;
        var response = provider.send(http, request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) throw new IOException("Provider returned HTTP " + response.statusCode());
        var body = json.readTree(response.body());
        if (body == null || status != null && !status.equals(body.path("status").asText())) {
            throw new IOException("Invalid provider response.");
        }
        return body;
    }

    static JsonNode array(JsonNode value) {
        require(value.isArray() && value.size() <= 2000, "Expected a complete provider array.");
        return value;
    }

    static String required(JsonNode row, String field) {
        String value = optional(row, field);
        require(label(value), "Missing provider identifier.");
        return value;
    }

    static String optional(JsonNode row, String field) {
        var value = row.path(field);
        return value.isString() && !value.asText().isBlank() ? value.asText().trim() : null;
    }

    static BigDecimal numeric(JsonNode row, String field) {
        var value = row.path(field);
        if (value.isNull() || value.isMissingNode() || value.isString() && value.asText().isBlank()) return null;
        require(value.isNumber() || value.isString() && value.asText().length() <= 70, "Invalid provider decimal.");
        return value.isNumber() ? value.decimalValue() : new BigDecimal(value.asText());
    }

    static BigDecimal mandatoryNumber(JsonNode row, String field) {
        var value = numeric(row, field);
        require(value != null, "Missing provider decimal.");
        return value;
    }

    static BigDecimal nonnegative(JsonNode row, String field) {
        var value = mandatoryNumber(row, field);
        require(value.signum() >= 0, "Unexpected negative quantity.");
        return value;
    }

    private static Quote quote(JsonNode row, String field, Instant time, String source) {
        var value = numeric(row, field);
        return value == null || value.signum() <= 0 ? null : new Quote(value, time, source);
    }
}
