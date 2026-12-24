package com.markews.data_ingestion.service;

import com.markews.data_ingestion.persistence.WhatsAppMessage;
import com.markews.data_ingestion.persistence.WhatsAppMessageRepository;
import java.time.Instant;
import org.springframework.stereotype.Service;

@Service
public class WhatsAppMessageService {
    private final WhatsAppMessageRepository repository;
    public WhatsAppMessageService(WhatsAppMessageRepository repository) { this.repository = repository; }

    public void submitted(String recipient, String type, String messageId) {
        if (messageId == null || messageId.isBlank()) return;
        Instant now = Instant.now();
        repository.save(new WhatsAppMessage(messageId, recipient, type, null, messageId, "SENT",
                null, null, now, now, null, null, now));
    }

    public void status(String messageId, String status, String errorCode, String errorMessage) {
        if (messageId == null || messageId.isBlank()) return;
        repository.findByMetaMessageId(messageId).ifPresent(old -> {
            Instant now = Instant.now();
            String next = status == null ? old.status() : status.toUpperCase();
            if (!allowed(old.status(), next)) return;
            repository.save(new WhatsAppMessage(old.id(), old.recipient(), old.messageType(), old.messageContent(),
                    old.metaMessageId(), next, errorCode, errorMessage, old.createdAt(),
                    old.sentAt() == null && next.equals("SENT") ? now : old.sentAt(),
                    next.equals("DELIVERED") ? now : old.deliveredAt(),
                    next.equals("READ") ? now : old.readAt(), now));
        });
    }

    public void incoming(String messageId, String sender) {
        if (messageId == null || messageId.isBlank() || repository.findByMetaMessageId(messageId).isPresent()) return;
        Instant now = Instant.now();
        repository.save(new WhatsAppMessage(messageId, sender, "INBOUND_TEXT", null, messageId,
                "RECEIVED", null, null, now, null, null, null, now));
    }

    private static boolean allowed(String old, String next) {
        if (old == null || old.equals(next)) return true;
        return switch (old) {
            case "SENT" -> next.equals("DELIVERED") || next.equals("READ") || next.equals("FAILED");
            case "DELIVERED" -> next.equals("READ");
            default -> false;
        };
    }
}
