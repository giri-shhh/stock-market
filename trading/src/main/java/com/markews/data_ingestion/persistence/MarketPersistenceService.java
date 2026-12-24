package com.markews.data_ingestion.persistence;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.domain.*;
import com.markews.data_ingestion.config.CoinDcxProperties;

import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import org.bson.Document;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.index.IndexOperations;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Service;
import io.micrometer.core.instrument.MeterRegistry;

@Service
public class MarketPersistenceService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger log = LoggerFactory.getLogger(MarketPersistenceService.class);
    private final MongoTemplate mongo;
    private final MeterRegistry metrics;
    private final CoinDcxProperties p;
    private final Map<String, AtomicLong> quoteWriteTimes = new ConcurrentHashMap<>();
    private volatile boolean indexesReady;

    public MarketPersistenceService(MongoTemplate mongo, MeterRegistry metrics, CoinDcxProperties p) {
        this.mongo = mongo;
        this.metrics = metrics;
        this.p = p;
    }

    public void ensureIndexes() {
        if (!indexesReady) initializeIndexes();
    }

    private synchronized void initializeIndexes() {
        if (indexesReady) return;
        IndexOperations candles = mongo.indexOps("market_candles");
        candles.createIndex(new Index().on("exchange", Sort.Direction.ASC).on("marketType", Sort.Direction.ASC).on("pair", Sort.Direction.ASC).on("interval", Sort.Direction.ASC).on("openTime", Sort.Direction.ASC).unique().named("uq_market_candle"));
        candles.createIndex(new Index().on("pair", Sort.Direction.ASC).on("interval", Sort.Direction.ASC).on("openTime", Sort.Direction.DESC).named("ix_candle_pair_interval_time"));
        candles.createIndex(new Index().on("exchange", Sort.Direction.ASC).on("marketType", Sort.Direction.ASC).on("symbol", Sort.Direction.ASC).named("ix_candle_market_symbol"));
        mongo.indexOps("market_quotes").createIndex(new Index().on("exchange", Sort.Direction.ASC).on("marketType", Sort.Direction.ASC).on("pair", Sort.Direction.ASC).unique().named("uq_market_quote"));
        mongo.indexOps("market_trades").createIndex(new Index().on("exchange", Sort.Direction.ASC).on("pair", Sort.Direction.ASC).on("tradeTimestamp", Sort.Direction.DESC).named("ix_trade_pair_time"));
        mongo.indexOps("market_trades").createIndex(new Index().on("createdAt", Sort.Direction.ASC).expire(Duration.ofDays(p.history().tradeRetentionDays())).named("ttl_trade_retention"));
        mongo.indexOps("market_sync_state").createIndex(new Index().on("exchange", Sort.Direction.ASC).on("pair", Sort.Direction.ASC).on("interval", Sort.Direction.ASC).unique().named("uq_sync_state"));
        indexesReady = true;
    }

    public void persistCandles(List<BitcoinCandle> values) {
        if (values.isEmpty()) return;
        var bulk = mongo.bulkOps(BulkOperations.BulkMode.UNORDERED, MarketCandleDocument.class);
        Instant now = Instant.now();
        for (BitcoinCandle c : values) {
            if (!c.completed() || c.openTime() == null) continue;
            Query q = Query.query(Criteria.where("exchange").is("COINDCX").and("marketType").is("SPOT").and("pair").is(c.pair()).and("interval").is(c.interval()).and("openTime").is(c.openTime()));
            Update u = new Update().set("symbol", c.symbol()).set("closeTime", c.closeTime()).set("open", c.open()).set("high", c.high()).set("low", c.low()).set("close", c.close()).set("volume", c.volume()).set("quoteVolume", c.quoteVolume()).set("completed", true).set("updatedAt", now).setOnInsert("exchange", "COINDCX").setOnInsert("marketType", "SPOT").setOnInsert("pair", c.pair()).setOnInsert("interval", c.interval()).setOnInsert("openTime", c.openTime()).setOnInsert("createdAt", now);
            bulk.upsert(q, u);
        }
        try {
            long started = System.nanoTime();
            try {
                if (values.size() > 1) telemetry.flow("market.ingestion.batch").observe(() -> { bulk.execute(); });
                else bulk.execute();
            } finally {
                telemetry.batchWrite.record(System.nanoTime() - started, java.util.concurrent.TimeUnit.NANOSECONDS);
            }
            long count = values.stream().filter(BitcoinCandle::completed).count();
            metrics.counter("market_data_candles_persisted_total").increment(count);
            metrics.counter("market_data_persistence_success_total", "kind", "candle").increment(count);
        } catch (Exception e) {
            metrics.counter("market_data_persistence_failure_total", "kind", "candle").increment();
            throw e;
        }
    }

    public void persistQuote(BitcoinQuote q) {
        if (q == null || q.lastPrice() == null) return;
        String key = "COINDCX|" + q.pair();
        long now = System.currentTimeMillis();
        AtomicLong last = quoteWriteTimes.computeIfAbsent(key, k -> new AtomicLong());
        long previous = last.get();
        if (now - previous < p.history().quoteWriteIntervalMs() || !last.compareAndSet(previous, now)) return;
        try {
            Query query = Query.query(Criteria.where("exchange").is("COINDCX").and("marketType").is("SPOT").and("pair").is(q.pair()));
            Update u = new Update().set("symbol", q.symbol()).set("lastPrice", q.lastPrice()).set("bidPrice", q.bidPrice()).set("askPrice", q.askPrice()).set("high24h", q.high24h()).set("low24h", q.low24h()).set("volume24h", q.volume24h()).set("change24h", q.change24h()).set("exchangeTimestamp", q.exchangeTimestamp()).set("receivedAt", q.receivedAt()).set("updatedAt", Instant.now()).setOnInsert("exchange", "COINDCX").setOnInsert("marketType", "SPOT").setOnInsert("pair", q.pair());
            mongo.upsert(query, u, MarketQuoteDocument.class);
            metrics.counter("market_data_persistence_success_total", "kind", "quote").increment();
        } catch (Exception e) {
            last.set(previous);
            metrics.counter("market_data_persistence_failure_total", "kind", "quote").increment();
            throw e;
        }
    }

    /**
     * CoinDCX public new-trade messages currently provide no trade identifier. Such events are append-only and TTL-retained; duplicate delivery cannot be distinguished reliably.
     */
    public void persistTrade(BitcoinTrade t, String pair) {
        Instant now = Instant.now();
        try {
            String id = t.tradeId() == null ? null : "COINDCX|SPOT|" + pair + "|" + t.tradeId();
            MarketTradeDocument doc = new MarketTradeDocument(id, "COINDCX", "SPOT", t.symbol(), pair, t.tradeId(), t.tradePrice(), t.quantity(), t.tradeTimestamp(), t.maker(), t.receivedAt(), now);
            mongo.save(doc);
            metrics.counter("market_data_persistence_success_total", "kind", "trade").increment();
        } catch (Exception e) {
            metrics.counter("market_data_persistence_failure_total", "kind", "trade").increment();
            throw e;
        }
    }

    public List<BitcoinCandle> candles(String pair, String interval, Instant start, Instant end, int limit, int page) {
        Query q = candleQuery(pair, interval, start, end);
        q.with(Sort.by(Sort.Direction.DESC, "openTime")).skip((long) page * limit).limit(limit);
        return mongo.find(q, MarketCandleDocument.class).stream().map(MarketPersistenceService::toCandle).toList();
    }

    public List<MarketTradeDocument> trades(String pair, Instant start, Instant end, int limit, int page) {
        Criteria c = Criteria.where("pair").is(pair);
        if (start != null || end != null)
            c.and("tradeTimestamp").gte(start == null ? Instant.EPOCH : start).lte(end == null ? Instant.now() : end);
        Query q = Query.query(c).with(Sort.by(Sort.Direction.DESC, "tradeTimestamp")).skip((long) page * limit).limit(limit);
        return mongo.find(q, MarketTradeDocument.class);
    }

    public long candleCount(String pair, String interval) {
        return mongo.count(Query.query(Criteria.where("pair").is(pair).and("interval").is(interval)), MarketCandleDocument.class);
    }

    public List<MarketCandleDocument> candleWindow(String pair, String interval, Instant start, Instant end, int max) {
        Query q = candleQuery(pair, interval, start, end).with(Sort.by(Sort.Direction.ASC, "openTime")).limit(max);
        return mongo.find(q, MarketCandleDocument.class);
    }

    public Instant earliest(String pair, String interval) {
        Query q = Query.query(Criteria.where("pair").is(pair).and("interval").is(interval)).with(Sort.by(Sort.Direction.ASC, "openTime")).limit(1);
        var d = mongo.findOne(q, MarketCandleDocument.class);
        return d == null ? null : d.openTime();
    }

    public Instant latest(String pair, String interval) {
        Query q = Query.query(Criteria.where("pair").is(pair).and("interval").is(interval)).with(Sort.by(Sort.Direction.DESC, "openTime")).limit(1);
        var d = mongo.findOne(q, MarketCandleDocument.class);
        return d == null ? null : d.openTime();
    }

    public Instant latestQuoteUpdatedAt(String pair) {
        var q = Query.query(Criteria.where("pair").is(pair));
        var d = mongo.findOne(q, MarketQuoteDocument.class);
        return d == null ? null : d.updatedAt();
    }

    public BitcoinQuote latestQuote(String pair) {
        var d = mongo.findOne(Query.query(Criteria.where("pair").is(pair)), MarketQuoteDocument.class);
        return d == null ? null : new BitcoinQuote(d.symbol(), d.pair(), d.lastPrice(), d.bidPrice(), d.askPrice(), d.high24h(), d.low24h(), d.volume24h(), d.change24h(), d.exchangeTimestamp(), d.receivedAt(), "MONGODB");
    }

    public long tradeCount(String pair) {
        return mongo.count(Query.query(Criteria.where("pair").is(pair)), MarketTradeDocument.class);
    }

    public MarketSyncStateDocument syncState(String pair, String interval) {
        return mongo.findOne(Query.query(Criteria.where("exchange").is("COINDCX").and("pair").is(pair).and("interval").is(interval)), MarketSyncStateDocument.class);
    }

    public void syncState(MarketSyncStateDocument state) {
        Query q = Query.query(Criteria.where("exchange").is(state.exchange()).and("pair").is(state.pair()).and("interval").is(state.interval()));
        Update u = new Update().set("marketType", state.marketType()).set("symbol", state.symbol()).set("lastSuccessfulSyncAt", state.lastSuccessfulSyncAt()).set("lastPersistedCandleTime", state.lastPersistedCandleTime()).set("lastRequestedStartTime", state.lastRequestedStartTime()).set("lastRequestedEndTime", state.lastRequestedEndTime()).set("syncStatus", state.syncStatus()).set("lastError", state.lastError()).set("updatedAt", Instant.now());
        mongo.upsert(q, u, MarketSyncStateDocument.class);
    }

    public boolean ping() {
        try {
            mongo.getDb().runCommand(new Document("ping", 1));
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private Query candleQuery(String pair, String interval, Instant start, Instant end) {
        Criteria c = Criteria.where("pair").is(pair).and("interval").is(interval);
        if (start != null || end != null)
            c.and("openTime").gte(start == null ? Instant.EPOCH : start).lte(end == null ? Instant.now() : end);
        return Query.query(c);
    }

    private static BitcoinCandle toCandle(MarketCandleDocument d) {
        return new BitcoinCandle(d.symbol(), d.pair(), d.interval(), d.openTime(), d.closeTime(), d.open(), d.high(), d.low(), d.close(), d.volume(), d.quoteVolume(), d.completed());
    }
}
