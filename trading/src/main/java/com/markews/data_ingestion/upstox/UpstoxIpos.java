package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.MarketMetrics;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Function;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@Service
public class UpstoxIpos {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final int MAX_RECORDS = 30;
    private static final int SEARCH_LIMIT = 8;
    private static final Duration SEARCH_TTL = Duration.ofMinutes(2);
    private static final List<String> STATUSES = List.of("open", "upcoming", "closed", "listed");
    private final UpstoxClient client;
    private final String trackerToken;
    private final ReentrantLock catalogLock = new ReentrantLock();
    private List<Ipo> issuerCatalog = List.of();
    private Instant catalogExpires = Instant.EPOCH;
    private volatile Instant discoveryPausedUntil = Instant.EPOCH;

    private final ApplicationEventPublisher events;

    UpstoxIpos(UpstoxClient client, String trackerToken) {
        this(client, trackerToken, event -> {});
    }

    @Autowired
    UpstoxIpos(UpstoxClient client, @Value("${upstox.access-token:}") String trackerToken, ApplicationEventPublisher events) {
        this.events = events;
        this.client = client;
        this.trackerToken = trackerToken.strip();
    }

    public record Page<T>(List<T> items, int page, int totalPages, long totalRecords, boolean partial) {}
    public record Ipo(String id, String name, String symbol, String industry, String status, String issueType,
               String minimumPrice, String maximumPrice, LocalDate biddingStart, LocalDate biddingEnd,
               String totalSubscription) {}
    record Registrar(String name, String website, String contactName, String email, String phone, String allotmentUrl) {}
    public record Detail(Ipo ipo, Long lotSize, Long minimumQuantity, String minimumBid, String issueSizeCrores,
                  List<String> exchanges, String dailyStartTime, String dailyEndTime, LocalDate allotmentDate,
                  LocalDate listingDate, String listingPrice, Registrar registrar, String rhpUrl, String drhpUrl) {}
    public enum ApplicationStatus { AWAITING_MANDATE, PENDING_ALLOTMENT, ALLOTTED, NOT_ALLOTTED, CANCELLED, UNKNOWN }
    public enum MandateStatus { PENDING, APPROVED, UNKNOWN }
    public record Application(String orderId, String ipoId, String symbol, String issueType, LocalDate createdDate,
                              ApplicationStatus status, MandateStatus mandate, List<Long> bidQuantities,
                              Long unitsAllotted) {}

    Page<Ipo> list(String status, String issueType, String search, int page, int records) {
        validatePage(page, records);
        if (!"all".equals(status) && !STATUSES.contains(status)) throw badRequest("Unsupported IPO status.");
        if (!issueType.isEmpty() && !List.of("regular", "sme").contains(issueType)) {
            throw badRequest("Unsupported IPO issue type.");
        }
        if (search.length() > 120) throw badRequest("IPO search is too long.");
        String term = search.strip().toLowerCase(Locale.ROOT);
        var statuses = "all".equals(status) ? STATUSES : List.of(status);
        var result = read(trackerToken, () -> term.isEmpty() ? browse(statuses, issueType, page, records)
                : search(statuses, issueType, term, page, records));
        events.publishEvent(new Listed(result.items()));
        return result;
    }

    public record Listed(List<Ipo> items) {}

    public boolean configured() { return !trackerToken.isBlank() && !Instant.now().isBefore(discoveryPausedUntil); }

    public Page<Ipo> catalogPage(String status, int page, int records) {
        validatePage(page, records);
        if (!STATUSES.contains(status)) throw badRequest("Unsupported IPO status.");
        return read(trackerToken, () -> listPage(status, "", page, records));
    }

    List<Ipo> searchIssuers(String query) {
        if (query.length() > 120) throw badRequest("IPO search is too long.");
        String term = query.strip().toLowerCase(Locale.ROOT);
        return read(trackerToken, () -> {
            var catalog = issuerCatalog();
            if (term.isEmpty()) return catalog.stream().limit(SEARCH_LIMIT).toList();
            return catalog.stream().map(ipo -> new IssuerMatch(ipo, issuerRank(ipo, term)))
                    .filter(match -> match.rank() < 3)
                    .sorted(Comparator.comparingInt(IssuerMatch::rank).thenComparing(match -> match.ipo().id()))
                    .limit(SEARCH_LIMIT).map(IssuerMatch::ipo).toList();
        });
    }

    private List<Ipo> issuerCatalog() throws IOException, InterruptedException {
        catalogLock.lockInterruptibly();
        try {
            if (Instant.now().isBefore(catalogExpires)) return issuerCatalog;
            var issuers = new LinkedHashMap<String, Ipo>();
            for (String status : STATUSES) {
                var first = listPage(status, "", 1, MAX_RECORDS);
                for (int page = 1; page <= Math.max(1, first.totalPages()); page++) {
                    var batch = page == 1 ? first : listPage(status, "", page, MAX_RECORDS);
                    long expected = Math.min(MAX_RECORDS, Math.max(0, first.totalRecords() - (long) (page - 1) * MAX_RECORDS));
                    if (batch.partial() || batch.totalRecords() != first.totalRecords() || batch.items().size() != expected) {
                        throw new IOException("Incomplete IPO search catalog");
                    }
                    batch.items().forEach(ipo -> issuers.putIfAbsent(ipo.id(), ipo));
                }
            }
            issuerCatalog = List.copyOf(issuers.values());
            catalogExpires = Instant.now().plus(SEARCH_TTL);
            return issuerCatalog;
        } finally {
            catalogLock.unlock();
        }
    }

    private static int issuerRank(Ipo ipo, String term) {
        String symbol = ipo.symbol() == null ? "" : ipo.symbol().toLowerCase(Locale.ROOT);
        String name = ipo.name() == null ? "" : ipo.name().toLowerCase(Locale.ROOT);
        if (symbol.equals(term)) return 0;
        if (symbol.startsWith(term) || name.startsWith(term)) return 1;
        return symbol.contains(term) || name.contains(term) ? 2 : 3;
    }

    private record IssuerMatch(Ipo ipo, int rank) {}

    private Page<Ipo> browse(List<String> statuses, String issueType, int page, int records)
            throws IOException, InterruptedException {
        var items = new ArrayList<Ipo>();
        long first = (long) (page - 1) * records;
        long total = 0;
        for (String status : statuses) {
            var initial = listPage(status, issueType, 1, records);
            long from = Math.max(0, first - total);
            long to = Math.min(initial.totalRecords(), first + records - total);
            for (long offset = from; offset < to;) {
                int upstreamPage = Math.toIntExact(offset / records + 1);
                var batch = upstreamPage == 1 ? initial : listPage(status, issueType, upstreamPage, records);
                int start = (int) (offset % records);
                int end = (int) Math.min(batch.items().size(), start + to - offset);
                if (start >= end) break;
                items.addAll(batch.items().subList(start, end));
                offset += end - start;
                if (end < records) break;
            }
            total += initial.totalRecords();
        }
        return page(items, page, records, total);
    }

    private Page<Ipo> search(List<String> statuses, String issueType, String term, int page, int records)
            throws IOException, InterruptedException {
        var items = new ArrayList<Ipo>();
        long first = (long) (page - 1) * records;
        long total = 0;
        for (String status : statuses) {
            var batch = listPage(status, issueType, 1, MAX_RECORDS);
            int pageCount = batch.totalPages();
            for (int current = 1; current <= Math.max(1, pageCount); current++) {
                if (current > 1) batch = listPage(status, issueType, current, MAX_RECORDS);
                for (var ipo : batch.items()) {
                    if (!matches(ipo, term)) continue;
                    if (total >= first && items.size() < records) items.add(ipo);
                    total++;
                }
            }
        }
        return page(items, page, records, total);
    }

    private static boolean matches(Ipo ipo, String term) {
        return Arrays.asList(ipo.name(), ipo.symbol(), ipo.industry()).stream().filter(Objects::nonNull)
                .anyMatch(field -> field.toLowerCase(Locale.ROOT).contains(term));
    }

    private Page<Ipo> listPage(String status, String issueType, int page, int records) throws IOException, InterruptedException {
        String path = "/v2/ipos?status=" + status + (issueType.isEmpty() ? "" : "&issue_type=" + issueType)
                + "&page_number=" + page + "&records=" + records;
        long started = System.nanoTime();
        var span = telemetry.flow("market.ipo.refresh").start();
        try (var scope = span.openScope()) {
            return upstreamPage(client.ipoResponse(path, trackerToken, true), page, records, UpstoxIpos::ipo);
        } catch (IOException | InterruptedException | RuntimeException failure) {
            span.error(failure);
            throw failure;
        } finally {
            span.stop();
            telemetry.ipoRefresh.record(System.nanoTime() - started, java.util.concurrent.TimeUnit.NANOSECONDS);
        }
    }

    Detail detail(String id) {
        var result = fetchDetail(id);
        events.publishEvent(result);
        return result;
    }

    public Detail fetchDetail(String id) {
        if (!id.matches("[a-z0-9][a-z0-9-]{0,159}") || "orders".equals(id)) throw badRequest("Invalid IPO ID.");
        return read(trackerToken, () -> {
            var result = detail(client.ipoResponse("/v2/ipos/" + id, trackerToken, false).path("data"));
            if (!id.equals(result.ipo().id())) throw new IOException("Mismatched IPO");
            return result;
        });
    }

    public Page<Application> applications(String token, int page, int records) {
        validatePage(page, records);
        return read(token, () -> upstreamPage(client.ipoResponse(
                "/v2/ipos/orders?page_number=" + page + "&records=" + records, token, true), page, records, UpstoxIpos::application));
    }

    private static <T> Page<T> upstreamPage(JsonNode body, int page, int records, Function<JsonNode, T> map)
            throws IOException {
        var meta = body.path("meta_data").path("page");
        Long totalRecords = quantity(meta, "total_records", true);
        Long totalPages = quantity(meta, "total_pages", true);
        var rows = body.path("data");
        if (!rows.isArray() || totalRecords == null || totalPages == null || totalPages >= Integer.MAX_VALUE
                || !Objects.equals(quantity(meta, "page_number", false), (long) page)
                || !Objects.equals(quantity(meta, "records", true), (long) rows.size())
                || rows.size() > records || rows.size() > totalRecords
                || (totalRecords > 0 && totalPages != (totalRecords - 1) / records + 1)) {
            throw new IOException("Invalid Upstox IPO pagination");
        }
        var items = new ArrayList<T>();
        for (var row : rows) {
            T item = map.apply(row);
            if (item == null) throw new IOException("Incomplete Upstox IPO record");
            items.add(item);
        }
        return new Page<>(List.copyOf(items), page, totalPages.intValue(), totalRecords,
                "partial_success".equals(body.path("status").asText()));
    }

    private static <T> Page<T> page(List<T> items, int page, int records, long count) {
        return new Page<>(List.copyOf(items), page, Math.toIntExact(count == 0 ? 0 : (count - 1) / records + 1),
                count, false);
    }

    private static Ipo ipo(JsonNode row) {
        String id = text(row, "id");
        if (id == null || !id.matches("[a-z0-9][a-z0-9-]{0,159}")) return null;
        var min = decimal(row, "minimum_price", false);
        var max = decimal(row, "maximum_price", false);
        boolean hasBand = min != null && max != null && min.compareTo(max) <= 0;
        var timeline = row.path("timeline");
        var start = date(row, "bidding_start_date");
        var end = date(row, "bidding_end_date");
        var status = row.path("status").asText("");
        return new Ipo(id, text(row, "name"), text(row, "symbol"), text(row, "industry"), STATUSES.contains(status) ? status : null,
                issueType(row), hasBand ? plain(min) : null, hasBand ? plain(max) : null,
                start == null ? date(timeline, "application_start_date") : start,
                end == null ? date(timeline, "application_end_date") : end,
                plain(decimal(row, "total_subscription", true)));
    }

    private static Detail detail(JsonNode row) throws IOException {
        var ipo = ipo(row);
        if (ipo == null) throw new IOException("Incomplete Upstox IPO detail");
        var timeline = row.path("timeline");
        var maximum = decimal(row, "maximum_price", false);
        var minimum = quantity(row, "minimum_quantity", false);
        var bid = maximum == null || minimum == null ? null : maximum.multiply(BigDecimal.valueOf(minimum));
        String exchange = text(row, "listing_exchange");
        var exchanges = exchange == null ? List.<String>of()
                : Arrays.stream(exchange.split(",")).map(String::strip).filter(value -> !value.isEmpty()).distinct().toList();
        var source = row.path("registrar_info");
        var website = link(source, "website");
        var registrar = source.isObject() ? new Registrar(text(source, "name"), website, text(source, "contact_name"),
                text(source, "email"), text(source, "contact_number"), allotmentLookup(website)) : null;
        return new Detail(ipo, quantity(row, "lot_size", false), minimum, plain(bid),
                plain(decimal(row, "issue_size", false)), exchanges, time(row, "daily_start_time"), time(row, "daily_end_time"),
                date(timeline, "allotment_date"), date(timeline, "listing_date"), plain(decimal(row, "listing_price", false)),
                registrar, link(row, "rhp_url"), link(row, "drhp_url"));
    }

    private static String allotmentLookup(String website) {
        if (website == null) return null;
        return switch (URI.create(website).getHost().toLowerCase(Locale.ROOT)) {
            case "skylinerta.com", "www.skylinerta.com" -> "https://www.skylinerta.com/ipo.php";
            case "kfintech.com", "www.kfintech.com", "ris.kfintech.com" -> "https://ris.kfintech.com/ipostatus/";
            case "in.mpms.mufg.com", "linkintime.co.in", "www.linkintime.co.in" ->
                    "https://in.mpms.mufg.com/Initial_Offer/public-issues.html";
            case "bigshareonline.com", "www.bigshareonline.com" -> "https://ipo.bigshareonline.com/ipo_status.html";
            default -> null;
        };
    }

    private static Application application(JsonNode row) {
        String id = text(row, "order_id");
        if (id == null) return null;
        String order = row.path("order_status").asText("");
        var mandate = switch (row.path("payment_status").asText("")) {
            case "pending" -> MandateStatus.PENDING;
            case "mandate_accepted" -> MandateStatus.APPROVED;
            default -> MandateStatus.UNKNOWN;
        };
        var status = switch (row.path("status").asText("")) {
            case "application_deleted" -> ApplicationStatus.CANCELLED;
            case "ipo_allotted" -> ApplicationStatus.ALLOTTED;
            case "ipo_not_allotted" -> ApplicationStatus.NOT_ALLOTTED;
            default -> switch (order) {
                case "allotted" -> ApplicationStatus.ALLOTTED;
                case "not_allotted" -> ApplicationStatus.NOT_ALLOTTED;
                case "success" -> ApplicationStatus.PENDING_ALLOTMENT;
                default -> "awaiting_mandate".equals(row.path("status").asText()) || mandate == MandateStatus.PENDING
                        ? ApplicationStatus.AWAITING_MANDATE : ApplicationStatus.UNKNOWN;
            };
        };
        var bids = new ArrayList<Long>();
        for (var bid : row.path("bids")) {
            Long quantity = quantity(bid, "quantity", false);
            if (quantity != null) bids.add(quantity);
        }
        Long allotted = quantity(row, "units_allotted", true);
        if (Long.valueOf(0).equals(allotted) && status != ApplicationStatus.NOT_ALLOTTED
                && status != ApplicationStatus.ALLOTTED) allotted = null;
        return new Application(id, text(row, "id"), text(row, "symbol"), issueType(row),
                applicationDate(text(row, "created_at")), status, mandate, List.copyOf(bids), allotted);
    }

    private static String issueType(JsonNode row) {
        String type = row.path("issue_type").asText("");
        return "regular".equals(type) || "sme".equals(type) ? type : null;
    }

    private static LocalDate applicationDate(String value) {
        if (value == null) return null;
        try {
            return OffsetDateTime.parse(value).atZoneSameInstant(UpstoxMarketState.IST).toLocalDate();
        } catch (DateTimeParseException noOffset) {
            try {
                return LocalDateTime.parse(value).toLocalDate();
            } catch (DateTimeParseException invalid) {
                return null;
            }
        }
    }

    private static String text(JsonNode node, String field) {
        var value = node.path(field);
        if (!value.isString()) return null;
        String text = value.asText().strip();
        return text.isEmpty() ? null : text;
    }

    private static LocalDate date(JsonNode node, String field) {
        String value = text(node, field);
        try {
            return value == null ? null : LocalDate.parse(value);
        } catch (DateTimeParseException invalid) {
            return null;
        }
    }

    private static String time(JsonNode node, String field) {
        String value = text(node, field);
        try {
            return value == null ? null : LocalTime.parse(value).toString();
        } catch (DateTimeParseException invalid) {
            return null;
        }
    }

    private static String link(JsonNode node, String field) {
        String value = text(node, field);
        if (value == null) return null;
        try {
            var uri = URI.create(value);
            if (uri.getHost() != null && uri.getUserInfo() == null
                    && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) {
                return uri.toASCIIString();
            }
        } catch (IllegalArgumentException invalid) {
            return null;
        }
        return null;
    }

    private static Long quantity(JsonNode node, String field, boolean allowZero) {
        var value = node.path(field);
        if (!value.isIntegralNumber() || !value.canConvertToLong()) return null;
        long number = value.asLong();
        return number >= (allowZero ? 0 : 1) ? number : null;
    }

    private static BigDecimal decimal(JsonNode node, String field, boolean allowZero) {
        var value = node.path(field);
        if (!value.isNumber() && !value.isString()) return null;
        try {
            var number = value.isNumber() ? value.decimalValue() : new BigDecimal(value.asText().strip());
            if (number.precision() > 30 || Math.abs((long) number.scale()) > 30) return null;
            return number.signum() >= (allowZero ? 0 : 1) ? number : null;
        } catch (NumberFormatException invalid) {
            return null;
        }
    }

    private static String plain(BigDecimal value) {
        return value == null ? null : value.stripTrailingZeros().toPlainString();
    }

    private static void validatePage(int page, int records) {
        if (page < 1 || records < 1 || records > MAX_RECORDS) throw badRequest("Invalid IPO pagination.");
    }

    private static ResponseStatusException badRequest(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    private <T> T read(String token, Read<T> request) {
        if (token.isBlank() || token.chars().anyMatch(character -> character < 33 || character > 126)) throw reconnect();
        try {
            return request.load();
        } catch (UpstoxClient.ProviderResponse failure) {
            if (failure.status == 401 || "UDAPI100050".equals(failure.code)) throw reconnect();
            if (failure.status == 404 || (failure.status == 400 && "UDAPI100500".equals(failure.code))) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "IPO not found.");
            }
            if (failure.status == 403) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Upstox denied IPO access.");
            if (failure.status == 429) {
                if (trackerToken.equals(token)) discoveryPausedUntil = Instant.now().plusSeconds(Math.max(60, failure.retryAfter));
                throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Upstox IPO rate limit reached.");
            }
            throw unavailable();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw unavailable();
        } catch (IOException failure) {
            throw unavailable();
        }
    }

    private static ResponseStatusException reconnect() {
        return new ResponseStatusException(HttpStatus.PRECONDITION_FAILED, "Reconnect Upstox with a current OAuth access token.");
    }

    private static ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Upstox IPO data is unavailable.");
    }

    @FunctionalInterface
    private interface Read<T> {
        T load() throws IOException, InterruptedException;
    }
}
