package com.markews.data_ingestion.ipo;

import java.time.Duration;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

@ConfigurationProperties("market-pulse.ipo.extraction")
@Validated
record ExtractionProperties(boolean enabled, @NotBlank String extractorVersion, @Valid Processing processing,
        @Valid Text text, @Valid Ocr ocr, @Valid Sections sections, @Valid Tables tables, @Valid Quality quality,
        @Valid Search search, @Valid Backfill backfill) {
    record Processing(@Min(1) @Max(8) int maxConcurrentDocuments, @Min(1) @Max(50) int pageBatchSize,
                      @Positive int progressUpdatePages, @Min(1) @Max(5000) int maxPages,
                      Duration jobTimeout, Duration reconciliationInterval) {
        Processing { positive(jobTimeout); positive(reconciliationInterval); }
    }
    record Text(boolean normalizeUnicode, boolean removeRecurringHeaders, boolean removeRecurringFooters) {}
    record Ocr(boolean enabled, @Pattern(regexp = "[a-zA-Z0-9_+]+") String language, @Min(72) @Max(600) int dpi,
               @Min(1) @Max(4) int maxConcurrentPages, Duration pageTimeout, @Positive int minimumReadableCharacters,
               @NotBlank String executable, @Min(100000) @Max(25000000) int maxPixels) {
        Ocr { positive(pageTimeout); }
    }
    record Sections(boolean enabled, @Positive int tocSearchPages,
                    @DecimalMin("0") @DecimalMax("1") double minimumConfidence, boolean fuzzyMatching) {}
    record Tables(boolean enabled, boolean preserveCoordinates, boolean detectContinuations,
                  @DecimalMin("0") @DecimalMax("1") double minimumConfidence) {}
    record Quality(@Max(100) int highQualityThreshold, int goodQualityThreshold, @Min(0) int partialQualityThreshold) {
        Quality {
            if (partialQualityThreshold >= goodQualityThreshold || goodQualityThreshold >= highQualityThreshold)
                throw new IllegalArgumentException("Invalid extraction thresholds");
        }
    }
    record Search(@Positive int defaultPageSize, @Max(100) int maxPageSize) {
        Search {
            if (defaultPageSize > maxPageSize) throw new IllegalArgumentException("Invalid extraction page size");
        }
    }
    record Backfill(boolean enabled, @Min(1) @Max(100) int batchSize, Duration batchDelay) {
        Backfill { positive(batchDelay); }
    }
    private static void positive(Duration value) {
        if (value.toMillis() < 1) throw new IllegalArgumentException("Positive duration required");
    }
}
