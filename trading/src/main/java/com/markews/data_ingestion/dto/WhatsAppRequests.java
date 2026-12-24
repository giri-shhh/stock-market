package com.markews.data_ingestion.dto;

import io.swagger.v3.oas.annotations.media.ArraySchema;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;

public final class WhatsAppRequests {
    private static final String RECIPIENT = "International phone number including country code, 8 to 15 digits without a leading plus or zero.";

    private WhatsAppRequests() { }

    public record Text(
            @Schema(description = RECIPIENT) @NotBlank @Pattern(regexp = "^[1-9][0-9]{7,14}$") String to,
            @Schema(description = "Plain-text message body.", minLength = 1)
            @NotBlank @Size(min = 1, max = 4096) String message) { }

    public record Media(
            @Schema(description = RECIPIENT) @NotBlank @Pattern(regexp = "^[1-9][0-9]{7,14}$") String to,
            @Schema(description = "HTTPS media URL that Meta can retrieve.", format = "uri")
            @NotBlank @Pattern(regexp = "^https://.+") String url,
            @Schema(description = "Optional text shown with the media.") @Size(max = 1024) String caption,
            @Schema(description = "Optional display filename for a document.") @Size(max = 255) String filename) { }

    public record ComponentParameter(
            @Schema(description = "Meta parameter type expected by the template.", example = "text") String type,
            @Schema(description = "Text to substitute for a text parameter.") String text,
            @Schema(description = "Additional Meta parameter fields, merged into the parameter object.")
            Map<String, Object> value) { }

    public record TemplateComponent(
            @Schema(description = "Template component type.", example = "body") @NotBlank String type,
            @Schema(description = "Button index when applicable.") Integer index,
            @Schema(description = "Button subtype when applicable.") String subType,
            @ArraySchema(minItems = 1, arraySchema = @Schema(description = "Ordered substitutions for this component."))
            @NotEmpty List<@Valid ComponentParameter> parameters) { }

    public record Template(
            @Schema(description = RECIPIENT) @NotBlank @Pattern(regexp = "^[1-9][0-9]{7,14}$") String to,
            @Schema(description = "Approved Meta template name.", minLength = 1) @NotBlank @Size(min = 1, max = 512) String name,
            @Schema(description = "Approved template locale.", example = "en_US")
            @NotBlank @Pattern(regexp = "^[a-z]{2,3}([_-][A-Z]{2})?$") String languageCode,
            @Schema(description = "Optional components for template substitutions.")
            List<@Valid TemplateComponent> components) { }

    public record Bulk(
            @ArraySchema(minItems = 1, arraySchema = @Schema(description = RECIPIENT + " One result is returned per entry."))
            @NotEmpty @Size(min = 1, max = 500) List<@Pattern(regexp = "^[1-9][0-9]{7,14}$") String> recipients,
            @Schema(description = "Text to submit to every recipient.", minLength = 1)
            @NotBlank @Size(min = 1, max = 4096) String message) { }
}
