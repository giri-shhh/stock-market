package com.markews.data_ingestion.persistence;

import java.time.Instant;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

@Document("whatsapp_messages")
public record WhatsAppMessage(@Id String id,
                              String recipient,
                              String messageType,
                              String messageContent,
                              String metaMessageId,
                              String status,
                              String errorCode,
                              String errorMessage,
                              Instant createdAt,
                              Instant sentAt,
                              Instant deliveredAt,
                              Instant readAt,
                              Instant updatedAt) {
}
