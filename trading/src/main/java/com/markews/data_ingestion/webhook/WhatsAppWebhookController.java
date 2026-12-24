package com.markews.data_ingestion.webhook;

import com.markews.data_ingestion.dto.HttpError;
import com.markews.data_ingestion.config.WhatsAppProperties;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.json.JsonMapper;

@Tag(name = "WhatsApp Webhook", description = "Meta subscription verification and signed callbacks for WhatsApp delivery and incoming text events.")
@RestController
@RequestMapping("/api/v1/whatsapp/webhook")
public class WhatsAppWebhookController {
    private final WhatsAppProperties properties;
    private final WhatsAppWebhookProcessor processor;
    private final JsonMapper mapper = JsonMapper.builder().build();
    public WhatsAppWebhookController(WhatsAppProperties properties, WhatsAppWebhookProcessor processor) {
        this.properties = properties; this.processor = processor;
    }
    @Operation(summary = "Verify the Meta webhook subscription",
        description = "Meta sends a subscribe request with a verification token and challenge. The service checks the "
                + "configured token and echoes the challenge verbatim on success.")
    @ApiResponse(responseCode = "200", description = "The literal hub.challenge value.",
            content = @Content(mediaType = "text/plain", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "\"123456789\"")))
    @ApiResponse(responseCode = "403", description = "Missing or incorrect verification fields, or the verification token is not configured.",
            content = @Content(mediaType = "text/plain", schema = @Schema(type = "string"),
                    examples = @ExampleObject(value = "Webhook verification failed")))
    @GetMapping
    public ResponseEntity<String> verify(
            @Parameter(description = "Meta subscription mode. Use subscribe.", required = true, example = "subscribe",
                       schema = @Schema(allowableValues = {"subscribe"}))
            @RequestParam(name="hub.mode", required=false) String mode,
            @Parameter(description = "Configured webhook verification token.", required = true)
            @RequestParam(name="hub.verify_token", required=false) String token,
            @Parameter(description = "Challenge to echo verbatim after verification.", required = true, example = "\"123456789\"")
            @RequestParam(name="hub.challenge", required=false) String challenge) {
        String expected = properties.api().webhookVerifyToken();
        if ("subscribe".equals(mode) && expected != null && !expected.isBlank() && expected.equals(token) && challenge != null)
            return ResponseEntity.ok(challenge);
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body("Webhook verification failed");
    }
    @Operation(summary = "Receive Meta WhatsApp webhook events",
        description = "Verifies the HMAC-SHA256 signature against the exact request bytes before parsing the JSON. The "
                + "service stores recognized message status updates and records inbound text message IDs and senders.")
    @ApiResponse(responseCode = "200", description = "Verified callback acknowledged.",
            content = @Content)
    @ApiResponse(responseCode = "400", description = "The request body is missing.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @ApiResponse(responseCode = "401", description = "The signature is missing, malformed or invalid, or the signing secret is not configured.",
            content = @Content)
    @ApiResponse(responseCode = "500", description = "The verified payload could not be parsed or processed.",
            content = @Content(mediaType = "application/json", schema = @Schema(implementation = HttpError.class)))
    @io.swagger.v3.oas.annotations.parameters.RequestBody(
            description = "Meta webhook event envelope. Preserve the raw JSON bytes when calculating the signature.",
            required = true, content = @Content(mediaType = "application/json", schema = @Schema(type = "object"),
                    examples = @ExampleObject(value = "{\"object\":\"whatsapp_business_account\",\"entry\":[{\"changes\":[{\"field\":\"messages\",\"value\":{\"messaging_product\":\"whatsapp\",\"statuses\":[{\"id\":\"wamid.example\",\"status\":\"delivered\"}]}}]}]}")))
    @PostMapping
    public ResponseEntity<Void> receive(
            @RequestBody byte[] body,
            @Parameter(description = "HMAC-SHA256 of the unmodified request bytes, in hex prefixed with sha256=.", required = true)
            @RequestHeader(name="X-Hub-Signature-256", required=false) String signature) throws Exception {
        if (!validSignature(body, signature)) return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        processor.process(mapper.readTree(body));
        return ResponseEntity.ok().build();
    }
    private boolean validSignature(byte[] body, String supplied) throws Exception {
        String secret = properties.api().appSecret();
        if (secret == null || secret.isBlank() || supplied == null || !supplied.startsWith("sha256=")) return false;
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] expected = mac.doFinal(body);
        byte[] actual;
        try {
            actual = java.util.HexFormat.of().parseHex(supplied.substring(7));
        } catch (IllegalArgumentException e) { return false; }
        return MessageDigest.isEqual(expected, actual);
    }
}
