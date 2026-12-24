package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.ExtractionData.SectionType.*;

import java.io.IOException;
import java.util.*;
import java.util.regex.Pattern;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineNode;
import org.springframework.core.io.ClassPathResource;

final class SectionDetector {
    static final ClassPathResource PATTERNS = new ClassPathResource("ipo-section-patterns.properties");
    private static final Pattern ENTRY = Pattern.compile("(?i)^(.{3,180}?)(?:[. …\\t]{2,}|\\s)(\\d{1,4}|[ivxlcdm]{1,7})$");
    private static final Pattern PREFIX = Pattern.compile("^(?:section|part) (?:[ivxlcdm]+|\\d+)\\b *");
    private static final Map<String, SectionType> names = aliases();
    private final ExtractionProperties.Sections config;
    private final Run run;
    final List<Section> sections = new ArrayList<>();
    final List<Hint> hints = new ArrayList<>();
    private final Map<Integer, String> printed = new HashMap<>();
    private final Map<Integer, Integer> first = new HashMap<>();
    private final Map<Integer, Integer> last = new HashMap<>();
    private final Map<String, Hint> byTitle = new HashMap<>();
    private final Set<Integer> contents = new HashSet<>();
    private final List<Section> stack = new ArrayList<>();

    record Hint(String title, String normalized, String label, int physical, int level, int page, int block) {}

    SectionDetector(Run run, ExtractionProperties.Sections config) {
        this.run = run;
        this.config = config;
    }

    private static Map<String, SectionType> aliases() {
        var map = new TreeMap<String, SectionType>();
        for (var type : SectionType.values()) map.put(normalize(type.name()), type);
        var props = new Properties();
        try (var input = PATTERNS.getInputStream()) { props.load(input); }
        catch (IOException e) { throw new IllegalStateException(e); }
        props.forEach((type, values) -> {
            for (var alias : values.toString().split("\\|")) map.put(normalize(alias), SectionType.valueOf(type.toString()));
        });
        return map;
    }

    static boolean knownHeading(String s) { return s.length() <= 180 && names.containsKey(normalize(s)); }

    static String normalize(String s) {
        String key = s.toLowerCase(Locale.ROOT).replace("&", " and ").replaceAll("[^a-z0-9]+", " ").trim();
        return PREFIX.matcher(key).replaceFirst("").replaceFirst("^\\d+ +", "");
    }

    void outline(PDDocument pdf) {
        try {
            var root = pdf.getDocumentCatalog().getDocumentOutline();
            if (root != null) walk(pdf, root, 1, new HashSet<>());
        } catch (IOException | RuntimeException malformed) { run.warnings.add("INVALID_OUTLINE"); }
    }

    private void walk(PDDocument pdf, PDOutlineNode parent, int level, Set<Object> seen) throws IOException {
        if (level > 8) return;
        for (var item = parent.getFirstChild(); item != null; item = item.getNextSibling()) {
            if (!seen.add(item.getCOSObject()) || seen.size() > 2000) return;
            var title = item.getTitle();
            var target = item.findDestinationPage(pdf);
            if (target != null && title != null && title.length() <= 180) {
                int number = pdf.getPages().indexOf(target) + 1;
                if (number > 0) hints.add(new Hint(title, normalize(title), null, number, level, 0, 0));
            }
            walk(pdf, item, level + 1, seen);
        }
    }

    void contents(Page p) {
        printed.put(p.pageNumber, p.printedPageNumber);
        first.put(p.pageNumber, p.layout().stream().map(Block::order).filter(i -> !p.excluded.contains(i)).findFirst().orElse(0));
        last.put(p.pageNumber, Math.max(0, p.layout().size() - 1));
        if (p.pageNumber > config.tocSearchPages()) return;
        var rows = PdfPageReader.text(p.layout(), p.excluded).lines().limit(500).map(String::strip).toList();
        boolean explicit = rows.stream().limit(4).anyMatch(s -> s.length() < 50 && names.get(normalize(s)) == TABLE_OF_CONTENTS);
        long entries = rows.stream().filter(s -> ENTRY.matcher(s).matches()).count();
        long leaders = rows.stream().filter(s -> s.contains("...") && ENTRY.matcher(s).matches()).count();
        boolean continuation = contents.contains(p.pageNumber - 1) && entries >= 3 && entries * 3 >= rows.size();
        if (!explicit && leaders < 2 && !continuation &&
                !(entries >= 3 && rows.stream().filter(s -> s.matches("(?i)^(section|part) .*")).count() >= 2)) return;
        contents.add(p.pageNumber);
        String pending = "";
        int level = 1;
        for (int i = 0; i < rows.size() && hints.size() < 4000; i++) {
            String line = rows.get(i);
            if (line.length() > 180 || names.get(normalize(line)) == TABLE_OF_CONTENTS) continue;
            var match = ENTRY.matcher(line);
            boolean major = line.matches("(?i)^(section|part) .*");
            if (match.matches()) {
                String title = match.group(1).strip();
                if (!pending.isEmpty() && names.containsKey(normalize(pending + " " + title))) title = pending + " " + title;
                hints.add(new Hint(title, normalize(title), match.group(2), 0, major ? 1 : level, p.pageNumber, i));
                pending = "";
            } else if (major || names.containsKey(normalize(line))) {
                hints.add(new Hint(line, normalize(line), null, 0, major ? 1 : level, p.pageNumber, i));
                pending = line;
            } else pending = line;
            if (major) level = 2;
        }
    }

    static boolean near(String a, String b) {
        if (Math.abs(a.length() - b.length()) > 1 || a.length() < 10) return false;
        int diff = 0;
        for (int i = 0, j = 0; i < a.length() && j < b.length();) {
            if (a.charAt(i) == b.charAt(j)) { i++; j++; }
            else {
                if (++diff > 1) return false;
                if (a.length() >= b.length()) i++;
                if (b.length() >= a.length()) j++;
            }
        }
        return true;
    }

    private int level(SectionType type) {
        return switch (type) {
            case INTERNAL_RISK_FACTORS, EXTERNAL_RISK_FACTORS, BUSINESS_MODEL, BUSINESS_STRATEGIES,
                    COMPETITIVE_STRENGTHS, PRODUCTS_AND_SERVICES, EMPLOYEES, SUPPLIERS, CUSTOMERS,
                    RESTATED_CONSOLIDATED_FINANCIALS, RESTATED_STANDALONE_FINANCIALS, BOARD_OF_DIRECTORS,
                    KEY_MANAGERIAL_PERSONNEL, PROMOTER_GROUP -> 2;
            case BALANCE_SHEET, INCOME_STATEMENT, CASH_FLOW_STATEMENT, CHANGES_IN_EQUITY -> 3;
            case FINANCIAL_NOTES -> 4;
            default -> 1;
        };
    }

    void detect(Page p) {
        if (byTitle.isEmpty()) for (Hint h : hints) if (h.physical == 0) byTitle.putIfAbsent(h.normalized, h);
        int n = p.pageNumber;
        if (contents.contains(n)) {
            if (!contents.contains(n - 1)) add(n, 0, "Table of contents", TABLE_OF_CONTENTS, 1, "TOC", .96, null);
            return;
        }
        var blocks = p.layout();
        var marks = hints.stream().filter(h -> h.physical == n).toList();
        int start = sections.size();
        for (int i = 0; i < blocks.size() && sections.size() < 4000; i++) {
            if (p.excluded.contains(i)) continue;
            var b = blocks.get(i);
            String title = b.text();
            if (title.length() > 180 || title.matches(".*[.!?]$") || title.matches(".*\\d[,.]\\d.*")) continue;
            String key = normalize(title);
            if (key.length() < 3 && !title.matches("(?i)^(section|part).*")) continue;
            boolean prominent = b.bold() || b.fontSize() >= 12 || title.equals(title.toUpperCase(Locale.ROOT));
            if (!prominent && i > 4) continue;
            boolean joined = false;
            if (i + 1 < blocks.size() && blocks.get(i + 1).text().length() < 130) {
                String together = title + " " + blocks.get(i + 1).text();
                if (names.containsKey(normalize(together))) {
                    title = together;
                    key = normalize(title);
                    joined = true;
                }
            }
            // Inline references and column labels can have exactly the same styling as real headings.
            int after = i + (joined ? 2 : 1);
            if (i > 0 && PdfPageReader.sameRow(blocks.get(i - 1), b)
                    || after < blocks.size() && PdfPageReader.sameRow(blocks.get(after - 1), blocks.get(after))) continue;
            String lookup = key;
            Hint hint = marks.stream().filter(h -> h.normalized.equals(lookup)).findFirst().orElse(null);
            if (hint == null && !lookup.isEmpty() && (prominent || i < 3))
                hint = byTitle.get(lookup);
            if (hint != null && hint.label != null && p.printedPageNumber != null
                    && !hint.label.equalsIgnoreCase(p.printedPageNumber)) {
                if (!title.matches("(?i)^(section|part) .*") && (i > 2 || !title.equals(title.toUpperCase(Locale.ROOT))))
                    continue;
                hint = null;
            }
            var type = names.get(key);
            boolean fuzzy = false;
            if (type == null && hint == null && prominent && config.fuzzyMatching() && key.length() >= 10 && key.length() < 90) {
                type = names.entrySet().stream().filter(e -> near(lookup, e.getKey())).map(Map.Entry::getValue).findFirst().orElse(null);
                fuzzy = true;
            }
            if (type == null && hint == null || type == TABLE_OF_CONTENTS) continue;
            if (type == null) type = UNCLASSIFIED;
            if (stack.stream().anyMatch(s -> s.normalizedHeading.equals(lookup) && s.startPage == n)) continue;
            if (i < 3 && !sections.isEmpty() && sections.getLast().sectionType == type
                    && sections.getLast().normalizedHeading.equals(key) && hint == null) continue;
            if (hint == null && !contents.isEmpty() && level(type) == 1 && !title.matches("(?i)^(section|part) .*")
                    && !title.equals(title.toUpperCase(Locale.ROOT)) && i > 2) continue;
            double score = hint != null ? .98 : fuzzy ? .72 : prominent ? .92 : .78;
            String method = hint != null ? hint.physical > 0 ? "OUTLINE_AND_HEADING" : "TOC_AND_HEADING"
                    : fuzzy ? "FUZZY" : "HEADING";
            int depth = hint != null && hint.level > 1 ? hint.level : level(type);
            // Unlisted subheadings should not close a chapter explicitly listed in the contents.
            if (hint == null && !title.matches("(?i)^(section|part) .*")
                    && !(b.fontSize() >= 12 && level(type) == 1 && title.equals(title.toUpperCase(Locale.ROOT)))) {
                for (Section parent : stack) {
                    if (parent.contentsPage != null) depth = Math.max(depth, parent.level + 1);
                }
            }
            add(n, i, title, type, depth, method, score, hint);
            if (joined) i++;
        }
        if (sections.size() == start) {
            for (Hint mark : marks) {
                var type = names.get(mark.normalized);
                if (type != null) {
                    add(n, 0, mark.title, type, mark.level, "OUTLINE", .68, mark);
                    break;
                }
            }
        }
    }

    private void add(int page, int block, String title, SectionType type, int depth, String method, double score, Hint hint) {
        if (sections.size() >= 4000) { run.warnings.add("SECTION_LIMIT"); return; }
        if (score < config.minimumConfidence() && !method.equals("OUTLINE")) return;
        // A standalone financial chapter can follow a business chapter without an umbrella heading.
        if ((type == RESTATED_CONSOLIDATED_FINANCIALS || type == RESTATED_STANDALONE_FINANCIALS)
                && stack.stream().noneMatch(s -> s.sectionType == FINANCIAL_INFORMATION)) depth = 1;
        while (!stack.isEmpty() && stack.getLast().level >= depth) {
            Section previous = stack.removeLast();
            boolean shared = block > first.getOrDefault(page, 0);
            previous.endPage = shared ? page : page - 1;
            previous.endBlock = shared ? block - 1 : last.getOrDefault(page - 1, 0);
        }
        Section s = new Section();
        s.sequence = sections.size() + 1;
        s.id = run.id + "-s" + s.sequence;
        s.documentId = run.documentId;
        s.ipoId = run.ipoId;
        s.extractionRunId = run.id;
        s.title = s.originalHeading = title;
        s.sectionType = type;
        s.level = stack.isEmpty() ? 1 : depth;
        if (!stack.isEmpty()) {
            s.parentSectionId = stack.getLast().id;
            stack.getLast().children.add(s.id);
        }
        s.startPage = page;
        s.startBlock = block;
        s.endPage = run.totalPages;
        s.endBlock = last.getOrDefault(s.endPage, 0);
        s.confidence = score;
        s.detectionMethod = method;
        s.evidence = hint == null ? normalize(title) : hint.title;
        s.normalizedHeading = normalize(title);
        if (hint != null && hint.physical > 0 && byTitle.containsKey(s.normalizedHeading))
            hint = byTitle.get(s.normalizedHeading);
        if (hint != null && hint.page > 0) {
            s.contentsPage = hint.page;
            s.contentsLine = hint.block;
            s.contentsHeading = hint.title;
            s.contentsPrintedPage = hint.label;
        }
        s.reviewRequired = score < Math.max(.75, config.minimumConfidence());
        if (hint != null && hint.label != null) {
            s.printedStartPage = hint.label;
            if (printed.get(page) != null && !printed.get(page).equalsIgnoreCase(hint.label)) {
                run.warnings.add("PRINTED_PAGE_MISMATCH");
                s.reviewRequired = true;
            }
        }
        sections.add(s);
        stack.add(s);
    }

    void finish() {
        if (contents.isEmpty()) run.warnings.add("TOC_NOT_FOUND");
        if (sections.size() >= 4000) run.warnings.add("SECTION_LIMIT");
        run.contentsEntries = byTitle.size();
        run.confirmedEntries = (int) sections.stream().map(s -> s.normalizedHeading)
                .filter(byTitle::containsKey).distinct().count();
        // Only interpolate between two matching Arabic offsets. Never extend across a numbering reset.
        int anchor = 0, offset = 0;
        for (var s : sections) {
            if (s.printedStartPage == null || s.reviewRequired || !s.printedStartPage.matches("\\d+")) continue;
            int delta = s.startPage - Integer.parseInt(s.printedStartPage);
            if (anchor > 0 && offset == delta) {
                for (int p = anchor; p <= s.startPage; p++) printed.putIfAbsent(p, Integer.toString(p - delta));
            }
            anchor = s.startPage;
            offset = delta;
        }
        for (var s : sections) {
            if (printed.get(s.startPage) != null) s.printedStartPage = printed.get(s.startPage);
            s.printedEndPage = printed.get(s.endPage);
            if (s.reviewRequired) run.warnings.add("UNCERTAIN_SECTION_BOUNDARY");
        }
    }

    String printed(int page) { return printed.get(page); }
}
