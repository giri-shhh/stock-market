package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.List;

@JsonIgnoreProperties(ignoreUnknown = true)
public record MarketauxEntitySearchResponse(List<MarketauxEntityDto> data) {
}
