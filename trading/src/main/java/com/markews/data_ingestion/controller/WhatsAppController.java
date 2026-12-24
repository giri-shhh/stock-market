package com.markews.data_ingestion.controller;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.dto.WhatsAppRequests;
import com.markews.data_ingestion.dto.WhatsAppResponses;
import com.markews.data_ingestion.service.WhatsAppService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

@Tag(name = "WhatsApp Messages", description = "Submit messages through the configured Meta WhatsApp Business sender.")
@RestController
@RequestMapping("/api/v1/whatsapp/messages")
public class WhatsAppController {
    private static final String VALIDATION_EXAMPLE = "{\"success\":false,\"message\":\"Unable to send WhatsApp message\""
            + ",\"data\":null,\"error\":{\"code\":\"VALIDATION_ERROR\",\"details\":\"Request validation failed\"}}";

    private final WhatsAppService service;

    public WhatsAppController(WhatsAppService service) {
        this.service = service;
    }

    @Operation(summary = "Send a WhatsApp text message",
        description = "Submits one plain-text message with link previews disabled. SENT means Meta accepted the "
                + "submission. Delivery updates arrive through the webhook.")
    @ApiResponse(responseCode = "200", description = "Meta accepted the submission. data contains the provider message ID and status SENT.")
    @ApiResponse(responseCode = "400", description = "Invalid JSON, failed field validation, or Meta rejected the recipient.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class}),
                    examples = @ExampleObject(value = VALIDATION_EXAMPLE)))
    @ApiResponse(responseCode = "401", description = "Meta rejected the configured WhatsApp credentials.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "429", description = "Meta rate-limited the submission.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "502", description = "The Meta request failed or returned an unusable response.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(description = "One recipient and up to 4,096 characters of text.",
            required = true, content = @Content(mediaType = "application/json",
                    schema = @Schema(implementation = WhatsAppRequests.Text.class),
                    examples = @ExampleObject(value = "{\"to\":\"15550100100\",\"message\":\"Your market summary is ready.\"}")))
    @PostMapping("/text")
    public WhatsAppResponses.Envelope<WhatsAppResponses.Sent> text(@Valid @RequestBody WhatsAppRequests.Text r) {
        return ok(service.text(r));
    }

    @Operation(summary = "Send an approved WhatsApp template",
        description = "Submits an approved template by name and locale. Supply component parameters matching the template. "
                + "Language codes with an underscore are converted to hyphens before submission.")
    @ApiResponse(responseCode = "200", description = "Meta accepted the submission. data contains the provider message ID and status SENT.")
    @ApiResponse(responseCode = "400", description = "Invalid JSON, failed field validation, or Meta rejected the recipient or template.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class}),
                    examples = @ExampleObject(value = VALIDATION_EXAMPLE)))
    @ApiResponse(responseCode = "401", description = "Meta rejected the configured WhatsApp credentials.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "429", description = "Meta rate-limited the submission.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "502", description = "The Meta request failed or returned an unusable response.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(description = "Recipient, approved template name and language, and optional template components.",
            required = true, content = @Content(mediaType = "application/json",
                    schema = @Schema(implementation = WhatsAppRequests.Template.class),
                    examples = @ExampleObject(value = "{\"to\":\"15550100100\",\"name\":\"market_summary\",\"languageCode\":\"en_US\",\"components\":[{\"type\":\"body\",\"parameters\":[{\"type\":\"text\",\"text\":\"Market close\"}]}]}")))
    @PostMapping("/template")
    public WhatsAppResponses.Envelope<WhatsAppResponses.Sent> template(@Valid @RequestBody WhatsAppRequests.Template r) {
        return ok(service.template(r));
    }

    @Operation(summary = "Send a WhatsApp image",
        description = "Submits an image by HTTPS URL with an optional caption. Meta retrieves the file from the URL. The "
                + "shared filename field applies to document submissions.")
    @ApiResponse(responseCode = "200", description = "Meta accepted the submission. data contains the provider message ID and status SENT.")
    @ApiResponse(responseCode = "400", description = "Invalid JSON, failed field validation, or Meta rejected the recipient.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class}),
                    examples = @ExampleObject(value = VALIDATION_EXAMPLE)))
    @ApiResponse(responseCode = "401", description = "Meta rejected the configured WhatsApp credentials.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "429", description = "Meta rate-limited the submission.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "502", description = "The Meta request failed or returned an unusable response.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(description = "Recipient, HTTPS image URL and optional caption.",
            required = true, content = @Content(mediaType = "application/json",
                    schema = @Schema(implementation = WhatsAppRequests.Media.class),
                    examples = @ExampleObject(value = "{\"to\":\"15550100100\",\"url\":\"https://example.com/market-chart.png\",\"caption\":\"Market close\"}")))
    @PostMapping("/image")
    public WhatsAppResponses.Envelope<WhatsAppResponses.Sent> image(@Valid @RequestBody WhatsAppRequests.Media r) {
        return ok(service.image(r));
    }

    @Operation(summary = "Send a WhatsApp document",
        description = "Submits a document by HTTPS URL with optional caption and display filename. Meta retrieves the file "
                + "from the URL.")
    @ApiResponse(responseCode = "200", description = "Meta accepted the submission. data contains the provider message ID and status SENT.")
    @ApiResponse(responseCode = "400", description = "Invalid JSON, failed field validation, or Meta rejected the recipient.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class}),
                    examples = @ExampleObject(value = VALIDATION_EXAMPLE)))
    @ApiResponse(responseCode = "401", description = "Meta rejected the configured WhatsApp credentials.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "429", description = "Meta rate-limited the submission.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @ApiResponse(responseCode = "502", description = "The Meta request failed or returned an unusable response.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = WhatsAppResponses.Envelope.class)))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(description = "Recipient, HTTPS document URL, and optional caption and filename.",
            required = true, content = @Content(mediaType = "application/json",
                    schema = @Schema(implementation = WhatsAppRequests.Media.class),
                    examples = @ExampleObject(value = "{\"to\":\"15550100100\",\"url\":\"https://example.com/market-summary.pdf\",\"filename\":\"market-summary.pdf\"}")))
    @PostMapping("/document")
    public WhatsAppResponses.Envelope<WhatsAppResponses.Sent> document(@Valid @RequestBody WhatsAppRequests.Media r) {
        return ok(service.document(r));
    }

    @Operation(summary = "Send text to multiple WhatsApp recipients",
        description = "Submits the same plain-text message to up to 500 recipients with configured concurrency and pacing. "
                + "The request waits for every submission attempt. Inspect each result in input order for acceptance "
                + "or failure.")
    @ApiResponse(responseCode = "200", description = "Batch completed. Each item contains its own success flag, provider message ID and status, or error.")
    @ApiResponse(responseCode = "400", description = "Invalid JSON, recipients list or message.",
            content = @Content(mediaType = "application/json", schema = @Schema(oneOf = {HttpError.class, WhatsAppResponses.Envelope.class})))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(description = "One to 500 recipients, with the same text sent to each.",
            required = true, content = @Content(mediaType = "application/json",
                    schema = @Schema(implementation = WhatsAppRequests.Bulk.class),
                    examples = @ExampleObject(value = "{\"recipients\":[\"15550100100\",\"15550100101\"],\"message\":\"Your market summary is ready.\"}")))
    @PostMapping("/bulk")
    public WhatsAppResponses.Envelope<WhatsAppResponses.BulkResult> bulk(@Valid @RequestBody WhatsAppRequests.Bulk r) {
        return ok(service.bulk(r));
    }

    private static <T> WhatsAppResponses.Envelope<T> ok(T d) {
        return new WhatsAppResponses.Envelope<>(true, "WhatsApp message submitted successfully", d, null);
    }
}
