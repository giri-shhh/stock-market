package com.markews.data_ingestion.mutualfunds;

import com.markews.data_ingestion.observability.MarketMetrics;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.function.Function;
import java.util.function.ToIntFunction;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.util.UriBuilder;
import tools.jackson.databind.JsonNode;

@Component
class MfNavClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        telemetry = metrics;
        http = metrics.observe(http, metrics.nav);
    }
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final int DAILY_PAGE_SIZE = 10_000;
    private static final int CATALOG_PAGE_SIZE = 500;
    private RestClient http;
    private final long spacingNanos;
    private long nextStart = System.nanoTime();
    private Instant pausedUntil = Instant.EPOCH;

    @Autowired
    MfNavClient(@Value("${mutual-funds.base-url}") String baseUrl,
                @Value("${mutual-funds.requests-per-minute}") int requestsPerMinute) {
        this(clientBuilder().baseUrl(baseUrl), requestsPerMinute);
    }

    MfNavClient(RestClient.Builder builder, int requestsPerMinute) {
        http = builder.build();
        spacingNanos = Math.ceilDiv(Duration.ofMinutes(1).toNanos(), Math.clamp(requestsPerMinute, 1, 120));
    }

    private static RestClient.Builder clientBuilder() {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(3));
        factory.setReadTimeout(Duration.ofSeconds(5));
        return RestClient.builder().requestFactory(factory);
    }

    LocalDate latestDate() {
        return LocalDate.parse(required(get("/api/date/latest"), "latest_nav_date"));
    }

    List<Listing> snapshot(LocalDate date) {
        var rows = pages("data", DAILY_PAGE_SIZE, page -> {
            var response = get("/api/date/{date}", uri -> uri.queryParam("page", page)
                .queryParam("page_size", DAILY_PAGE_SIZE).build(date));
            require(date.toString().equals(required(response, "nav_date")));
            return response;
        }, row -> {
            var metadata = metadata(row);
            return new Listing(metadata, null, observation(metadata.schemeCode(), date.toString(), row, "nav", "day_change_pct"));
        });
        validateSchemeCodes(rows, row -> row.metadata().schemeCode());
        return rows;
    }

    List<Category> categories() {
        var rows = get("/api/categories/").path("results");
        require(rows.isArray() && !rows.isEmpty());
        var result = new ArrayList<Category>();
        rows.forEach(row -> result.add(new Category(required(row, "slug"), required(row, "category"),
            required(row, "sub_category"), row.path("scheme_count").asInt(-1))));
        return result;
    }

    List<Listing> categoryFunds(Category category) {
        var listings = pages("results", CATALOG_PAGE_SIZE, page -> get("/api/categories/{slug}/funds",
            uri -> uri.queryParam("page", page).queryParam("page_size", CATALOG_PAGE_SIZE).build(category.slug())),
            row -> {
                var dormant = row.path("is_dormant");
                require(dormant.isBoolean());
                return listing(row, !dormant.asBoolean());
            });
        require(listings.size() == category.schemeCount());
        validateSchemeCodes(listings, row -> row.metadata().schemeCode());
        return listings;
    }

    Metadata findScheme(int code) {
        var rows = get("/api/funds/search", uri -> uri.queryParam("q", code).queryParam("page_size", 20).build())
            .path("results");
        require(rows.isArray());
        for (var row : rows) {
            if (row.path("scheme_code").asInt() == code) return metadata(row);
        }
        return null;
    }

    ProviderDetail detail(int code) {
        var row = get("/api/funds/{code}", uri -> uri.build(code));
        var listing = listing(row, null);
        require(listing.metadata().schemeCode() == code);
        var aum = decimal(row, "average_aum_lakhs");
        return new ProviderDetail(listing, new Facts(value(row, "fund_structure"), date(row, "scheme_launch_date"),
            aum == null ? null : aum.movePointLeft(2), value(row, "aum_period"), date(row, "aum_period_end")));
    }

    List<Observation> history(int code, LocalDate from) {
        var history = pages("data", DAILY_PAGE_SIZE, page -> {
            var response = get("/api/nav/{code}", uri -> {
                if (from != null) uri.queryParam("start_date", from);
                return uri.queryParam("page", page).queryParam("page_size", DAILY_PAGE_SIZE).build(code);
            });
            require(response.path("fund_details").path("scheme_code").asInt() == code);
            return response;
        }, row -> observation(code, required(row, "nav_date"), row, "nav", "day_change_pct"))
            .stream().filter(Objects::nonNull).toList();
        var dates = new HashSet<String>();
        require(history.stream().allMatch(point -> dates.add(point.navDate())
            && (from == null || point.navDate().compareTo(from.toString()) >= 0)));
        return history;
    }

    private static <T> void validateSchemeCodes(List<T> rows, ToIntFunction<T> code) {
        var seen = new HashSet<Integer>();
        require(rows.stream().allMatch(row -> seen.add(code.applyAsInt(row))));
    }

    private static <T> List<T> pages(String key, int size, Function<Integer, JsonNode> load,
                                     Function<JsonNode, T> parse) {
        var result = new ArrayList<T>();
        int total = -1;
        for (int page = 1; total < 0 || result.size() < total; page++) {
            var body = load.apply(page);
            var rows = body.path(key);
            int found = body.path("total").asInt(-1);
            if (page == 1) total = found;
            require(total >= 0 && found == total && body.path("page").asInt() == page
                && body.path("page_size").asInt() == size && rows.isArray()
                && rows.size() == Math.min(size, total - result.size()));
            rows.forEach(row -> result.add(parse.apply(row)));
        }
        return result;
    }

    private JsonNode get(String path) {
        return get(path, UriBuilder::build);
    }

    private JsonNode get(String path, Function<UriBuilder, java.net.URI> uri) {
        for (int attempt = 0; ; attempt++) {
            if (attempt > 0) telemetry.nav.retry();
            pace();
            try {
                return http.get().uri(path, uri).accept(MediaType.APPLICATION_JSON).exchange((request, response) -> {
                    int status = response.getStatusCode().value();
                    if (status == 429) {
                        pause(retryAfter(response.getHeaders().getFirst("Retry-After")));
                        throw new Failure("rate limited");
                    }
                    if (status >= 500) throw new RestClientException("mfnav.in is unavailable");
                    if (status != 200) throw new Failure("HTTP " + status);
                    var result = response.bodyTo(JsonNode.class);
                    require(result != null && result.isObject());
                    return result;
                });
            } catch (RestClientException error) {
                if (attempt > 0) {
                    pause(Duration.ofSeconds(30));
                    throw new Failure("request failed");
                }
                sleep(Duration.ofMillis(250));
            }
        }
    }

    private void pace() {
        long deadline = System.nanoTime() + Duration.ofSeconds(2).toNanos();
        while (true) {
            long wait;
            synchronized (this) {
                if (pausedUntil.isAfter(Instant.now())) throw new Failure("waiting to retry");
                long now = System.nanoTime();
                if (nextStart - now <= 0) {
                    nextStart = now + spacingNanos;
                    return;
                }
                if (nextStart - deadline > 0) throw new Failure("request queue is busy");
                wait = nextStart - now;
            }
            sleep(Duration.ofNanos(wait));
        }
    }

    private synchronized void pause(Duration delay) {
        var until = Instant.now().plus(delay);
        if (until.isAfter(pausedUntil)) pausedUntil = until;
    }

    private static Duration retryAfter(String raw) {
        if (raw != null) {
            try {
                return Duration.ofSeconds(Math.max(1, Long.parseLong(raw)));
            } catch (NumberFormatException ignored) {
                try {
                    var delay = Duration.between(Instant.now(), ZonedDateTime.parse(raw, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant());
                    return delay.isNegative() ? Duration.ofSeconds(1) : delay;
                } catch (java.time.format.DateTimeParseException ignoredDate) {
                    // Use the default cooldown when the provider sends neither Retry-After format.
                }
            }
        }
        return Duration.ofMinutes(1);
    }

    private static void sleep(Duration duration) {
        try {
            Thread.sleep(duration);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new Failure("request interrupted");
        }
    }

    private static Listing listing(JsonNode row, Boolean active) {
        var metadata = metadata(row);
        var date = value(row, "latest_nav_date");
        var quote = date == null ? null : observation(metadata.schemeCode(), date, row, "latest_nav", "latest_day_change_pct");
        return new Listing(metadata, active, quote);
    }

    private static Metadata metadata(JsonNode row) {
        int code = row.path("scheme_code").asInt();
        require(code > 0);
        return new Metadata(code, required(row, "scheme_name"), value(row, "fund_house"), value(row, "isin"),
            value(row, "isin_reinvest"), value(row, "category"), value(row, "sub_category"),
            value(row, "plan_type"), value(row, "option_type"));
    }

    private static Observation observation(int code, String date, JsonNode row, String navKey, String changeKey) {
        var nav = decimal(row, navKey);
        if (nav == null) return null;
        require(nav.signum() >= 0);
        var change = decimal(row, changeKey);
        return new Observation(code, LocalDate.parse(date).toString(), nav, change == null ? null : change.doubleValue());
    }

    private static LocalDate date(JsonNode row, String key) {
        var date = value(row, key);
        return date == null ? null : LocalDate.parse(date);
    }

    private static BigDecimal decimal(JsonNode row, String key) {
        var field = row.get(key);
        return field == null || field.isNull() ? null : field.isNumber() ? field.decimalValue()
            : new BigDecimal(field.asString());
    }

    private static String value(JsonNode row, String key) {
        var field = row.get(key);
        return field == null || field.isNull() || field.asString().isBlank() ? null : field.asString();
    }

    private static String required(JsonNode row, String key) {
        String value = value(row, key);
        require(value != null);
        return value;
    }

    private static void require(boolean valid) {
        if (!valid) throw new Failure("invalid or incomplete response");
    }

    static final class Failure extends RuntimeException {
        Failure(String message) { super(message); }
    }
}
