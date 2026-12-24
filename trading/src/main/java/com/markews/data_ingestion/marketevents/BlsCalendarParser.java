package com.markews.data_ingestion.marketevents;

import static com.markews.data_ingestion.marketevents.MarketEvent.EASTERN;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

final class BlsCalendarParser {
    private static final DateTimeFormatter DATE = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter DATE_TIME =
        DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss").withResolverStyle(ResolverStyle.STRICT);
    private static final Pattern RELEASE = Pattern.compile(
        "^(Consumer Price Index|Producer Price Index|(?:The )?Employment Situation)"
            + "(?: for ((?:January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}))?$",
        Pattern.CASE_INSENSITIVE);
    private static final Set<String> EVENT_FIELDS = Set.of("UID", "SUMMARY", "DTSTART", "DTEND", "STATUS");
    private static final Set<String> EASTERN_IDS =
        Set.of("America/New_York", "US/Eastern", "US-Eastern", "Eastern Standard Time");

    private BlsCalendarParser() {}

    static List<MarketEvent> parse(String feed, Instant verifiedAt) {
        if (feed == null || feed.isBlank()) throw new IllegalArgumentException("Empty BLS feed");
        List<MarketEvent> events = new ArrayList<>();
        Set<String> keys = new HashSet<>();
        var sections = new ArrayDeque<String>();
        var properties = new HashMap<String, Property>();
        boolean closed = false;
        String unfolded = feed.replaceFirst("^\uFEFF", "").replaceAll("\\r?\\n[ \\t]", "");
        for (String line : unfolded.split("\\R")) {
            if (line.isBlank()) continue;
            Property property = Property.parse(line);
            String name = property.name();
            String value = property.value();
            if (closed || (sections.isEmpty() && (!name.equals("BEGIN") || !value.equals("VCALENDAR")))) {
                throw new IllegalArgumentException("Expected one BLS VCALENDAR");
            }
            if (name.equals("BEGIN")) {
                if (value.equals("VCALENDAR") && !sections.isEmpty()
                    || value.equals("VEVENT") && !"VCALENDAR".equals(sections.peek())) {
                    throw new IllegalArgumentException("Invalid BLS calendar component: " + value);
                }
                sections.push(value);
            } else if (name.equals("END")) {
                if (!value.equals(sections.poll())) throw new IllegalArgumentException("Unbalanced BLS calendar");
                if (value.equals("VEVENT")) {
                    MarketEvent event = readEvent(properties, verifiedAt);
                    if (event != null) {
                        if (!keys.add(event.eventKey())) throw new IllegalArgumentException("Duplicate BLS UID");
                        events.add(event);
                    }
                    properties.clear();
                }
                closed = sections.isEmpty();
            } else if ("VEVENT".equals(sections.peek()) && EVENT_FIELDS.contains(name)) {
                if (properties.putIfAbsent(name, property) != null) {
                    throw new IllegalArgumentException("Duplicate BLS property: " + name);
                }
            }
        }
        if (!closed || events.isEmpty()) {
            throw new IllegalArgumentException("Incomplete BLS calendar or no supported releases");
        }
        return events;
    }

    private static MarketEvent readEvent(Map<String, Property> properties, Instant verifiedAt) {
        String uid = required(properties, "UID").value();
        String title = unescape(required(properties, "SUMMARY").value()).strip();
        Property start = required(properties, "DTSTART");
        var release = RELEASE.matcher(title);
        if (!release.matches()) return null;

        String schedule;
        MarketEvent.Category category;
        switch (release.group(1).toLowerCase(Locale.ROOT)) {
            case "consumer price index" -> { category = MarketEvent.Category.CPI; schedule = "cpi"; }
            case "producer price index" -> { category = MarketEvent.Category.PPI; schedule = "ppi"; }
            default -> { category = MarketEvent.Category.EMPLOYMENT; schedule = "empsit"; }
        }
        String value = start.value();
        LocalDate date;
        Instant instant = null;
        Instant endsAt = null;
        ZoneId zone = sourceZone(start);
        if ("DATE".equalsIgnoreCase(start.parameter("VALUE")) || value.matches("[0-9]{8}")) {
            date = LocalDate.parse(value, DATE);
        } else {
            instant = timedInstant(start, zone);
            date = instant.atZone(zone).toLocalDate();
            var end = properties.get("DTEND");
            if (end != null) {
                endsAt = timedInstant(end, end.parameter("TZID") == null ? zone : sourceZone(end));
                if (!endsAt.isAfter(instant)) throw new IllegalArgumentException("Invalid BLS event end");
            }
        }
        Property status = properties.get("STATUS");
        String id = unescape(uid);
        return new MarketEvent("BLS:" + id, MarketEvent.Source.BLS, id, title, MarketEvent.Country.US, category,
            release.group(2), date.toString(), instant, zone.getId(),
            status == null ? MarketEvent.Status.CONFIRMED : MarketEvent.Status.valueOf(status.value()),
            "https://www.bls.gov/schedule/news_release/" + schedule + ".htm", verifiedAt,
            instant == null ? date.toString() : instant.atZone(MarketEvent.IST).toLocalDate().toString(),
            null, endsAt, null, null, null, null, null, null);
    }

    private static ZoneId sourceZone(Property property) {
        String tzid = property.parameter("TZID");
        return tzid == null || EASTERN_IDS.contains(tzid) ? EASTERN : ZoneId.of(tzid);
    }

    private static Instant timedInstant(Property property, ZoneId zone) {
        String value = property.value();
        if (value.endsWith("Z")) return LocalDateTime.parse(value.substring(0, value.length() - 1), DATE_TIME).toInstant(ZoneOffset.UTC);
        return LocalDateTime.parse(value, DATE_TIME).atZone(zone).toInstant();
    }

    private static Property required(Map<String, Property> properties, String name) {
        Property property = properties.get(name);
        if (property == null || property.value().isBlank()) {
            throw new IllegalArgumentException("Missing BLS " + name);
        }
        return property;
    }

    private static String unescape(String text) {
        return Pattern.compile("\\\\([nN,;\\\\])").matcher(text)
            .replaceAll(match -> java.util.regex.Matcher.quoteReplacement(
                match.group(1).equalsIgnoreCase("n") ? " " : match.group(1)));
    }

    private record Property(String name, List<String> parameters, String value) {
        static Property parse(String line) {
            boolean quoted = false;
            List<String> parts = new ArrayList<>();
            int start = 0;
            for (int i = 0; i < line.length(); i++) {
                char ch = line.charAt(i);
                if (ch == '"') quoted = !quoted;
                if (quoted) continue;
                if (ch == ';' || ch == ':') {
                    parts.add(line.substring(start, i));
                    start = i + 1;
                    if (ch == ':') {
                        String name = parts.getFirst().toUpperCase(Locale.ROOT);
                        if (!name.matches("[A-Z0-9-]+")) break;
                        return new Property(name, parts.subList(1, parts.size()), line.substring(start));
                    }
                }
            }
            throw new IllegalArgumentException("Invalid BLS calendar content line");
        }

        String parameter(String key) {
            String prefix = key + "=";
            return parameters.stream().filter(param -> param.regionMatches(true, 0, prefix, 0, prefix.length()))
                .findFirst().map(param -> param.substring(prefix.length()).replace("\"", "")).orElse(null);
        }
    }
}
