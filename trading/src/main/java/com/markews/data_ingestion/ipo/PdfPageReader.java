package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;

import java.io.IOException;
import java.io.Writer;
import java.util.*;

import org.apache.pdfbox.contentstream.operator.Operator;
import org.apache.pdfbox.cos.*;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.graphics.image.PDImage;
import org.apache.pdfbox.text.*;

final class PdfPageReader extends PDFTextStripper {
    static final int MAX_BLOCKS = 6000, MAX_TEXT = 120000;
    private final Page page;
    private final List<TextPosition> glyphs = new ArrayList<>();
    private int operators, characters;
    private long sourcePixels;

    PdfPageReader(Page page) {
        this.page = page;
        output = Writer.nullWriter();
    }

    void read(PDDocument pdf) throws IOException {
        document = pdf;
        PDPage source = pdf.getPage(page.pageNumber - 1);
        page.width = source.getCropBox().getWidth();
        page.height = source.getCropBox().getHeight();
        page.rotation = source.getRotation();
        if (!(page.width > 0 && page.height > 0 && page.width <= 14400 && page.height <= 14400))
            throw new IOException("Invalid page bounds");
        // Present only the selected page to the stripper without modifying the PDF page tree.
        processPages(new PDPageTree() {
            @Override public Iterator<PDPage> iterator() { return Collections.singleton(source).iterator(); }
        });
        glyphs.sort(Comparator.comparingDouble(TextPosition::getYDirAdj));
        for (int i = 0; i < glyphs.size();) {
            int end = i + 1;
            while (end < glyphs.size() && glyphs.get(end).getYDirAdj() - glyphs.get(i).getYDirAdj() < 2.5) end++;
            var line = glyphs.subList(i, end);
            line.sort(Comparator.comparingDouble(TextPosition::getXDirAdj));
            splitLine(line);
            i = end;
        }
        if (page.rotation % 180 != 0 && !glyphs.isEmpty()
                && glyphs.stream().filter(g -> g.getDir() % 180 != 0).count() > glyphs.size() / 2) {
            float width = page.width;
            page.width = page.height;
            page.height = width;
        }
        readingOrder(page.blocks, page.width);
        page.rawText = text(page.blocks, Set.of());
        if (sourcePixels > 40000000L) page.warnings.add("OCR_IMAGE_LIMIT");
    }

    @Override protected void processOperator(Operator op, List<COSBase> args) throws IOException {
        if (++operators > 400000 || Thread.currentThread().isInterrupted()) throw new IllegalStateException("Page limit");
        if (op.getName().equals("re") || op.getName().equals("l")) page.rulingLines++;
        boolean inline = op.getName().equals("BI");
        if (inline || op.getName().equals("Do") && !args.isEmpty() && args.getFirst() instanceof COSName name
                && getResources().isImageXObject(name)) {
            var matrix = getGraphicsState().getCurrentTransformationMatrix();
            page.imageCount++;
            page.imageCoverage = Math.min(1, page.imageCoverage +
                    Math.abs(matrix.getScalingFactorX() * matrix.getScalingFactorY()) / (page.width * page.height));
            if (!inline && getResources().getXObject((COSName) args.getFirst()) instanceof PDImage image)
                sourcePixels += (long) image.getWidth() * image.getHeight();
            if (inline && op.getImageParameters() != null) {
                var params = op.getImageParameters();
                sourcePixels += (long) params.getInt(COSName.W, COSName.WIDTH, 0) * params.getInt(COSName.H, COSName.HEIGHT, 0);
            }
        }
        super.processOperator(op, args);
    }

    @Override protected void processTextPosition(TextPosition glyph) {
        String value = glyph.getUnicode();
        if (value == null || value.isEmpty()) {
            page.warnings.add("FONT_MAPPING_ERROR");
            return;
        }
        if ((characters += value.length()) > MAX_TEXT) throw new IllegalStateException("Text limit");
        glyphs.add(glyph);
    }

    @Override protected void writePage() {} // positions are grouped after processing the page

    private void splitLine(List<TextPosition> line) {
        var text = new StringBuilder();
        float right = 0;
        TextPosition first = null;
        for (var g : line) {
            if (g.getUnicode().isBlank()) continue;
            float gap = g.getXDirAdj() - right;
            float space = Math.max(1, Math.min(8, g.getWidthOfSpace()));
            if (first != null && gap > Math.max(6, space * 2.4)) {
                add(first, right, text.toString());
                text.setLength(0);
                first = null;
            }
            if (first == null) first = g;
            else if (gap > space * .35) text.append(' ');
            text.append(g.getUnicode());
            right = g.getXDirAdj() + g.getWidthDirAdj();
        }
        if (first != null) add(first, right, text.toString());
    }

    private void add(TextPosition g, float right, String text) {
        if (page.blocks.size() >= MAX_BLOCKS) throw new IllegalStateException("Layout limit");
        String font = g.getFont() == null ? "" : Objects.toString(g.getFont().getName(), "");
        font = font.substring(0, Math.min(font.length(), 120));
        var box = new Box(g.getXDirAdj(), g.getYDirAdj() - g.getHeightDir(), right - g.getXDirAdj(), g.getHeightDir());
        page.blocks.add(new Block(page.blocks.size(), text, box, font, g.getFontSizeInPt(),
                font.toLowerCase(Locale.ROOT).contains("bold"), null));
    }

    static boolean sameRow(Block a, Block b) {
        return Math.abs(a.box().bottom() - b.box().bottom()) < Math.max(2.5, a.box().height() * .3);
    }

    private static void readingOrder(List<Block> blocks, float width) {
        // Only switch to column-major order for sustained prose on both sides of a clear gutter.
        int left = 0, right = 0;
        for (var b : blocks) {
            if (b.text().length() < 30) continue;
            if (b.box().right() < width * .51) left++;
            else if (b.box().x() >= width * .49) right++;
        }
        if (Math.min(left, right) < 4 || left + right < blocks.size() * .65) return;
        var second = new ArrayList<Block>();
        var result = new ArrayList<Block>();
        for (var b : blocks) {
            if (b.box().x() >= width * .49) second.add(b);
            else {
                if (b.box().right() > width * .51) {
                    result.addAll(second);
                    second.clear();
                }
                result.add(b);
            }
        }
        result.addAll(second);
        for (int i = 0; i < result.size(); i++) {
            var b = result.get(i);
            blocks.set(i, new Block(i, b.text(), b.box(), b.font(), b.fontSize(), b.bold(), b.confidence()));
        }
    }

    static String text(List<Block> blocks, Set<Integer> excluded) {
        var out = new StringBuilder();
        Block previous = null;
        for (var b : blocks) {
            if (excluded.contains(b.order())) continue;
            if (previous != null) out.append(sameRow(previous, b) ? "\t" : "\n");
            out.append(b.text());
            previous = b;
        }
        return out.toString();
    }
}
