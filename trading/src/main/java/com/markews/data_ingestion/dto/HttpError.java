package com.markews.data_ingestion.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;

@Schema(description = "Default JSON error response from the HTTP service.",
        requiredProperties = {"timestamp", "status", "error"})
public record HttpError(
        @Schema(description = "Time when the error response was generated.") Instant timestamp,
        @Schema(description = "HTTP status code.", example = "404") int status,
        @Schema(description = "HTTP status reason.", example = "Not Found") String error,
        @Schema(description = "Requested path.", example = "/api/v1/market/spot/UNKNOWN/quote") String path) {
}
