package com.markews.data_ingestion.webhook;

import com.markews.data_ingestion.service.WhatsAppMessageService;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

@Component
public class WhatsAppWebhookProcessor {
    private final WhatsAppMessageService messages;
    public WhatsAppWebhookProcessor(WhatsAppMessageService messages) { this.messages = messages; }

    public void process(JsonNode root) {
        JsonNode entries = root.path("entry");
        if (!entries.isArray()) return;
        for (JsonNode entry : entries) for (JsonNode change : entry.path("changes")) {
            JsonNode value = change.path("value");
            for (JsonNode status : value.path("statuses")) {
                String state = status.path("status").asText(null);
                String id = status.path("id").asText(null);
                JsonNode error = status.path("errors").isArray() && !status.path("errors").isEmpty()
                        ? status.path("errors").get(0) : null;
                messages.status(id, state, error == null ? null : error.path("code").asText(null),
                        error == null ? null : error.path("title").asText(null));
            }
            for (JsonNode message : value.path("messages")) {
                if ("text".equals(message.path("type").asText()))
                    messages.incoming(message.path("id").asText(null), message.path("from").asText(null));
            }
        }
    }
}
