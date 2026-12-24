package com.markews.data_ingestion.marketnews.model;

public record MarketNewsEntity(String symbol,
                               String name,
                               String exchange,
                               String country,
                               String type,
                               Double sentimentScore,
                               Double relevanceScore) {
}
