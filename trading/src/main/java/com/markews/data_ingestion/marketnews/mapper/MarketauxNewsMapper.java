package com.markews.data_ingestion.marketnews.mapper;

import com.markews.data_ingestion.marketnews.config.MarketauxProperties;
import com.markews.data_ingestion.marketnews.dto.MarketauxArticleDto;
import com.markews.data_ingestion.marketnews.model.*;
import com.markews.data_ingestion.marketnews.service.MarketNewsCategorizationService;

import java.net.URI;
import java.time.Instant;
import java.util.List;

import org.bson.Document;
import org.springframework.stereotype.Component;

@Component
public class MarketauxNewsMapper {
    private final MarketNewsCategorizationService categorizer;
    private final MarketauxProperties properties;

    public MarketauxNewsMapper(MarketNewsCategorizationService categorizer, MarketauxProperties properties) {
        this.categorizer = categorizer;
        this.properties = properties;
    }

    public MarketNews map(MarketauxArticleDto a) {
        if (a == null || a.title() == null || a.title().isBlank() || normalizeUrl(a.url()) == null || a.publishedAt() == null)
            return null;
        List<MarketNewsEntity> entities = a.entities() == null ? List.of() : a.entities().stream().map(e -> new MarketNewsEntity(e.symbol(), e.name(), e.exchange(), e.country(), e.type(), e.sentimentScore(), e.relevanceScore())).toList();
        Double score = entities.stream().map(MarketNewsEntity::sentimentScore).filter(v -> v != null).findFirst().orElse(null);
        NewsSentiment sentiment = score == null ? NewsSentiment.NEUTRAL : score >= properties.sentiment().bullishThreshold() ? NewsSentiment.BULLISH : score <= properties.sentiment().bearishThreshold() ? NewsSentiment.BEARISH : NewsSentiment.NEUTRAL;
        String ent = entities.stream().map(e -> String.valueOf(e.symbol()) + " " + String.valueOf(e.name()) + " " + String.valueOf(e.type())).reduce("", (x, y) -> x + " " + y);
        Instant now = Instant.now();
        return new MarketNews(null,
                "MARKETAUX",
                a.uuid(), a.title(),
                a.description(),
                a.snippet(),
                normalizeUrl(a.url()),
                a.imageUrl(),
                a.source(),
                a.author(),
                a.publishedAt(),
                now,
                a.language(),
                categorizer.categorize(a.title(), a.description(), a.source(), ent),
                entities, sentiment, score == null ? null : sentiment, score,
                a.relevanceScore(),
                new Document("uuid", a.uuid()).append("source", a.source()).append("language", a.language()),
                now, now);
    }

    public String normalizeUrl(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            URI u = URI.create(value.trim()).normalize();
            if (!"http".equalsIgnoreCase(u.getScheme()) && !"https".equalsIgnoreCase(u.getScheme())) return null;
            String host = u.getHost();
            if (host == null) return null;
            int port = u.getPort();
            return new URI(u.getScheme().toLowerCase(), null, host.toLowerCase(), port, u.getPath(), u.getQuery(), null).toString();
        } catch (Exception e) {
            return null;
        }
    }
}
