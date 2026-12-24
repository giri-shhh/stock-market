package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;

import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;

final class FinancialText {
    private static final Pattern NUMBER = Pattern.compile("(?<![\\d,])\\d{1,3}(?:,\\d{2,3}){0,15},\\d{3}(?![\\d,])");
    private static final Pattern ACCOUNTING = Pattern.compile("^(₹?\\s*)\\((\\d+(?:\\.\\d+)?%?)\\)([*†]*)$");
    private static final Pattern UNIT = Pattern.compile("(?i)(?:₹|Rs\\.?|INR|amount)\\s*(?:in\\s+)?(lakhs?|crores?|millions?|billions?|thousands?)\\b");
    private static final Pattern PAGE = Pattern.compile("(?i)^(?:page\\s*)?[-– ]*(\\d{1,4}|[ivxlcdm]{1,8})(?:\\s*(?:of|/)\\s*\\d+)?[-– ]*$");
    private final ExtractionProperties.Text config;
    private final Map<String, Integer> counts = new HashMap<>();

    FinancialText(ExtractionProperties.Text config) { this.config = config; }

    static String clean(String raw, boolean unicode) {
        String text = unicode ? Normalizer.normalize(raw, Normalizer.Form.NFKC) : raw;
        text = text.replace("â‚¹", "₹").replace("â‚1", "₹").replace('−', '-')
                .replace("\u00ad", "").replace("\u200b", "").replace('\u00a0', ' ')
                .replaceAll("(?<=\\p{Ll})-\\h*\\R\\h*(?=\\p{Ll})", "")
                .replaceAll("\\h+", " ").strip();
        text = UNIT.matcher(text).replaceAll(m -> "INR_" + m.group(1).toUpperCase(Locale.ROOT).replaceFirst("S$", ""));
        text = NUMBER.matcher(text).replaceAll(m -> m.group().replace(",", "")).replaceAll("₹ +(?=\\d)", "₹");
        return ACCOUNTING.matcher(text).replaceFirst("$1-$2$3");
    }

    private String key(Page p, Block b) {
        boolean header = b.box().y() < p.height * .075;
        boolean footer = b.box().bottom() > p.height * .925;
        if (!header && !footer) return null;
        String line = b.text().strip();
        // Numeric edge cells and repeated column names belong to their rows.
        var blocks = p.layout();
        if (b.order() > 0 && PdfPageReader.sameRow(blocks.get(b.order() - 1), b)
                || b.order() + 1 < blocks.size() && PdfPageReader.sameRow(b, blocks.get(b.order() + 1))) return null;
        var m = PAGE.matcher(line);
        if (m.matches() && (footer || !b.bold()) && !line.matches("(?:19|20)[0-9]{2}")) {
            p.printedPageNumber = m.group(1);
            return "#";
        }
        if (b.bold() || b.fontSize() >= 13 || SectionDetector.knownHeading(line)) return null;
        if (!(header && config.removeRecurringHeaders() || footer && config.removeRecurringFooters())
                || line.length() > 140 || line.matches("(?i).*(risk|particulars|year|ended|fiscal|months|continued|disclos|liable|shall|₹|inr|million|crore|lakh|%|\\d,\\d).*"))
            return null;
        return header + ":" + Math.round(b.fontSize()) + ":" + b.bold() + ":" +
                line.toLowerCase(Locale.ROOT).replaceAll("\\d+", "#").replaceAll("\\s+", " ");
    }

    void observe(Page p) {
        var seen = new HashSet<String>();
        for (Block b : p.layout()) {
            String k = key(p, b);
            if (k != null && seen.add(k) && counts.size() < 30000) counts.merge(k, 1, Integer::sum);
        }
    }

    void normalize(Page p, int total) {
        p.excluded.clear();
        for (Block b : p.layout()) {
            String k = key(p, b);
            if (k != null && (k.equals("#") || counts.getOrDefault(k, 0) >= Math.max(3, total * .55)))
                p.excluded.add(b.order());
        }
        var raw = PdfPageReader.text(p.layout(), p.excluded);
        p.normalizedText = clean(raw, config.normalizeUnicode());
        p.characterCount = p.normalizedText.length();
        p.wordCount = p.normalizedText.isBlank() ? 0 : p.normalizedText.split("\\s+").length;
        p.lineCount = (int) raw.lines().count();
        p.blockCount = p.layout().size();
    }
}
