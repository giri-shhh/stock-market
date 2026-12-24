package com.markews.data_ingestion.fred;

import java.time.ZoneId;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("fred")
public record FredProperties(boolean enabled, String cron, int backfillMonths, int overlapDays) {
    static final String ZONE = "America/New_York";
    static final ZoneId NEW_YORK = ZoneId.of(ZONE);

    public FredProperties {
        if (enabled && (backfillMonths < 1 || overlapDays < 0)) {
            throw new IllegalArgumentException("FRED_BACKFILL_MONTHS must be positive and FRED_OVERLAP_DAYS nonnegative");
        }
    }
}
