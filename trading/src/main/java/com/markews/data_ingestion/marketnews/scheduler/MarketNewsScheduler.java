package com.markews.data_ingestion.marketnews.scheduler;

import com.markews.data_ingestion.marketnews.config.MarketauxProperties;
import com.markews.data_ingestion.marketnews.service.MarketNewsIngestionService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(prefix = "marketaux", name = "enabled", havingValue = "true", matchIfMissing = true)
public class MarketNewsScheduler {
    private static final Logger log = LoggerFactory.getLogger(MarketNewsScheduler.class);
    private final MarketauxProperties properties;
    private final MarketNewsIngestionService ingestion;

    public MarketNewsScheduler(MarketauxProperties properties, MarketNewsIngestionService ingestion) {
        this.properties = properties;
        this.ingestion = ingestion;
    }

    @Scheduled(fixedDelayString = "${marketaux.polling.interval-ms:300000}", initialDelayString = "${marketaux.polling.initial-delay-ms:10000}")
    public void poll() {
        if (!properties.polling().enabled()) return;
        if (properties.apiToken() == null || properties.apiToken().isBlank()) {
            log.warn("Marketaux polling skipped because MARKETAUX_API_TOKEN is missing");
            return;
        }
        try {
            ingestion.ingestNews();
        } catch (Exception e) {
            log.error("Marketaux scheduled ingestion failed; next run will continue", e);
        }
    }
}
