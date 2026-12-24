package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

@JsonIgnoreProperties(ignoreUnknown = true)
public record NewsDataNewsResponse(String status, List<NewsDataArticleDto> results,
        String nextPage, Integer totalResults) {}
