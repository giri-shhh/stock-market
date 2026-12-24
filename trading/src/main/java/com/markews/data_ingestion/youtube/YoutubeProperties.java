package com.markews.data_ingestion.youtube;

import java.time.Duration;
import java.util.*;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Getter @Setter
@Component
@ConfigurationProperties("youtube")
class YoutubeProperties {
    record Source(String id, String category, String language, int priority, boolean enabled) {}
    private boolean enabled = true;
    private Set<String> adminOwners = Set.of();
    private List<String> financialTerms = List.of("markets", "market", "stocks", "trading", "gold", "Nifty");
    private Map<String, Source> channels = Map.of();
    private Map<String, List<String>> keywords = Map.of(), aliases = Map.of();
    private int searchLimit = 100, insertLimit = 100, otherLimit = 10000, requestsPerMinute = 120;
    private int uploadPages = 2, statisticsBatches = 20, liveBatches = 3;
    private Duration connectTimeout = Duration.ofSeconds(5), responseTimeout = Duration.ofSeconds(15);
    private Duration metadata = Duration.ofDays(1), uploads = Duration.ofMinutes(15),
            education = Duration.ofHours(12), live = Duration.ofMinutes(5),
            discovery = Duration.ofMinutes(30), statistics = Duration.ofHours(6);

    List<String> ids() {
        return channels.values().stream().filter(Source::enabled).map(Source::id).distinct().toList();
    }
}
