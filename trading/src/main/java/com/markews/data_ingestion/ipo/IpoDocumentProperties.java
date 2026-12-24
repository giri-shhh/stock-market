package com.markews.data_ingestion.ipo;

import java.nio.file.Path;
import java.time.Duration;
import java.util.Set;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.util.unit.DataSize;
import org.springframework.validation.annotation.Validated;

@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties({IpoDocumentProperties.class, ExtractionProperties.class})
class IpoDocumentConfiguration {}

@ConfigurationProperties("market-pulse.ipo.documents")
@Validated
record IpoDocumentProperties(boolean enabled, Set<String> adminOwners, @Valid Storage storage,
        @Valid Discovery discovery, @Valid Download download, @Valid Validation validation,
        @Valid Retry retry, @Valid Processing processing, @Valid Backfill backfill, Cleanup cleanup) {
    record Storage(Provider provider, Path basePath, @Pattern(regexp = "[.a-zA-Z0-9_-]+") String temporaryDirectory) {}
    enum Provider { LOCAL }
    record Discovery(boolean enabled, Duration upcomingInterval, Duration openInterval, Duration closedInterval,
                     Duration listedInterval, @Positive int listedTrackingDays) {
        Duration interval(String status) {
            return switch (String.valueOf(status)) {
                case "open" -> openInterval;
                case "upcoming" -> upcomingInterval;
                case "closed" -> closedInterval;
                default -> listedInterval;
            };
        }
    }
    record Download(@Min(1) @Max(32) int maxConcurrent, Duration connectTimeout, Duration responseTimeout,
                    DataSize maxFileSize, @Min(0) @Max(10) int maxRedirects, @NotEmpty Set<String> allowedHosts) {}
    record Validation(@Positive int maxPages) {}
    record Retry(@Min(1) @Max(20) int maxAttempts, Duration initialDelay, Duration maxDelay) {}
    record Processing(boolean enabled, Duration pollingInterval, @Positive int batchSize, Duration lockDuration) {
        Processing {
            if (lockDuration.toMillis() < 3000) throw new IllegalArgumentException("Lease must last at least three seconds");
        }
    }
    record Backfill(boolean enabled, @Min(1) @Max(30) int batchSize, Duration batchDelay) {}
    record Cleanup(Duration temporaryFileRetention) {}
}
