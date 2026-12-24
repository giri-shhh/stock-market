package com.markews.data_ingestion.chat;

import java.util.List;
import java.util.UUID;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class ChatStore {
    private static final int RETAINED_TURNS = 20;
    private final MongoTemplate mongo;

    record Exchange(ChatProvider.Message user, ChatProvider.Message assistant) {}

    @Document("market_chat_conversations")
    record Conversation(@Id String id, String owner, long revision, List<Exchange> exchanges) {}

    ChatStore(MongoTemplate mongo) { this.mongo = mongo; }

    Conversation create(String owner) {
        return mongo.insert(new Conversation(UUID.randomUUID().toString(), owner, 0, List.of()));
    }

    Conversation find(String id, String owner) {
        return mongo.findOne(Query.query(owned(id, owner)), Conversation.class);
    }

    boolean append(Conversation conversation, Exchange exchange) {
        var query = Query.query(owned(conversation.id(), conversation.owner()).and("revision").is(conversation.revision()));
        var update = new Update().inc("revision", 1).push("exchanges").slice(-RETAINED_TURNS).each(exchange);
        return mongo.updateFirst(query, update, Conversation.class).getModifiedCount() == 1;
    }

    private static Criteria owned(String id, String owner) {
        return Criteria.where("_id").is(id).and("owner").is(owner);
    }
}
