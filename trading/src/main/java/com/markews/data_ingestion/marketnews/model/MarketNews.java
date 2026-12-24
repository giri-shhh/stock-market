package com.markews.data_ingestion.marketnews.model;

import java.time.Instant;
import java.util.List;

import org.bson.Document;
import org.springframework.data.annotation.Id;

@org.springframework.data.mongodb.core.mapping.Document("market_news")
public record MarketNews(@Id String id,
                         String provider,
                         String providerArticleId,
                         String title,
                         String description,
                         String snippet,
                         String articleUrl,
                         String imageUrl,
                         String source,
                         String author,
                         Instant publishedAt,
                         Instant fetchedAt,
                         String language,
                         NewsCategory category,
                         List<MarketNewsEntity> entities,
                         NewsSentiment sentiment,
                         NewsSentiment providerSentiment,
                         Double sentimentScore,
                         Double relevanceScore,
                         Document rawMetadata,
                         Instant createdAt,
                         Instant updatedAt) {
}
