package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;

import java.time.LocalDate;
import java.time.format.*;
import java.util.*;
import java.util.regex.Pattern;

final class FinancialTableDetector {
    private static final Pattern DATE = Pattern.compile("(?i)\\b(?:(three|six|nine|twelve) months? ended|year ended|as (?:at|on))\\s+([a-z]+ \\d{1,2},? 20\\d\\d)");
    private static final Pattern FY = Pattern.compile("(?i)\\b(?:fy|fiscal(?: year)?)\\s*(20\\d\\d)(?:[-–/](\\d{2,4}))?");
    private static final Pattern UNIT = Pattern.compile("(?i)(?:(?:₹|INR|Rs\\.?|amount)\\s*(?:in\\s*)?)?(?:thousands?|lakhs?|crores?|millions?|billions?)\\b|₹|\\b(?:INR|USD|per share|number of shares|ratio|quantity)\\b|%");
    private static final Pattern BULLET = Pattern.compile("(?i)\\(?(?:\\d{1,3}|[a-z]|[ivxlcdm]{1,6})[.)]");
    private final ExtractionProperties.Tables config;
    private Table previous;

    FinancialTableDetector(ExtractionProperties.Tables config) { this.config = config; }

    static List<Period> periods(String label) {
        var periods = new ArrayList<Period>();
        var matcher = DATE.matcher(label);
        while (matcher.find()) {
            try {
                var fmt = new DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern("MMMM d yyyy").toFormatter(Locale.ENGLISH);
                var end = LocalDate.parse(matcher.group(2).replace(",", ""), fmt);
                int months = switch (Objects.toString(matcher.group(1), "").toLowerCase(Locale.ROOT)) {
                    case "three" -> 3;
                    case "six" -> 6;
                    case "nine" -> 9;
                    default -> matcher.group().toLowerCase(Locale.ROOT).startsWith("as ") ? 0 : 12;
                };
                periods.add(new Period(matcher.group(), end.getYear() + (end.getMonthValue() > 3 ? 1 : 0),
                        months == 0 ? null : end.plusDays(1).minusMonths(months), end, months,
                        months == 0 ? "POINT" : months == 12 ? "ANNUAL" : "INTERIM", .92));
            } catch (DateTimeParseException ignored) { /* not a calendar date */ }
        }
        matcher = FY.matcher(label);
        while (matcher.find()) {
            int year = Integer.parseInt(matcher.group(1));
            if (matcher.group(2) != null) year = year / 100 * 100 + Integer.parseInt(matcher.group(2)) % 100;
            periods.add(new Period(matcher.group(), year, null, null, 12, "ANNUAL", .8));
        }
        return periods;
    }

    static List<Unit> units(String text, String scope, int row, int column) {
        var units = new ArrayList<Unit>();
        var match = UNIT.matcher(text);
        while (match.find() && units.size() < 8) {
            var label = match.group().toLowerCase(Locale.ROOT);
            String value = switch (label) {
                case "₹", "inr" -> "INR";
                case "%" -> "PERCENTAGE";
                case "usd", "per share", "number of shares", "ratio", "quantity" -> label.toUpperCase(Locale.ROOT).replace(' ', '_');
                default -> "INR_" + label.replaceFirst("^.*?(thousand|lakh|crore|million|billion)s?$", "$1").toUpperCase(Locale.ROOT);
            };
            units.add(new Unit(match.group(), value, scope, row, column));
        }
        return units;
    }

    static TableType classify(String title) {
        String s = SectionDetector.normalize(title);
        String[] patterns = {"balance sheet|assets and liabilities", "profit and loss|income statement", "cash flow",
                "performance indicator|kpi", "financial ratio", "revenue segment|segment revenue", "geographic",
                "customer", "supplier", "borrowing|indebtedness", "utilisation|utilization of funds|objects of",
                "capital structure", "shareholding", "peer", "promoter", "litigation", "capacity", "related party"};
        for (int i = 0; i < patterns.length; i++) if (Pattern.compile(patterns[i]).matcher(s).find()) return TableType.values()[i];
        return TableType.OTHER;
    }

    private static boolean numeric(String value) {
        return value.matches("^[₹+(.\\-− ]*\\d[\\d., %)*†\\-]*$");
    }

    List<Table> detect(Page p, List<Section> sections) {
        if (sections.stream().anyMatch(s -> s.sectionType == SectionType.TABLE_OF_CONTENTS
                && s.startPage <= p.pageNumber && s.endPage >= p.pageNumber)) return List.of();
        var lines = new ArrayList<List<Block>>();
        for (Block b : p.layout()) {
            if (p.excluded.contains(b.order())) continue;
            if (lines.isEmpty() || !PdfPageReader.sameRow(lines.getLast().getFirst(), b)) lines.add(new ArrayList<>());
            var row = lines.getLast();
            // Coalesce OCR words within a cell.
            if (!row.isEmpty() && b.confidence() != null && b.box().x() - row.getLast().box().right() < 7) {
                Block first = row.removeLast();
                Box box = new Box(first.box().x(), first.box().y(), b.box().right() - first.box().x(), first.box().height());
                b = new Block(first.order(), first.text() + " " + b.text(), box, "", 0, false, b.confidence());
            }
            row.add(b);
        }
        // Vertically centred labels can sit between the two lines of a wrapped period header.
        for (int i = 1; i + 1 < lines.size(); i++) {
            var center = lines.get(i);
            var top = lines.get(i - 1);
            var bottom = lines.get(i + 1);
            if (center.size() == 1 && center.getFirst().text().equalsIgnoreCase("particulars")
                    && top.size() == bottom.size() && top.getFirst().box().x() > center.getFirst().box().right()
                    && bottom.getFirst().box().y() - top.getFirst().box().y() < 24) {
                center.addAll(top);
                lines.remove(i - 1);
                i--;
            }
        }
        List<Table> found = new ArrayList<>();
        for (int i = 0; i < lines.size();) {
            var firstLine = lines.get(i);
            if (firstLine.size() < 2 || firstLine.size() == 2 &&
                    BULLET.matcher(firstLine.getFirst().text()).matches()) {
                i++;
                continue;
            }
            int start = i++, aligned = 1;
            while (i < lines.size()) {
                var row = lines.get(i);
                var before = lines.get(i - 1);
                if (row.getFirst().text().matches("(?i)particulars|sr[.]? no[.]?") && aligned >= 2) break;
                if (row.getFirst().box().y() - before.getFirst().box().y() > 40) break;
                if (row.size() == 2 && BULLET.matcher(row.getFirst().text()).matches()) break;
                if (row.size() < 2) {
                    var only = row.getFirst();
                    boolean continuation = before.size() > 1 && before.stream().skip(1).anyMatch(b ->
                            Math.abs(b.box().x() - only.box().x()) < 18);
                    boolean wrappedHeader = i == start + 1 && only.bold() && only.text().length() < 36;
                    boolean marker = only.text().matches("[*†‡]{1,4}") && i + 1 < lines.size()
                            && lines.get(i + 1).size() > 1;
                    if (!marker && !continuation && !wrappedHeader && (i + 1 == lines.size() || lines.get(i + 1).size() < 2
                            || only.bold() || only.text().length() > 75 || only.text().startsWith("*"))) break;
                }
                if (row.size() > 1) aligned++;
                i++;
            }
            if (aligned < 2) continue;
            var region = lines.subList(start, i);
            long numericRows = region.stream().filter(row -> row.stream().anyMatch(b -> numeric(b.text()))).count();
            boolean header = region.getFirst().stream().anyMatch(b -> b.text().equalsIgnoreCase("particulars"));
            if (numericRows <= 1 && aligned <= 3 && !header && firstLine.size() >= 6
                    && firstLine.stream().noneMatch(Block::bold)) continue;
            if (!header && numericRows == 0 && (aligned < 3 || p.rulingLines < 4 &&
                    region.stream().flatMap(Collection::stream).filter(b -> b.text().length() > 35).count() > aligned)) continue;
            String context = String.join(" ", lines.subList(Math.max(0, start - 2), start).stream()
                    .filter(l -> l.size() == 1).map(l -> l.getFirst().text()).filter(t -> t.length() < 160).toList());
            for (int offset = 0; offset < region.size(); offset += 120) {
                var chunk = region.subList(offset, Math.min(offset + 120, region.size()));
                Table t = build(p, sections, chunk, context, numericRows, found.size());
                if (previous != null && config.detectContinuations() && previous.columnCount == t.columnCount &&
                        (offset > 0 || previous.endPage + 1 == t.startPage && Objects.equals(t.sectionId, previous.sectionId)
                                && (t.headers.equals(previous.headers) && !t.headers.isEmpty()
                                || t.box.y() < p.height * .2 && t.tableType == previous.tableType))) {
                    t.continuationOf = previous.id;
                }
                previous = t;
                found.add(t);
            }
        }
        return found;
    }

    private Table build(Page p, List<Section> sections, List<List<Block>> rows, String context, long numericRows, int index) {
        Table t = new Table();
        t.id = p.extractionRunId + "-t" + p.pageNumber + "-" + index;
        t.ipoId = p.ipoId;
        t.documentId = p.documentId;
        t.extractionRunId = p.extractionRunId;
        t.startPage = t.endPage = p.pageNumber;
        t.startBlock = rows.getFirst().getFirst().order();
        t.extractionMethod = p.extractionMethod;
        t.rulingEvidence = p.rulingLines >= 4;
        String heading = "";
        for (var s : sections) if (s.contains(p.pageNumber, t.startBlock)) {
            t.sectionId = s.id;
            heading = s.title;
            s.tableCount++;
        }
        t.title = !context.isBlank() ? context : !heading.isEmpty() ? heading : "Table on page " + p.pageNumber;
        t.tableType = classify(t.title + " " + heading);
        t.units.addAll(units(context, "TABLE", -1, -1));
        t.periods.addAll(periods(context));
        // Use the most frequent row width. Keep sparse cells at their nearest observed column.
        Map<Integer, Integer> widths = new TreeMap<>();
        for (var row : rows) if (row.size() > 1) widths.merge(row.size(), 1, Integer::sum);
        t.columnCount = widths.entrySet().stream().max(Map.Entry.comparingByValue()).map(Map.Entry::getKey).orElse(1);
        var template = rows.stream().filter(r -> r.size() == t.columnCount).findFirst().orElse(rows.getFirst());
        if (rows.size() > 1 && rows.get(1).size() == 1 && rows.get(1).getFirst().bold()) {
            for (int col = 0; col < rows.getFirst().size(); col++) {
                String combined = rows.getFirst().get(col).text() + " " + rows.get(1).getFirst().text();
                t.periods.addAll(periods(combined.replaceAll("(?i)ended on ", "ended ")));
            }
        }
        float x = Float.MAX_VALUE, y = x, right = 0, bottom = 0;
        int matches = 0, count = 0;
        boolean headers = true;
        for (var row : rows) {
            var cells = new ArrayList<Cell>();
            if (row.size() != t.columnCount) t.warnings.add("UNRESOLVED_TABLE");
            if (row.stream().skip(1).anyMatch(b -> numeric(b.text()) && !b.text().matches("20\\d\\d"))) headers = false;
            for (var b : row) {
                Box box = b.box();
                x = Math.min(x, box.x());
                right = Math.max(right, box.right());
                y = Math.min(y, box.y());
                bottom = Math.max(bottom, box.bottom());
                int column = cells.size();
                float distance = Float.MAX_VALUE;
                for (int j = 0; j < template.size(); j++) {
                    Box anchor = template.get(j).box();
                    float gap = Math.min(Math.abs(box.x() - anchor.x()), Math.abs(box.right() - anchor.right()));
                    if (gap < distance) {
                        distance = gap;
                        if (row.size() != t.columnCount) column = j;
                    }
                }
                if (distance < 10) matches++;
                count++;
                if (headers && t.rowCount < 5) {
                    t.headers.add(b.text());
                    if (t.periods.size() < 100) t.periods.addAll(periods(b.text()));
                }
                if (t.units.size() < 200) t.units.addAll(units(b.text(), headers ? "COLUMN" : "ROW", t.rowCount, column));
                cells.add(new Cell(p.pageNumber, t.rowCount, column, b.text(), FinancialText.clean(b.text(), true),
                        config.preserveCoordinates() ? box : null));
            }
            t.rows.add(cells);
            t.rowCount++;
        }
        t.box = new Box(x, y, right - x, bottom - y);
        t.confidence = (t.rulingEvidence ? .3 : .25) + .4 * matches / count + (numericRows > 1 ? .2 : 0) + (t.periods.isEmpty() ? 0 : .1);
        if (t.confidence < config.minimumConfidence() || matches < count * .7 || t.columnCount < 2)
            t.warnings.add("UNRESOLVED_TABLE");
        for (var period : t.periods) {
            if (period.end() != null && t.periods.stream().anyMatch(other -> period.end().equals(other.end())
                    && period.kind().equals(other.kind()) && !Objects.equals(period.months(), other.months()))) {
                t.warnings.add("CONFLICTING_PERIODS");
                break;
            }
        }
        if (t.units.isEmpty() && t.tableType != TableType.OTHER) t.warnings.add("UNKNOWN_FINANCIAL_UNIT");
        t.reviewRequired = !t.warnings.isEmpty();
        return t;
    }
}
