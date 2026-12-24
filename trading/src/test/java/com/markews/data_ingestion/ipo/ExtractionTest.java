package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;
import static org.assertj.core.api.Assertions.*;

import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;

import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.*;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

class ExtractionTest {
    @TempDir Path dir;
    static ExtractionProperties config(String version, String executable) {
        return new ExtractionProperties(true, version, new ExtractionProperties.Processing(2, 2, 2, 1500,
                Duration.ofMinutes(2), Duration.ofMinutes(15)), new ExtractionProperties.Text(true, true, true),
                new ExtractionProperties.Ocr(executable != null, "eng", 72, 1, Duration.ofMillis(1), 80,
                        executable == null ? "tesseract" : executable, 2000000),
                new ExtractionProperties.Sections(true, 30, .7, true), new ExtractionProperties.Tables(true, true, true, .65),
                new ExtractionProperties.Quality(90, 75, 60), new ExtractionProperties.Search(20, 100),
                new ExtractionProperties.Backfill(false, 5, Duration.ofSeconds(30)));
    }

    static void line(PDPageContentStream out, String text, int x, int y, int size) throws IOException {
        out.beginText();
        out.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), size);
        out.newLineAtOffset(x, y);
        out.showText(text);
        out.endText();
    }

    static PDDocument sample() throws IOException {
        var pdf = new PDDocument();
        for (int n = 1; n <= 5; n++) {
            var page = new PDPage(new PDRectangle(800, 600));
            pdf.addPage(page);
            try (var out = new PDPageContentStream(pdf, page)) {
                line(out, "Example Limited", 30, 580, 9);
                line(out, n == 1 ? "iv" : "" + (n - 1), 390, 18, 9);
                if (n == 1) {
                    line(out, "TABLE OF CONTENTS", 60, 500, 16);
                    line(out, "Risk Factors........1", 60, 460, 11);
                    line(out, "Our Business........2", 60, 440, 11);
                    line(out, "Financial Information........3", 60, 420, 11);
                } else if (n == 2) {
                    line(out, "SECTION II - RISK FACTORS", 60, 500, 16);
                    line(out, "Internal risk factors", 60, 460, 13);
                    line(out, "Customer concentration", 60, 425, 10);
                    line(out, "OBJECTS OF THE ISSUE", 60, 395, 14);
                    line(out, "Offer expenses", 60, 350, 10);
                } else if (n == 3) {
                    line(out, "OUR BUSINESS", 60, 500, 16);
                    line(out, "Please refer to Risk Factors on page 24", 60, 465, 12);
                    line(out, "Customer concentration", 60, 425, 10);
                } else {
                    if (n == 4) {
                        line(out, "RESTATED CONSOLIDATED", 60, 500, 15);
                        line(out, "FINANCIAL INFORMATION", 60, 470, 15);
                    }
                    line(out, "Balance Sheet", 60, 440, 15);
                    line(out, "Amount in Crores", 60, 415, 10);
                    line(out, "Particulars", 60, 390, 11);
                    line(out, "Fiscal 2026", 380, 390, 11);
                    line(out, "FY 2024-25", 570, 390, 11);
                    line(out, "Revenue from operations", 60, 370, 11);
                    line(out, "1,25,000", 380, 370, 11);
                    line(out, "(1,250.50)", 570, 370, 11);
                    line(out, "Costs", 60, 350, 11);
                    line(out, "500", 570, 350, 11);
                }
            }
        }
        var outline = new PDDocumentOutline();
        pdf.getDocumentCatalog().setDocumentOutline(outline);
        var item = new PDOutlineItem();
        item.setTitle("OUR BUSINESS");
        item.setDestination(pdf.getPage(2));
        outline.addLast(item);
        return pdf;
    }

    static Page read(PDDocument pdf, int n) throws IOException {
        var p = new Page();
        p.pageNumber = n;
        p.extractionRunId = "sample";
        new PdfPageReader(p).read(pdf);
        return p;
    }

    @Test void sourceLayoutSectionsAndTables() throws IOException {
        var config = config("1", null);
        var normalizer = new FinancialText(config.text());
        var run = new Run();
        run.totalPages = 5;
        run.id = "sample";
        var detector = new SectionDetector(run, config.sections());
        var pages = new ArrayList<Page>();
        try (var pdf = sample()) {
            detector.outline(pdf);
            for (int n = 1; n <= 5; n++) {
                var p = read(pdf, n);
                pages.add(p);
                normalizer.observe(p);
            }
        }
        for (var page : pages) {
            normalizer.normalize(page, 5);
            detector.contents(page);
        }
        pages.forEach(detector::detect);
        detector.finish();
        assertThat(pages.getFirst().printedPageNumber).isEqualTo("iv");
        assertThat(pages.get(1).rawText).contains("Example Limited");
        assertThat(pages.get(1).normalizedText).doesNotContain("Example Limited");
        assertThat(detector.sections).extracting(s -> s.sectionType.name()).containsExactly("TABLE_OF_CONTENTS",
                "RISK_FACTORS", "INTERNAL_RISK_FACTORS", "OBJECTS_OF_OFFER", "OUR_BUSINESS",
                "RESTATED_CONSOLIDATED_FINANCIALS", "BALANCE_SHEET");
        var risks = detector.sections.get(1);
        assertThat(detector.sections.get(3).endPage).isEqualTo(2);
        assertThat(risks.printedStartPage).isEqualTo("1");
        assertThat(risks.children).containsExactly(detector.sections.get(2).id);
        assertThat(ExtractionReader.content(pages.get(1), risks)).contains("Customer").doesNotContain("Offer expenses");
        assertThat(detector.sections.get(4).detectionMethod).isEqualTo("OUTLINE_AND_HEADING");
        var detector2 = new FinancialTableDetector(config.tables());
        var table = detector2.detect(pages.get(3), detector.sections).getFirst();
        assertThat(table.rows.getLast().getLast().column()).isEqualTo(2);
        assertThat(table.rows.get(1).getLast().normalized()).isEqualTo("-1250.50");
        assertThat(table.rows.get(1).getLast().box().x()).isEqualTo(570);
        assertThat(table.units.getFirst().candidate()).isEqualTo("INR_CRORE");
        assertThat(table.periods).hasSize(2);
        assertThat(detector2.detect(pages.getLast(), detector.sections).getFirst().continuationOf).isEqualTo(table.id);
    }

    @Test void distinguishesNumberedListsFromTablesAndKeepsFootnoteRows() {
        var p = new Page();
        p.pageNumber = 10;
        String[][] lines = {{"1.", "A list item"}, {"2.", "Another item"}, {"3.", "Final item"},
                {"Particulars", "Amount"}, {"Cost", "25"}, {"*"}, {"Remaining", "50"}, {"Total", "75"}};
        for (int i = 0; i < lines.length; i++) for (int j = 0; j < lines[i].length; j++)
            p.blocks.add(new Block(p.blocks.size(), lines[i][j], new Box(50 + 140 * j, 30 + i * 20, 90, 10),
                    "", 10, false, null));
        var tables = new FinancialTableDetector(config("1", null).tables()).detect(p, List.of());
        assertThat(tables).hasSize(1);
        assertThat(tables.getFirst().rows).hasSize(5);
        assertThat(tables.getFirst().rows.getFirst().getFirst().text()).isEqualTo("Particulars");
    }

    @Test void financialCandidates() {
        assertThat(FinancialText.clean("₹ 1,23,45,678.90", true)).isEqualTo("₹12345678.90");
        assertThat(FinancialText.clean("₹ in Lakhs ₹ in million Amount in Crores", true))
                .isEqualTo("INR_LAKH INR_MILLION INR_CRORE");
        assertThat(FinancialText.clean("Note (1) - 25%*", true)).isEqualTo("Note (1) - 25%*");
        assertThat(FinancialText.clean("inter-\nnational", true)).isEqualTo("international");
        assertThat(FinancialTableDetector.periods("Six months ended September 30, 2025").getFirst().start())
                .isEqualTo(LocalDate.of(2025, 4, 1));
        assertThat(FinancialTableDetector.periods("As at March 31, 2026").getFirst().kind()).isEqualTo("POINT");
        assertThat(FinancialTableDetector.periods("Year ended March 31, 2026").getFirst().months()).isEqualTo(12);
        assertThat(SectionDetector.near("our busines", "our business")).isTrue();
    }

    @Test void boundedLongDocumentAndTwoColumnReadingOrder() throws Exception {
        var file = dir.resolve("large.pdf");
        try (var pdf = new PDDocument()) {
            for (int n = 0; n < 500; n++) {
                var page = new PDPage();
                pdf.addPage(page);
                try (var out = new PDPageContentStream(pdf, page)) {
                    if (n == 0) for (int i = 0; i < 6; i++) {
                        line(out, "Right column text on a separate topic " + i, 325, 720 - i * 16, 10);
                        line(out, "Left column text on a separate topic " + i, 30, 720 - i * 16, 10);
                    }
                    else line(out, "Physical PDF page " + (n + 1), 40, 700, 11);
                }
            }
            pdf.save(file.toFile());
        }
        try (var pdf = org.apache.pdfbox.Loader.loadPDF(file.toFile(), org.apache.pdfbox.io.IOUtils.createTempFileOnlyStreamCache())) {
            var first = read(pdf, 1);
            assertThat(first.rawText.indexOf("topic 5")).isLessThan(first.rawText.indexOf("Right column"));
            for (int n = 2; n <= 500; n++) {
                var p = read(pdf, n);
                assertThat(p.rawText).isEqualTo("Physical PDF page " + n);
                assertThat(p.blocks).hasSize(1);
            }
        }
    }

    @Test void missingContentsFuzzyReviewAndPartialQuality() {
        var properties = config("1", null);
        var run = new Run();
        run.id = "no-contents";
        run.totalPages = run.processedPages = 2;
        run.documentType = IpoDocument.Type.ADDENDUM;
        run.nativeTextPages = run.ocrRequired = 1;
        var page = new Page();
        page.pageNumber = 1;
        page.blocks.add(new Block(0, "RISK FACTORS", new Box(50, 60, 110, 14), "Bold", 14, true, null));
        page.blocks.add(new Block(1, "OUR BUSINES", new Box(50, 100, 105, 14), "Bold", 14, true, null));
        var detector = new SectionDetector(run, properties.sections());
        detector.contents(page);
        detector.detect(page);
        detector.finish();
        ExtractionQuality.validate(run, detector.sections, properties, 140, 0, 0);
        assertThat(run.status).isEqualTo(IpoDocument.Extraction.PARTIALLY_COMPLETED);
        assertThat(run.warnings).contains("UNCERTAIN_SECTION_BOUNDARY", "TOC_NOT_FOUND", "OCR_REQUIRED");
        run.documentType = IpoDocument.Type.RHP;
        ExtractionQuality.validate(run, detector.sections, properties, 200, 0, 0);
        assertThat(run.status).isEqualTo(IpoDocument.Extraction.REVIEW_REQUIRED);
        assertThat(run.warnings).contains("MISSING_FINANCIAL_SECTION");
    }

    @Test void ocrReusesMatchingNativeGeometryWithoutDuplicatingText() throws IOException {
        var p = new Page();
        p.blocks.add(new Block(0, "OUR BUSINESS", new Box(20, 30, 78, 12), "Bold", 14, true, null));
        p.rawText = "OUR BUSINESS";
        ProspectusOcr.parse(p, List.of("5\t1\t1\t1\t1\t1\t20\t30\t20\t12\t97\tOUR",
                "5\t1\t1\t1\t1\t2\t44\t30\t54\t12\t95\tBUSINESS",
                "5\t1\t1\t2\t1\t1\t20\t60\t80\t12\t93\tCustomers"), 1);
        assertThat(p.extractionMethod).isEqualTo("HYBRID");
        assertThat(p.ocrBlocks).hasSize(3);
        assertThat(p.layout()).extracting(Block::text).containsExactly("OUR BUSINESS", "Customers");
        assertThat(p.layout().getFirst().bold()).isTrue();
    }

    @Test void rotatedScannedBlankAndOcrUnavailable() throws Exception {
        var ocr = new ProspectusOcr(config("1", dir.resolve("missing").toString()));
        try (var pdf = new PDDocument()) {
            var page = new PDPage();
            pdf.addPage(page);
            var blank = read(pdf, 1);
            assertThat(ocr.classify(blank)).isFalse();
            assertThat(blank.status).isEqualTo("BLANK");
            page.setRotation(90);
            try (var out = new PDPageContentStream(pdf, page)) { line(out, "Title", 60, 500, 14); }
            var heading = read(pdf, 1);
            assertThat(heading.rotation).isEqualTo(90);
            assertThat(heading.rawText).isEqualTo("Title");
            assertThat(ocr.classify(heading)).isFalse();
            try (var out = new PDPageContentStream(pdf, page)) {
                out.drawImage(LosslessFactory.createFromImage(pdf, new BufferedImage(15, 15, BufferedImage.TYPE_BYTE_GRAY)),
                        0, 0, 610, 790);
            }
            var scanned = read(pdf, 1);
            assertThat(ocr.classify(scanned)).isTrue();
            ocr.recognize(pdf, scanned);
            assertThat(scanned.warnings).contains("OCR_NOT_INSTALLED");
            assertThat(scanned.status).isEqualTo("OCR_REQUIRED");
            // A fresh JVM cannot start and finish in the one millisecond test deadline.
            String java = System.getProperty("os.name").startsWith("Windows") ? "java.exe" : "java";
            var timeout = new ProspectusOcr(config("1", Path.of(System.getProperty("java.home"), "bin", java).toString()));
            timeout.recognize(pdf, scanned);
            assertThat(scanned.warnings).contains("OCR_TIMEOUT");
            ProspectusOcr.parse(scanned, List.of("5\t1\t1\t1\t1\t1\t80\t80\t120\t35\t93.2\tRevenue"), 2);
            assertThat(scanned.extractionMethod).isEqualTo("OCR");
            assertThat(scanned.layout().getFirst().box().x()).isEqualTo(40);
        }
    }
}
