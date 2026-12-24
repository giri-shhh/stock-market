package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.MissingNode;

@Component
class IndmoneyUsHoldings {
    private static final Set<String> US_ASSET_TYPES = Set.of("USSTOCK", "USSTOCKS", "USEQUITY", "USEQUITIES",
            "USASTOCK", "USASTOCKS", "USAEQUITY", "USAEQUITIES");
    private static final Set<String> ASSET_ARGUMENTS = Set.of("ASSET", "ASSETS", "ASSETTYPE", "ASSETTYPES",
            "ASSETCLASS", "ASSETCLASSES", "INVESTMENTTYPE", "INVESTMENTTYPES");
    private final IndmoneyMcpClient mcp;
    private final IndmoneyOAuth oauth;

    IndmoneyUsHoldings(IndmoneyMcpClient mcp, IndmoneyOAuth oauth) {
        this.mcp = mcp;
        this.oauth = oauth;
    }

    Snapshot fetch(PortfolioAccess.Owner owner, Account account, Instant started) throws IOException, InterruptedException {
        String token = oauth.accessToken(owner, account, null);
        try {
            return fetch(token, started);
        } catch (IndmoneyMcpClient.Unauthorized rejected) {
            return fetch(oauth.accessToken(owner, account, token), started);
        }
    }

    private Snapshot fetch(String token, Instant started) throws IOException, InterruptedException {
        try (var session = mcp.open(token)) {
            var tool = session.tool("networth_holdings");
            return Snapshot.holdings(started, readRows(session.callHoldings(arguments(tool)), started));
        }
    }

    static Map<String, Object> arguments(JsonNode tool) throws IOException {
        var schema = tool.path("inputSchema");
        var properties = schema.path("properties");
        for (var entry : properties.properties()) {
            if (!ASSET_ARGUMENTS.contains(normalize(entry.getKey()))) continue;
            var property = entry.getValue();
            boolean many = "array".equals(property.path("type").asText()) || property.has("items");
            String option = usOption(many ? property.path("items") : property, schema, 0);
            if (option == null) continue;
            for (var required : schema.path("required")) {
                if (!entry.getKey().equals(required.asText())) {
                    throw new IOException("INDmoney requires an unrecognized holdings argument.");
                }
            }
            return Map.of(entry.getKey(), many ? List.of(option) : option);
        }
        throw new IOException("INDmoney does not advertise a US holdings scope.");
    }

    private static String usOption(JsonNode property, JsonNode schema, int depth) {
        if (depth > 5) return null;
        for (var value : property.path("enum")) {
            if (value.isString() && US_ASSET_TYPES.contains(normalize(value.asText()))) return value.asText();
        }
        for (String choice : List.of("anyOf", "oneOf")) {
            for (var item : property.path(choice)) {
                String option = usOption(item, schema, depth + 1);
                if (option != null) return option;
            }
        }
        var constant = property.path("const").asText("");
        if (US_ASSET_TYPES.contains(normalize(constant))) return constant;
        String ref = property.path("$ref").asText("");
        if (ref.startsWith("#/")) {
            String option = usOption(schema.at(ref.substring(1)), schema, depth + 1);
            if (option != null) return option;
        }
        if (!property.has("enum")) {
            // Free-form schema fields sometimes list their supported codes in the description.
            for (var word : property.path("description").asText("").split("[^A-Z0-9_]+")) {
                if (word.contains("_") && US_ASSET_TYPES.contains(normalize(word))) return word;
            }
        }
        return null;
    }

    static List<Holding> readRows(JsonNode payload, Instant at) {
        var outer = new Fields(payload);
        var data = outer.get("data", "result");
        var container = data.isObject() ? new Fields(data) : outer;
        checkCoverage(outer);
        checkCoverage(container);
        var rows = data.isArray() ? data : container.get("holdings", "positions", "rows", "stocks", "items");
        if (rows.isMissingNode() && payload.isArray()) rows = payload;
        require(rows.isArray() && rows.size() <= 2000, "INDmoney did not return a complete holdings list.");
        var pagination = new Fields(container.get("pagination", "pageInfo"));
        confirmCount(outer, rows.size());
        confirmCount(container, rows.size());
        confirmCount(pagination, rows.size());
        checkCoverage(pagination);

        var output = new ArrayList<Holding>();
        for (var row : rows) {
            var fields = new Fields(row);
            String type = fields.text("assetType", "assetClass");
            require(type == null || US_ASSET_TYPES.contains(normalize(type)), "Unexpected asset in INDmoney US holdings.");
            var quantity = fields.number("quantity", "units", "totalQuantity", "holdingQuantity", "shares");
            require(quantity != null && quantity.signum() >= 0, "Invalid INDmoney share quantity.");
            if (quantity.signum() == 0) continue;
            String providerId = fields.text("instrumentId", "securityId", "indKey", "stockId");
            String exchange = fields.text("exchange", "exchangeCode");
            String symbol = fields.text("symbol", "ticker", "tradingSymbol", "stockSymbol", "tickerSymbol");
            String isin = fields.text("isin");
            String instrument;
            if (symbol != null && symbol.toUpperCase(Locale.ROOT).matches("[A-Z0-9][A-Z0-9.\\-]{0,21}")) {
                symbol = symbol.toUpperCase(Locale.ROOT);
                instrument = (exchange != null && Set.of("NASDAQ", "NYSE", "AMEX", "NYSEARCA").contains(normalize(exchange))
                        ? normalize(exchange) : "US") + ":" + symbol;
            } else if (isin != null && isin.matches("[A-Z]{2}[A-Z0-9]{9}[0-9]")) {
                instrument = isin;
            } else {
                require(providerId != null && providerId.matches("[A-Za-z0-9_/:.\\-]{1,100}"),
                        "Missing or invalid INDmoney US instrument identifier.");
                instrument = "INDMONEY-US:" + providerId;
            }
            String quoteCurrency = fields.text("priceCurrency", "quoteCurrency", "currency", "currencyCode");
            String currency = "INR".equalsIgnoreCase(quoteCurrency) ? "INR" : "USD";
            var price = fields.number("usdPrice", "priceUsd", "unitPriceUsd", "ltpUsd", "lastPriceUsd", "currentPriceUsd");
            if (price != null) currency = "USD";
            var cost = "USD".equals(currency) ? fields.number("avgPriceUsd", "averageCostUsd", "costUsd", "avgBuyPriceUsd")
                    : fields.number("avgPriceInr", "averageCostInr", "costInr", "avgBuyPriceInr");
            if (quoteCurrency != null && currency.equalsIgnoreCase(quoteCurrency)) {
                if (price == null) price = fields.number("unitPrice", "price", "ltp", "lastPrice", "currentPrice");
                if (cost == null) cost = fields.number("avgPrice", "averageCost", "avgBuyPrice", "costPerUnit");
            }
            Instant priceAt = time(fields.get("priceAt", "quoteTimestamp", "lastPriceAt", "lastTradeAt"), at);
            Quote mark = price == null || price.signum() <= 0 ? null : new Quote(price, priceAt, "INDmoney");
            var name = fields.text("name", "companyName", "instrumentName", "stockName");
            if (name == null) name = symbol == null ? instrument : symbol;
            output.add(new Holding(providerId == null ? instrument : providerId, instrument, name, Asset.US_STOCK,
                    null, currency, quantity, mark, null, cost, null, null, false));
        }
        return output;
    }

    private static void confirmCount(Fields fields, int size) {
        var total = fields.get("totalCount", "totalHoldings", "totalRecords");
        if (total.isIntegralNumber()) require(total.asLong() == size, "INDmoney returned only part of the holdings.");
    }

    private static void checkCoverage(Fields fields) {
        var status = fields.text("status");
        require(status == null || !Set.of("ERROR", "FAIL", "FAILED", "FAILURE", "PARTIAL").contains(normalize(status)),
                "INDmoney could not return a complete holdings snapshot.");
        require(!fields.get("hasMore").asBoolean(false) && !fields.get("partial").asBoolean(false)
                && !fields.get("truncated").asBoolean(false)
                && fields.text("nextCursor", "nextPageToken") == null, "INDmoney returned only part of the holdings.");
    }

    private static Instant time(JsonNode value, Instant at) {
        try {
            Instant instant;
            if (value.isIntegralNumber()) {
                long number = value.asLong();
                instant = number >= 100_000_000_000L ? Instant.ofEpochMilli(number) : Instant.ofEpochSecond(number);
            } else if (value.isString()) {
                instant = Instant.parse(value.asText());
            } else return null;
            return instant.isAfter(Instant.EPOCH) && !instant.isAfter(at.plusSeconds(60)) ? instant : null;
        } catch (DateTimeException invalid) {
            return null;
        }
    }

    private static String normalize(String input) { return input.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", ""); }

    private static final class Fields {
        private final Map<String, JsonNode> fields = new HashMap<>();

        Fields(JsonNode data) {
            for (var entry : data.properties()) fields.put(normalize(entry.getKey()), entry.getValue());
        }

        JsonNode get(String... keys) {
            for (String key : keys) {
                var found = fields.get(normalize(key));
                if (found != null && !found.isNull()) return found;
            }
            return MissingNode.getInstance();
        }

        String text(String... keys) {
            var value = get(keys);
            return value.isString() && !value.asText().isBlank() ? value.asText().trim() : null;
        }

        BigDecimal number(String... keys) {
            var value = get(keys);
            if (value.isMissingNode()) return null;
            if (value.isNumber()) return value.decimalValue();
            require(value.isString() && value.asText().length() <= 72, "Invalid INDmoney decimal.");
            return new BigDecimal(value.asText().trim());
        }
    }
}
