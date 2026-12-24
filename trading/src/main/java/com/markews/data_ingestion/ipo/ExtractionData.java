package com.markews.data_ingestion.ipo;

import java.time.Instant;
import java.time.LocalDate;
import java.util.*;

import com.fasterxml.jackson.annotation.JsonIgnore;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.mapping.MongoId;

public final class ExtractionData {
    private ExtractionData() {}

    public enum SectionType {
        COVER_PAGE,
        TABLE_OF_CONTENTS,
        DEFINITIONS,
        ABBREVIATIONS,
        GENERAL_INFORMATION,
        SUMMARY_OF_OFFER_DOCUMENT,
        OFFER_STRUCTURE,
        IMPORTANT_DATES,
        FORWARD_LOOKING_STATEMENTS,
        CAPITAL_STRUCTURE,
        OBJECTS_OF_OFFER,
        BASIS_FOR_OFFER_PRICE,
        OFFER_FOR_SALE,
        FRESH_ISSUE,
        ISSUE_EXPENSES,
        SHAREHOLDING_PATTERN,
        PRE_IPO_PLACEMENT,
        PRICE_BAND,
        OFFER_PROCEDURE,
        TERMS_OF_OFFER,
        COMPANY_OVERVIEW,
        INDUSTRY_OVERVIEW,
        OUR_BUSINESS,
        BUSINESS_MODEL,
        PRODUCTS_AND_SERVICES,
        COMPETITIVE_STRENGTHS,
        BUSINESS_STRATEGIES,
        CUSTOMERS,
        SUPPLIERS,
        MANUFACTURING_FACILITIES,
        CAPACITY_UTILIZATION,
        GEOGRAPHICAL_PRESENCE,
        INTELLECTUAL_PROPERTY,
        EMPLOYEES,
        HISTORY_AND_CORPORATE_STRUCTURE,
        FINANCIAL_INFORMATION,
        RESTATED_CONSOLIDATED_FINANCIALS,
        RESTATED_STANDALONE_FINANCIALS,
        BALANCE_SHEET,
        INCOME_STATEMENT,
        CASH_FLOW_STATEMENT,
        CHANGES_IN_EQUITY,
        KEY_PERFORMANCE_INDICATORS,
        FINANCIAL_RATIOS,
        REVENUE_SEGMENTS,
        BORROWINGS,
        INDEBTEDNESS,
        WORKING_CAPITAL,
        CAPITAL_EXPENDITURE,
        FINANCIAL_NOTES,
        RELATED_PARTY_TRANSACTIONS,
        MANAGEMENT_DISCUSSION_ANALYSIS,
        DIVIDEND_POLICY,
        MANAGEMENT,
        BOARD_OF_DIRECTORS,
        KEY_MANAGERIAL_PERSONNEL,
        PROMOTERS,
        PROMOTER_GROUP,
        GROUP_COMPANIES,
        SUBSIDIARIES,
        MANAGEMENT_REMUNERATION,
        RISK_FACTORS,
        INTERNAL_RISK_FACTORS,
        EXTERNAL_RISK_FACTORS,
        OUTSTANDING_LITIGATION,
        CONTINGENT_LIABILITIES,
        REGULATORY_DISCLOSURES,
        GOVERNMENT_APPROVALS,
        AUDITOR_REPORT,
        MATERIAL_CONTRACTS,
        LEGAL_PROCEEDINGS,
        LISTED_PEERS,
        PEER_COMPARISON,
        VALUATION_METRICS,
        ACQUISITION_COST,
        HISTORICAL_SHARE_TRANSACTIONS,
        ANNEXURES,
        ADDENDUM,
        CORRIGENDUM,
        UNCLASSIFIED
    }

    public enum TableType {
        BALANCE_SHEET,
        INCOME_STATEMENT,
        CASH_FLOW,
        FINANCIAL_KPI,
        FINANCIAL_RATIO,
        REVENUE_SEGMENT,
        GEOGRAPHIC_REVENUE,
        CUSTOMER_CONCENTRATION,
        SUPPLIER_CONCENTRATION,
        BORROWINGS,
        FUND_UTILIZATION,
        CAPITAL_STRUCTURE,
        SHAREHOLDING,
        PEER_COMPARISON,
        PROMOTER_HOLDINGS,
        LITIGATION,
        CAPACITY_UTILIZATION,
        RELATED_PARTY,
        OTHER
    }

    public enum Stage {
        LOADING_DOCUMENT,
        READING_METADATA,
        EXTRACTING_TEXT,
        DETECTING_SCANNED_PAGES,
        RUNNING_OCR,
        NORMALIZING_TEXT,
        DETECTING_HEADERS,
        DETECTING_TABLE_OF_CONTENTS,
        CLASSIFYING_SECTIONS,
        DETECTING_TABLES,
        VALIDATING_RESULTS,
        PERSISTING_RESULTS,
        COMPLETED
    }

    @Document("ipo_extraction_runs")
    public static class Run {
        @MongoId public String id;
        public String ipoId, documentId, documentChecksum, extractorVersion, configurationHash, action;
        public IpoDocument.Type documentType;
        public IpoDocument.Extraction status;
        public Stage currentStage;
        public int documentVersion, totalPages, processedPages, failedPages, nativeTextPages, ocrPages,
                blankPages, ocrRequired, detectedSections, detectedTables, financialTables, progress, qualityScore;
        public long durationMs;
        public String qualityStatus, failureReason, lastCheckpoint;
        public Set<String> warnings = new LinkedHashSet<>();
        public Set<SectionType> sectionCategories = new LinkedHashSet<>();
        public Set<TableType> tableCategories = new LinkedHashSet<>();
        public Instant createdAt, startedAt, completedAt;
        @JsonIgnore public String lease, sourceRun;
        @JsonIgnore public Instant lockedUntil;
        @JsonIgnore public boolean outstanding;
        @JsonIgnore public int priority;
        public int attempts, contentsEntries, confirmedEntries;
        public boolean published;
    }

    // Top-left origin in reading coordinates, points, zero-based block order within a physical page.
    public record Box(float x, float y, float width, float height) {
        float right() { return x + width; }
        float bottom() { return y + height; }
    }
    public record Block(int order, String text, Box box, String font, float fontSize, boolean bold, Float confidence) {}

    @Document("ipo_document_pages")
    public static class Page {
        @MongoId public String id;
        public String ipoId, documentId, extractionRunId, printedPageNumber;
        public int pageNumber, rotation, characterCount, wordCount, lineCount, blockCount, imageCount, tableCount, qualityScore;
        public float width, height, imageCoverage;
        public int rulingLines;
        public String status = "EXTRACTED", extractionMethod = "PDFBOX";
        public String rawText = "", normalizedText = "", ocrText;
        public List<Block> blocks = new ArrayList<>(), ocrBlocks = new ArrayList<>(), recognizedLayout = new ArrayList<>();
        public List<String> sectionIds = new ArrayList<>();
        public Set<Integer> excluded = new HashSet<>();
        public Set<String> warnings = new LinkedHashSet<>();
        public Instant createdAt = Instant.now();
        public List<Block> layout() { return recognizedLayout.isEmpty() ? blocks : recognizedLayout; }
    }

    @Document("ipo_document_sections")
    public static class Section {
        @MongoId public String id;
        public String ipoId, documentId, extractionRunId, title, originalHeading, parentSectionId,
                printedStartPage, printedEndPage, detectionMethod, evidence;
        public String normalizedHeading, contentsHeading, contentsPrintedPage;
        public Integer contentsPage, contentsLine;
        public SectionType sectionType;
        public int sequence, level, startPage, endPage, startBlock, endBlock, tableCount, wordCount;
        public double confidence;
        public boolean reviewRequired;
        public List<String> children = new ArrayList<>();
        public Instant createdAt = Instant.now();
        boolean contains(int page, int block) {
            return (page > startPage || page == startPage && block >= startBlock)
                    && (page < endPage || page == endPage && block <= endBlock);
        }
    }

    public record Period(String label, Integer fiscalYear, LocalDate start, LocalDate end,
                         Integer months, String kind, double confidence) {}
    public record Unit(String label, String candidate, String scope, int row, int column) {}
    public record Cell(int pageNumber, int row, int column, String text, String normalized, Box box) {}

    @Document("ipo_document_tables")
    public static class Table {
        @MongoId public String id;
        public String ipoId, documentId, extractionRunId, sectionId, title, continuationOf;
        public TableType tableType;
        public String extractionMethod;
        public boolean rulingEvidence;
        public Box box;
        public int startPage, endPage, startBlock, rowCount, columnCount;
        public List<List<Cell>> rows = new ArrayList<>();
        public List<String> headers = new ArrayList<>();
        public List<Period> periods = new ArrayList<>();
        public List<Unit> units = new ArrayList<>();
        public double confidence;
        public boolean reviewRequired;
        public Set<String> warnings = new LinkedHashSet<>();
        public Instant createdAt = Instant.now();
    }
}
