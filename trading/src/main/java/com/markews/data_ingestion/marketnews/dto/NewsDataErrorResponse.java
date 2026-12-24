package com.markews.data_ingestion.marketnews.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

@JsonIgnoreProperties(ignoreUnknown = true)
public record NewsDataErrorResponse(String status, List<Error> results) {
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Error(String code, String message) {}
}
