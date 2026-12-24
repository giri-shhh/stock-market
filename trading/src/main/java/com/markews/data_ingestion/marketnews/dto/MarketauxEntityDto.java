package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

public record MarketauxEntityDto(String symbol, String name, String exchange, String country, String type,
                                 @JsonProperty("sentiment_score") Double sentimentScore,
                                 @JsonProperty("match_score") Double relevanceScore) {
}
