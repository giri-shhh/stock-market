package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.List;

@JsonIgnoreProperties(ignoreUnknown = true)
public record MarketauxNewsResponse(Meta meta, List<MarketauxArticleDto> data) {
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Meta(Integer found, Integer returned, Integer limit, Integer page) {
    }
}
