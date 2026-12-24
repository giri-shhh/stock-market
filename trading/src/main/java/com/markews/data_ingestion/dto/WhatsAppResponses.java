package com.markews.data_ingestion.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

public final class WhatsAppResponses {
    private WhatsAppResponses() { }

    @Schema(requiredProperties = {"success", "message"})
    public record Envelope<T>(boolean success, String message, T data, Error error) {
        public record Error(String code, String details) { }
    }

    public record Sent(
            @Schema(description = "Provider message ID used to correlate delivery callbacks.") String messageId,
            @Schema(description = "Submission was accepted by Meta.", allowableValues = "SENT") String status) { }

    public record BulkResult(List<Result> results) {
        public record Result(String recipient, boolean success, String messageId, String status, String error) { }
    }
}
