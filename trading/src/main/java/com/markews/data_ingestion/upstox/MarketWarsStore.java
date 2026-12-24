package com.markews.data_ingestion.upstox;

import java.time.LocalDate;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.stereotype.Repository;

@Repository
class MarketWarsStore {
    private static final String COLLECTION = "market_wars_sessions";
    private final MongoTemplate mongo;

    MarketWarsStore(MongoTemplate mongo) { this.mongo = mongo; }

    MarketWarsEngine.Checkpoint load(String instrument, LocalDate date) {
        var document = mongo.findById(id(instrument, date), Session.class, COLLECTION);
        return document == null ? null : document.checkpoint();
    }

    void save(String instrument, LocalDate date, MarketWarsEngine.Checkpoint checkpoint) {
        mongo.save(new Session(id(instrument, date), checkpoint), COLLECTION);
    }

    private static String id(String instrument, LocalDate date) { return instrument + "/" + date; }
    private record Session(@Id String id, MarketWarsEngine.Checkpoint checkpoint) {}
}
