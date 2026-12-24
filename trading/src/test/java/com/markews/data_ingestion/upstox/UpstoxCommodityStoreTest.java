package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxCommodityData.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;

class UpstoxCommodityStoreTest {
    private static final String KEY = "GLOBAL_INDICATOR|BZUSD";
    private static final Instant TIME = Instant.parse("2026-11-24T08:00:00Z");
    private final MongoTemplate mongo = mock(MongoTemplate.class);
    private final UpstoxCommodityStore store = new UpstoxCommodityStore(mongo);

    @Test
    void quoteRetriesTheSameGuardedUpdateAfterAConcurrentInsert() {
        var data = new QuoteData(BigDecimal.TEN, null, null, null, null, null, Transport.WEBSOCKET,
                Source.LAST_TRADE, TIME, TIME, TIME);
        when(mongo.upsert(any(), any(), eq("market_quotes"))).thenThrow(new DuplicateKeyException("concurrent insert"));
        store.saveQuote(KEY, "BRENT", data, TIME, 400);

        var query = ArgumentCaptor.forClass(Query.class);
        var update = ArgumentCaptor.forClass(Update.class);
        verify(mongo).upsert(query.capture(), update.capture(), eq("market_quotes"));
        verify(mongo).updateFirst(same(query.getValue()), same(update.getValue()), eq("market_quotes"));
        var filter = query.getValue().getQueryObject();
        assertEquals("UPSTOX", filter.getString("provider"));
        assertEquals(KEY, filter.getString("instrumentKey"));
        assertTrue(filter.containsKey("$or"));
        assertEquals(data, update.getValue().getUpdateObject().get("$set", Document.class).get("data"));
    }

    @Test
    void anInProgressCandleAndItsConfirmationUpsertTheSameSeriesKey() {
        var bulk = mock(BulkOperations.class);
        when(mongo.bulkOps(eq(BulkOperations.BulkMode.UNORDERED), any(Class.class), eq("market_candles")))
                .thenReturn(bulk);
        var provisional = new Candle(TIME, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN,
                null, null, false, TIME);
        var confirmed = new Candle(TIME, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN,
                null, null, true, TIME.plusSeconds(100));
        store.saveCandles(KEY, "BRENT", Interval.MINUTE, List.of(provisional), 400);
        store.saveCandles(KEY, "BRENT", Interval.MINUTE, List.of(confirmed), 400);

        var query = ArgumentCaptor.forClass(Query.class);
        var update = ArgumentCaptor.forClass(Update.class);
        verify(bulk, times(2)).upsert(query.capture(), update.capture());
        var filter = query.getAllValues().getFirst().getQueryObject();
        assertEquals(new Document("provider", "UPSTOX").append("instrumentKey", KEY)
                .append("interval", "1m").append("timestamp", TIME), filter);
        assertEquals(filter, query.getAllValues().getLast().getQueryObject());
        assertEquals(provisional, update.getAllValues().getFirst().getUpdateObject().get("$set", Document.class).get("provisional"));
        assertEquals(confirmed, update.getAllValues().getLast().getUpdateObject().get("$set", Document.class).get("confirmed"));
        verify(bulk, times(2)).execute();
    }
}
