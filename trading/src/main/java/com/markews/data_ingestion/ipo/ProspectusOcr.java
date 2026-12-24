package com.markews.data_ingestion.ipo;

import static com.markews.data_ingestion.ipo.ExtractionData.*;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import javax.imageio.ImageIO;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.rendering.*;
import org.springframework.stereotype.Component;

@Component
@DocumentsEnabled
class ProspectusOcr {
    private final ExtractionProperties.Ocr config;
    private final Semaphore slots;

    ProspectusOcr(ExtractionProperties properties) {
        config = properties.ocr();
        slots = new Semaphore(config.maxConcurrentPages(), true);
    }

    static long readable(String text) { return text.codePoints().filter(Character::isLetterOrDigit).count(); }

    boolean classify(Page p) {
        long count = readable(p.rawText);
        long bad = p.rawText.codePoints().filter(c -> c == 0xfffd || Character.getType(c) == Character.PRIVATE_USE
                || Character.isISOControl(c) && !Character.isWhitespace(c)).count();
        boolean broken = bad > count * .12 || p.warnings.contains("FONT_MAPPING_ERROR");
        p.qualityScore = (int) (100 * count / Math.max(1, count + bad));
        if (broken) p.warnings.add("LOW_TEXT_QUALITY");
        if (broken || count < config.minimumReadableCharacters() && p.imageCoverage >= .55) {
            p.status = "OCR_REQUIRED";
            p.qualityScore = Math.min(p.qualityScore, 40);
            if (count == 0) p.extractionMethod = "NONE";
            return true;
        }
        if (p.rawText.isBlank()) {
            p.status = p.imageCount == 0 && p.rulingLines == 0 ? "BLANK" : "GRAPHICS";
            p.extractionMethod = "NONE";
        }
        return false;
    }

    void recognize(PDDocument pdf, Page p) throws InterruptedException {
        if (!config.enabled() || p.warnings.contains("OCR_IMAGE_LIMIT")) {
            p.warnings.add(config.enabled() ? "OCR_IMAGE_LIMIT" : "OCR_DISABLED");
            return;
        }
        slots.acquire();
        try {
            render(pdf, p);
        } catch (IOException | RuntimeException failure) {
            p.warnings.add("OCR_FAILED");
        } finally {
            slots.release();
        }
    }

    private void render(PDDocument pdf, Page p) throws IOException, InterruptedException {
        float scale = Math.min(config.dpi() / 72f, (float) Math.sqrt(config.maxPixels() / (double) (p.width * p.height)));
        if (!(scale > 0) || Math.max(p.width, p.height) * scale > 16000) {
            p.warnings.add("OCR_IMAGE_LIMIT");
            return;
        }
        Path dir = Files.createTempDirectory("prospectus-");
        var input = dir.resolve("source.png");
        var result = dir.resolve("result.tsv");
        try {
            var renderer = new PDFRenderer(pdf);
            renderer.setSubsamplingAllowed(true);
            // PDFRenderer applies the page's /Rotate. TSV coordinates are relative to the displayed image.
            var image = renderer.renderImage(p.pageNumber - 1, scale, ImageType.GRAY);
            try { ImageIO.write(image, "png", input.toFile()); }
            finally { image.flush(); }
            Process process;
            try {
                var builder = new ProcessBuilder(config.executable(), input.toString(), "stdout", "-l", config.language(),
                        "--dpi", Integer.toString(config.dpi()), "tsv");
                builder.environment().put("OMP_THREAD_LIMIT", "1");
                process = builder.redirectError(ProcessBuilder.Redirect.DISCARD).redirectOutput(result.toFile()).start();
            } catch (IOException missing) {
                p.warnings.add("OCR_NOT_INSTALLED");
                return;
            }
            try {
                if (!process.waitFor(config.pageTimeout().toMillis(), TimeUnit.MILLISECONDS)) {
                    p.warnings.add("OCR_TIMEOUT");
                    return;
                }
                if (process.exitValue() != 0 || Files.size(result) > 3000000) throw new IOException();
                parse(p, Files.readAllLines(result), scale);
            } finally {
                if (process.isAlive()) {
                    process.descendants().forEach(ProcessHandle::destroyForcibly);
                    process.destroyForcibly().waitFor(5, TimeUnit.SECONDS);
                }
            }
        } finally {
            Files.deleteIfExists(input);
            Files.deleteIfExists(result);
            Files.deleteIfExists(dir);
        }
    }

    static void parse(Page p, List<String> lines, float scale) throws IOException {
        int length = 0;
        double confidence = 0;
        for (String line : lines) {
            String[] c = line.split("\t", 12);
            if (c.length < 12 || !c[0].equals("5") || c[11].isBlank()) continue;
            if (p.ocrBlocks.size() >= PdfPageReader.MAX_BLOCKS || (length += c[11].length()) > PdfPageReader.MAX_TEXT)
                throw new IOException();
            var box = new Box(Integer.parseInt(c[6]) / scale, Integer.parseInt(c[7]) / scale,
                    Integer.parseInt(c[8]) / scale, Integer.parseInt(c[9]) / scale);
            float score = Float.parseFloat(c[10]);
            confidence += score;
            p.ocrBlocks.add(new Block(p.ocrBlocks.size(), c[11], box, "", 0, false, score));
        }
        p.ocrText = PdfPageReader.text(p.ocrBlocks, Set.of());
        confidence /= Math.max(1, p.ocrBlocks.size());
        if (confidence >= 45 && readable(p.ocrText) * confidence > readable(p.rawText) * p.qualityScore) {
            if (p.rotation % 180 != 0) {
                float width = p.width;
                p.width = p.height;
                p.height = width;
            }
            p.qualityScore = (int) confidence;
            p.status = "EXTRACTED";
            p.extractionMethod = "OCR";
            // Keep word evidence intact. Join nearby words for heading and table recognition.
            List<Block> layout = p.recognizedLayout;
            for (Block word : p.ocrBlocks) {
                Box box = word.box();
                if (!layout.isEmpty() && PdfPageReader.sameRow(layout.getLast(), word)) {
                    Block left = layout.getLast();
                    float gap = box.x() - left.box().right();
                    if (gap >= -1 && gap < Math.max(7, box.height() * .8) && left.text().length() < 512) {
                        float top = Math.min(left.box().y(), box.y());
                        Box combined = new Box(left.box().x(), top, box.right() - left.box().x(),
                                Math.max(left.box().bottom(), box.bottom()) - top);
                        layout.set(left.order(), new Block(left.order(), left.text() + " " + word.text(), combined, "",
                                0, false, Math.min(left.confidence(), word.confidence())));
                        continue;
                    }
                }
                layout.add(new Block(layout.size(), word.text(), box, "", 0, false, word.confidence()));
            }
            // Reuse native font and geometry only for unambiguous matching spans in the same orientation.
            if (p.rotation == 0 && !p.warnings.contains("FONT_MAPPING_ERROR")) {
                var nativeByText = new HashMap<String, List<Block>>();
                for (Block b : p.blocks) nativeByText.computeIfAbsent(b.text(), k -> new ArrayList<>()).add(b);
                for (int i = 0; i < layout.size(); i++) {
                    Block result = layout.get(i);
                    var matches = nativeByText.get(result.text());
                    if (matches == null || matches.size() != 1) continue;
                    Block original = matches.getFirst();
                    if (Math.abs(original.box().x() - result.box().x()) < 5 && PdfPageReader.sameRow(original, result)) {
                        layout.set(i, new Block(i, original.text(), original.box(), original.font(),
                                original.fontSize(), original.bold(), result.confidence()));
                        p.extractionMethod = "HYBRID";
                    }
                }
            }
        } else p.warnings.add("LOW_TEXT_QUALITY");
    }
}
