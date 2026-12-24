package com.markews.data_ingestion.mutualfunds;

import com.markews.data_ingestion.observability.MarketMetrics;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Locale;
import java.util.Objects;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@Service
class FundHoldingsService {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        http = metrics.observe(http, metrics.groww);
    }

    private static final Duration TTL = Duration.ofHours(12);
    private static final Pattern STOCK_ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,159}");
    private static final Pattern PLAN_SUFFIX = Pattern.compile(
        "(?i)\\s*(?:[-(]\\s*(?:growth|idcw|dividend)|[-( ]\\s*(?:direct|regular|growth (?:option|plan)))\\b.*$");
    private final MutualFundStore store;
    private RestClient http;

    @Autowired
    FundHoldingsService(MutualFundStore store, @Value("${mutual-funds.holdings-url:https://groww.in}") String url) {
        this(store, client(url));
    }

    FundHoldingsService(MutualFundStore store, RestClient http) {
        this.store = store;
        this.http = http;
    }

    private static RestClient client(String url) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(3));
        factory.setReadTimeout(Duration.ofSeconds(5));
        return RestClient.builder().baseUrl(url).requestFactory(factory).build();
    }

    Holdings holdings(int code) {
        var cached = store.holdings(code);
        var now = Instant.now();
        if (cached != null && Boolean.TRUE.equals(cached.stockIdsParsed())
            && cached.fetchedAt().plus(TTL).isAfter(now)) return cached.holdings();
        var scheme = store.find(code);
        if (scheme == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        try {
            var result = load(scheme);
            if (result == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No matching holdings");
            store.saveHoldings(new HoldingsCache(code, now, result, true));
            return result;
        } catch (RestClientException | IllegalArgumentException | DateTimeParseException failure) {
            if (cached != null) return cached.holdings();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Holdings unavailable");
        }
    }

    HoldingStock stock(int code, String searchId) {
        if (!STOCK_ID.matcher(searchId).matches()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        var cached = store.holdings(code);
        if (cached == null || cached.holdings().items().stream().noneMatch(row -> searchId.equals(row.stockSearchId()))) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        try {
            var header = get("/v1/api/stocks_data/v1/company/search_id/{id}", searchId).path("header");
            var isin = header.path("isin").asString("");
            var symbol = header.path("nseScriptCode").asString("");
            // A BSE-only holding can have an ISIN without an NSE trading symbol.
            if (!searchId.equals(header.path("searchId").asString("")) || !isin.matches("IN[A-Z0-9]{10}"))
                throw new ResponseStatusException(HttpStatus.NOT_FOUND);
            return new HoldingStock(isin, symbol);
        } catch (RestClientException | IllegalArgumentException failure) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Stock lookup unavailable");
        }
    }

    private Holdings load(Scheme scheme) {
        var search = get("/v1/api/search/v3/query/global/st_query?query={query}&page=0&size=20", fundName(scheme));
        var candidates = search.path("data").path("content");
        if (!candidates.isArray()) throw new IllegalArgumentException();
        var match = matchScheme(scheme, candidates);
        if (match == null) return null;
        var id = match.path("search_id").asString("");
        if (!id.matches("[a-z0-9-]+")) throw new IllegalArgumentException();
        int code = match.path("scheme_code").asInt();
        var data = get("/v1/api/data/mf/web/v1/scheme/search/{id}", id);
        if (data.path("scheme_code").asInt(0) != code) throw new IllegalArgumentException();
        var rows = data.path("holdings");
        if (rows.isNull() || (rows.isArray() && rows.isEmpty())) return null;
        return parse(code, id, rows);
    }

    private JsonNode matchScheme(Scheme scheme, JsonNode candidates) {
        for (var candidate : candidates) {
            if ("Scheme".equals(candidate.path("entity_type").asString(""))
                && candidate.path("scheme_code").asInt(0) == scheme.schemeCode()) return candidate;
        }
        // Groww generally indexes the Direct Growth plan for the shared scheme portfolio.
        if (!"Regular".equals(scheme.plan()) && !"IDCW".equals(scheme.option())) return null;
        JsonNode match = null;
        for (var candidate : candidates) {
            if (!"Scheme".equals(candidate.path("entity_type").asString(""))) continue;
            int code = candidate.path("scheme_code").asInt(0);
            if (code <= 0 || !samePortfolio(scheme, store.find(code))) continue;
            if (match != null) return null;
            match = candidate;
        }
        return match;
    }

    private static boolean samePortfolio(Scheme selected, Scheme sibling) {
        return sibling != null && "Direct".equals(sibling.plan()) && "Growth".equals(sibling.option())
            && selected.fundHouse() != null && selected.fundHouse().equals(sibling.fundHouse())
            && Objects.equals(selected.category(), sibling.category())
            && Objects.equals(selected.subcategory(), sibling.subcategory())
            && fundName(selected).equals(fundName(sibling));
    }

    private static String fundName(Scheme scheme) {
        return PLAN_SUFFIX.matcher(scheme.name()).replaceFirst("").trim().toLowerCase(Locale.ROOT)
            .replaceAll("\\s+", " ");
    }

    private JsonNode get(String path, String parameter) {
        var response = http.get().uri(path, parameter).accept(MediaType.APPLICATION_JSON).retrieve().body(JsonNode.class);
        if (response == null) throw new IllegalArgumentException();
        return response;
    }

    private static Holdings parse(int code, String id, JsonNode rows) {
        if (!rows.isArray()) throw new IllegalArgumentException();
        var asOf = LocalDate.parse(rows.get(0).path(1).asString(""));
        var items = new ArrayList<Holding>();
        // Positional fields: scheme, date, security, asset class, sector, instrument, ..., value, % of NAV, ..., stock search ID.
        for (var row : rows) {
            var name = row.path(2).asString("").trim();
            var sector = row.path(4).asString(null);
            var instrument = row.path(5).asString(row.path(3).asString(null));
            double weight = row.path(8).asDouble(Double.NaN);
            if (row.path(0).asInt(0) != code || !asOf.toString().equals(row.path(1).asString(""))
                || name.isBlank() || !Double.isFinite(weight)) throw new IllegalArgumentException();
            var searchId = row.path(11).asString("");
            var stock = "Equity".equalsIgnoreCase(instrument) || "ETF".equalsIgnoreCase(instrument);
            items.add(new Holding(name, instrument, "Unspecified".equalsIgnoreCase(sector) ? null : sector, weight,
                stock && STOCK_ID.matcher(searchId).matches() ? searchId : null));
        }
        items.sort(Comparator.comparingDouble(Holding::weight).reversed());
        return new Holdings(code, id, asOf, items);
    }
}
