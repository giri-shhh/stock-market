package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static com.markews.data_ingestion.ipo.ExtractionData.SectionType.*;
import static com.markews.data_ingestion.ipo.IpoDocument.Extraction.*;

import java.util.*;

final class ExtractionQuality {
    private ExtractionQuality() {}

    static boolean financial(Run r) {
        return r.sectionCategories.stream().anyMatch(t -> switch (t) {
            case FINANCIAL_INFORMATION, RESTATED_CONSOLIDATED_FINANCIALS, RESTATED_STANDALONE_FINANCIALS,
                    BALANCE_SHEET, INCOME_STATEMENT, CASH_FLOW_STATEMENT -> true;
            default -> false;
        });
    }

    static void validate(Run r, List<Section> sections, ExtractionProperties config, long pageScores,
                         int uncertain, int financialFailures) {
        if (r.processedPages != r.totalPages || sections.stream().anyMatch(s -> s.startPage < 1 || s.endPage > r.totalPages
                || s.startPage > s.endPage || s.startPage == s.endPage && s.startBlock > s.endBlock))
            throw new IllegalStateException("Invalid page references");
        sections.forEach(s -> r.sectionCategories.add(s.sectionType));
        boolean full = switch (r.documentType) {
            case RHP, DRHP, FINAL_PROSPECTUS -> true;
            default -> false;
        };
        if (full && !financial(r)) r.warnings.add("MISSING_FINANCIAL_SECTION");
        if (full && !r.sectionCategories.contains(RISK_FACTORS)) r.warnings.add("MISSING_RISK_SECTION");
        if (financialFailures > 0) r.warnings.add("FINANCIAL_PAGES_REQUIRE_REVIEW");
        if (r.ocrRequired > 0) r.warnings.add("OCR_REQUIRED");
        if (r.failedPages > 0) r.warnings.add("PAGE_EXTRACTION_FAILED");
        int readable = r.nativeTextPages + r.ocrPages;
        int penalty = (full && !financial(r) ? 20 : 0) + (r.warnings.contains("MISSING_RISK_SECTION") ? 10 : 0)
                + (r.warnings.contains("UNCERTAIN_SECTION_BOUNDARY") ? 5 : 0)
                + (r.warnings.contains("TOC_NOT_FOUND") && full ? 5 : 0)
                + (r.contentsEntries == 0 ? 0 : 5 * (r.contentsEntries - r.confirmedEntries) / r.contentsEntries)
                + 10 * uncertain / Math.max(1, r.detectedTables);
        r.qualityScore = Math.max(0, (int) (pageScores / Math.max(1, r.totalPages - r.blankPages)) - penalty);
        var q = config.quality();
        r.qualityStatus = r.qualityScore >= q.highQualityThreshold() ? "HIGH_QUALITY" :
                r.qualityScore >= q.goodQualityThreshold() ? "GOOD" :
                r.qualityScore >= q.partialQualityThreshold() ? "PARTIAL" : "REVIEW_REQUIRED";
        boolean partial = r.failedPages + r.ocrRequired > 0 || r.warnings.contains("TABLE_DETECTION_FAILED");
        boolean review = readable == 0 || financialFailures > 0 || full && !financial(r)
                || r.qualityScore < q.partialQualityThreshold() || r.warnings.contains("SECTION_LIMIT")
                || r.warnings.contains("CONFLICTING_PERIODS") || r.warnings.contains("PRINTED_PAGE_MISMATCH");
        if (review) r.warnings.add("LOW_EXTRACTION_QUALITY");
        r.status = review ? REVIEW_REQUIRED : partial || r.qualityScore < q.goodQualityThreshold() ? PARTIALLY_COMPLETED : COMPLETED;
        if (review) r.qualityStatus = "REVIEW_REQUIRED";
        else if (partial) r.qualityStatus = "PARTIAL";
    }
}
