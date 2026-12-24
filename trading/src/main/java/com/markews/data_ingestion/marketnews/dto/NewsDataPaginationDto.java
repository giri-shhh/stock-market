package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

@JsonIgnoreProperties(ignoreUnknown = true)
public record NewsDataPaginationDto(String nextPage) {}
