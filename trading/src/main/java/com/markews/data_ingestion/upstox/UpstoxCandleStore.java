package com.markews.data_ingestion.upstox;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import com.markews.data_ingestion.upstox.UpstoxMarketState.Candle;
import com.markews.data_ingestion.upstox.UpstoxMarketState.CandleSnapshot;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class UpstoxCandleStore {
    private static final String COLLECTION = "upstox_candle_sessions";
    private static final int RETENTION_DAYS = 28;
    private final MongoTemplate mongo;

    UpstoxCandleStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    void ensureIndexes() {
        mongo.indexOps(COLLECTION).createIndex(new Index().on("expiresAt", Sort.Direction.ASC).expire(Duration.ZERO));
    }

    CandleSnapshot load(Instrument instrument, LocalDate today) {
        var prefix = storageKey(instrument) + "/";
        var query = Query.query(Criteria.where("_id").gte(prefix + today.minusDays(RETENTION_DAYS))
                .lte(prefix + today)).with(Sort.by(Sort.Direction.DESC, "_id"));
        var saved = mongo.findOne(query, StoredSession.class, COLLECTION);
        if (saved == null) return null;
        var bars = new TreeMap<Long, Candle>();
        if (saved.provisional() != null) saved.provisional().values().forEach(bar -> bars.put(bar.start(), bar));
        if (saved.confirmed() != null) saved.confirmed().values().forEach(bar -> bars.put(bar.start(), bar));
        if (bars.isEmpty()) return null;
        return new CandleSnapshot(instrument.id(), "1m", LocalDate.parse(saved.session()),
                List.copyOf(bars.values()), bars.firstKey(), bars.lastKey(), saved.previousClose());
    }

    void save(Instrument instrument, CandleSnapshot snapshot) {
        var session = snapshot.session();
        var query = Query.query(Criteria.where("_id").is(storageKey(instrument) + "/" + session));
        var update = new Update().setOnInsert("session", session.toString())
                .setOnInsert("expiresAt", Date.from(session.plusDays(RETENTION_DAYS + 1)
                        .atStartOfDay(UpstoxMarketState.IST).toInstant()));
        if (snapshot.previousClose() != null) update.set("previousClose", snapshot.previousClose());
        // Concurrent writers can fill gaps. A provisional write cannot overwrite a confirmed candle.
        for (var bar : snapshot.candles()) {
            update.set((bar.provisional() ? "provisional." : "confirmed.") + bar.start(), bar);
        }
        try {
            mongo.upsert(query, update, COLLECTION);
        } catch (DuplicateKeyException concurrentInsert) {
            mongo.updateFirst(query, update, COLLECTION);
        }
    }

    private static String storageKey(Instrument instrument) {
        // Exchange tokens can be reused once a contract expires.
        return instrument.contract() == null ? instrument.instrumentKey() : instrument.cacheKey();
    }

    private record StoredSession(String session, Map<String, Candle> provisional,
                                 Map<String, Candle> confirmed, BigDecimal previousClose) {}
}
