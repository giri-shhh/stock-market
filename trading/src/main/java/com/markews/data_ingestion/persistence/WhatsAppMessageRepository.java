package com.markews.data_ingestion.persistence;

import java.util.Optional;

import org.springframework.data.mongodb.repository.MongoRepository;

public interface WhatsAppMessageRepository extends MongoRepository<WhatsAppMessage, String> {
    Optional<WhatsAppMessage> findByMetaMessageId(String metaMessageId);
}
