package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.time.Instant;
import java.util.List;

public record MarketauxArticleDto(String uuid, String title, String description, String snippet, String url,
                                  @JsonProperty("image_url") String imageUrl, String source, String author,
                                  @JsonProperty("published_at") Instant publishedAt, String language,
                                  @JsonProperty("relevance_score") Double relevanceScore,
                                  List<MarketauxEntityDto> entities) {
}
