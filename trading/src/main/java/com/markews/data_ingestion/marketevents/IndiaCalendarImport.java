package com.markews.data_ingestion.marketevents;

import static com.markews.data_ingestion.marketevents.MarketEvent.IST;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.stream.Stream;
import java.util.regex.Pattern;

public final class IndiaCalendarImport {
    private static final List<String> HEADER =
        List.of("eventKey", "source", "title", "category", "referencePeriod", "eventDate", "timeIST", "status", "sourceUrl");
    private static final List<String> MARKET_HEADER = Stream.concat(HEADER.stream().map(column ->
        column.equals("timeIST") ? "sourceTime" : column), Stream.of("timing", "endDate", "sourceTimezone", "ticker")).toList();
    private static final Pattern FIELD = Pattern.compile("(?:\"((?:[^\"]|\"\")*)\"|([^\",]*))(,|$)");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm").withResolverStyle(ResolverStyle.STRICT);
    private static final EnumSet<MarketEvent.Category> MOSPI_CATEGORIES =
        EnumSet.of(MarketEvent.Category.CPI, MarketEvent.Category.GDP, MarketEvent.Category.IIP);

    private IndiaCalendarImport() {}

    public static int importFile(Path path, MarketEventRepository repository) throws IOException {
        Instant now = Instant.now();
        var events = parse(Files.readAllLines(path, StandardCharsets.UTF_8), now);
        repository.apply(events, now);
        return events.size();
    }

    static List<MarketEvent> parse(List<String> lines, Instant verifiedAt) {
        var header = lines.isEmpty() ? List.of() : fields(lines.getFirst().replaceFirst("^\uFEFF", ""));
        boolean expanded = header.equals(MARKET_HEADER);
        if (!expanded && !header.equals(HEADER)) {
            throw new IllegalArgumentException("CSV header must match a reviewed calendar template");
        }
        var events = new ArrayList<MarketEvent>();
        var keys = new HashSet<String>();
        for (int i = 1; i < lines.size(); i++) {
            if (lines.get(i).isBlank()) continue;
            try {
                MarketEvent event = readEvent(fields(lines.get(i)), verifiedAt, expanded);
                if (!keys.add(event.eventKey())) throw new IllegalArgumentException("duplicate eventKey");
                events.add(event);
            } catch (RuntimeException e) {
                throw new IllegalArgumentException("CSV line " + (i + 1) + ": " + e.getMessage(), e);
            }
        }
        if (events.isEmpty()) throw new IllegalArgumentException("CSV contains no events");
        return events;
    }

    private static List<String> fields(String line) {
        var fields = new ArrayList<String>();
        var matcher = FIELD.matcher(line);
        int start = 0;
        while (matcher.find(start) && matcher.start() == start) {
            fields.add((matcher.group(1) == null ? matcher.group(2) : matcher.group(1).replace("\"\"", "\"")).strip());
            if (matcher.group(3).isEmpty()) return fields;
            start = matcher.end();
        }
        throw new IllegalArgumentException("invalid CSV quoting");
    }

    private static MarketEvent readEvent(List<String> fields, Instant verifiedAt, boolean expanded) {
        if (fields.size() != (expanded ? MARKET_HEADER.size() : HEADER.size())) {
            throw new IllegalArgumentException("incorrect number of columns");
        }
        String key = fields.get(0);
        if (!key.matches("[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}")) throw new IllegalArgumentException("invalid eventKey");
        var source = MarketEvent.Source.valueOf(fields.get(1));
        String title = fields.get(2);
        if (title.isBlank()) throw new IllegalArgumentException("title is required");
        var category = MarketEvent.Category.valueOf(fields.get(3));
        String referencePeriod = fields.get(4);
        String dateText = fields.get(5);
        if (!dateText.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            throw new IllegalArgumentException("eventDate must be YYYY-MM-DD");
        }
        var date = LocalDate.parse(dateText);
        String time = fields.get(6);
        var status = MarketEvent.Status.valueOf(fields.get(7));
        String url = fields.get(8);
        String officialDomain = switch (source) {
            case MOSPI -> MOSPI_CATEGORIES.contains(category) ? "mospi.gov.in" : null;
            case RBI -> category == MarketEvent.Category.MPC ? "rbi.org.in" : null;
            case FED -> switch (category) {
                case FED_DECISION, FED_MEETING, FED_MINUTES -> "federalreserve.gov";
                default -> null;
            };
            case NSE -> category == MarketEvent.Category.HOLIDAY ? "nseindia.com" : null;
            case BSE -> category == MarketEvent.Category.HOLIDAY ? "bseindia.com" : null;
            case MCX -> category == MarketEvent.Category.HOLIDAY ? "mcxindia.com" : null;
            case NYSE -> category == MarketEvent.Category.HOLIDAY ? "nyse.com" : null;
            case NASDAQ -> category == MarketEvent.Category.HOLIDAY ? "nasdaq.com" : null;
            case MSCI -> category == MarketEvent.Category.INDEX_REBALANCE ? "msci.com" : null;
            case EIA -> category == MarketEvent.Category.COMMODITIES ? "eia.gov" : null;
            case TCS -> category == MarketEvent.Category.EARNINGS ? "tcs.com" : null;
            default -> null;
        };
        if (officialDomain == null || !expanded && source != MarketEvent.Source.RBI && source != MarketEvent.Source.MOSPI) {
            throw new IllegalArgumentException("invalid calendar source and category combination");
        }
        var uri = URI.create(url);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null
            || !(host.equals(officialDomain) || host.endsWith("." + officialDomain))) {
            throw new IllegalArgumentException("sourceUrl must be an official HTTPS link");
        }
        var timing = expanded ? MarketEvent.Timing.valueOf(fields.get(9))
            : time.isEmpty() ? MarketEvent.Timing.TIME_TBD : MarketEvent.Timing.TIMED;
        String endDate = expanded && !fields.get(10).isEmpty() ? fields.get(10) : null;
        ZoneId zone = !expanded ? IST : fields.get(11).isEmpty() ? null : ZoneId.of(fields.get(11));
        if (timing == MarketEvent.Timing.TIMED ? time.isEmpty() || zone == null : !time.isEmpty()) {
            throw new IllegalArgumentException("TIMED events require sourceTime and sourceTimezone. Date-only events omit sourceTime.");
        }
        if (endDate != null && (timing != MarketEvent.Timing.ALL_DAY || !LocalDate.parse(endDate).isAfter(date))) {
            throw new IllegalArgumentException("endDate must be exclusive and after an ALL_DAY eventDate");
        }
        String exchange = switch (source) {
            case NSE, BSE, MCX, NYSE, NASDAQ -> source.name();
            case TCS -> "NSE";
            default -> null;
        };
        var country = switch (source) {
            case FED, NASDAQ, NYSE, EIA -> MarketEvent.Country.US;
            case MSCI -> MarketEvent.Country.GLOBAL;
            default -> MarketEvent.Country.IN;
        };
        String ticker = expanded && !fields.get(12).isEmpty() ? fields.get(12) : null;
        if (ticker != null && !ticker.matches("[A-Z0-9][A-Z0-9.&_-]{0,31}")) {
            throw new IllegalArgumentException("invalid ticker");
        }
        Instant start = time.isEmpty() ? null : date.atTime(LocalTime.parse(time, TIME)).atZone(zone).toInstant();
        return new MarketEvent(source + ":" + key, source, key, title, country, category,
            referencePeriod.isEmpty() ? null : referencePeriod, date.toString(), start, zone == null ? null : zone.getId(), status,
            url, verifiedAt, start == null ? date.toString() : start.atZone(IST).toLocalDate().toString(), timing,
            null, endDate, null, exchange, ticker, null, null);
    }
}
