package com.markews.data_ingestion.marketnews.scheduler;

import com.markews.data_ingestion.marketnews.config.NewsDataProperties;
import com.markews.data_ingestion.marketnews.service.NewsDataNewsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class NewsDataScheduler {
    private static final Logger log = LoggerFactory.getLogger(NewsDataScheduler.class);
    private final NewsDataProperties properties;
    private final NewsDataNewsService service;

    public NewsDataScheduler(NewsDataProperties properties, NewsDataNewsService service) {
        this.properties = properties;
        this.service = service;
    }

    @Scheduled(fixedDelayString = "${newsdata.polling.interval-ms:600000}", initialDelayString = "${newsdata.polling.initial-delay-ms:20000}")
    public void poll() {
        if (!properties.enabled() || !properties.polling().enabled()) return;
        if (properties.apiKey() == null || properties.apiKey().isBlank()) {
            log.warn("NewsData.io polling skipped: NEWSDATA_API_KEY is missing");
            return;
        }
        try {
            service.ingest();
        } catch (Exception e) {
            log.error("NewsData.io scheduled ingestion failed; next provider run will continue: {}", e.getMessage());
        }
    }
}
