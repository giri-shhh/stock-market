package com.markews.data_ingestion.marketnews.mapper;

import com.markews.data_ingestion.marketnews.dto.NewsDataArticleDto;
import com.markews.data_ingestion.marketnews.model.*;
import com.markews.data_ingestion.marketnews.service.MarketNewsCategorizationService;
import java.net.URI;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import org.bson.Document;
import org.springframework.stereotype.Component;

@Component
public class NewsDataNewsMapper {
    private final MarketNewsCategorizationService categorizer;
    public NewsDataNewsMapper(MarketNewsCategorizationService categorizer) { this.categorizer = categorizer; }
    public MarketNews map(NewsDataArticleDto a, String queryType) {
        if (a == null || a.title() == null || a.title().isBlank() || normalizeUrl(a.link()) == null) return null;
        Instant published = parseDate(a.pubDate(), a.pubDateTz());
        if (published == null) return null;
        String extra = String.join(" ", safe(a.category())) + " " + String.join(" ", safe(a.keywords()));
        NewsSentiment sentiment = parseSentiment(a.sentiment());
        Document raw = new Document("article_id", a.articleId()).append("source_id", a.sourceId()).append("source_name", a.sourceName())
                .append("creator", a.creator()).append("pubDateTZ", a.pubDateTz()).append("country", a.country())
                .append("category", a.category()).append("keywords", a.keywords()).append("providerSentiment", a.sentiment())
                .append("sentiment_stats", a.sentimentStats())
                .append("queryType", queryType).append("content", a.content());
        Instant now = Instant.now();
        return new MarketNews(null, "NEWSDATA", a.articleId(), a.title(), a.description(), a.content(), normalizeUrl(a.link()),
                a.imageUrl(), a.sourceName() == null ? a.sourceId() : a.sourceName(), a.creator() == null ? null : String.join(", ", a.creator()),
                published, now, a.language(), categorizer.categorize(a.title(), a.description(), a.sourceName(), extra), List.of(),
                sentiment, sentiment, null, null, raw, now, now);
    }
    private NewsSentiment parseSentiment(String s) {
        if (s == null) return null;
        return switch (s.toLowerCase(Locale.ROOT)) { case "positive" -> NewsSentiment.BULLISH; case "negative" -> NewsSentiment.BEARISH; case "neutral" -> NewsSentiment.NEUTRAL; default -> null; };
    }
    private Instant parseDate(String s, String timezone) {
        if (s == null || s.isBlank()) return null;
        try { return OffsetDateTime.parse(s).toInstant(); } catch (Exception ignored) {}
        try {
            LocalDateTime date = LocalDateTime.parse(s, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"));
            try { return date.atZone(java.time.ZoneId.of(timezone)).toInstant(); } catch (Exception ignored) { return date.toInstant(ZoneOffset.UTC); }
        } catch (Exception ignored) {}
        try { return Instant.parse(s); } catch (Exception ignored) { return null; }
    }
    private List<String> safe(List<String> v) { return v == null ? List.of() : v; }
    private String normalizeUrl(String value) {
        if (value == null || value.isBlank()) return null;
        try { URI u = URI.create(value.trim()).normalize(); if (!"http".equalsIgnoreCase(u.getScheme()) && !"https".equalsIgnoreCase(u.getScheme())) return null; return new URI(u.getScheme().toLowerCase(), null, u.getHost().toLowerCase(), u.getPort(), u.getPath(), u.getQuery(), null).toString(); }
        catch (Exception e) { return null; }
    }
}
