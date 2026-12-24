package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

@JsonIgnoreProperties(ignoreUnknown = true)
public record NewsDataArticleDto(@JsonProperty("article_id") String articleId, String title,
        String description, @JsonProperty("content") String content, String link,
        @JsonProperty("image_url") String imageUrl, @JsonProperty("source_id") String sourceId,
        @JsonProperty("source_name") String sourceName, List<String> creator,
        @JsonProperty("pubDate") String pubDate, @JsonProperty("pubDateTZ") String pubDateTz,
        List<String> country, String language, List<String> category, List<String> keywords,
        String sentiment, @JsonProperty("sentiment_stats") Map<String, Object> sentimentStats) {}
