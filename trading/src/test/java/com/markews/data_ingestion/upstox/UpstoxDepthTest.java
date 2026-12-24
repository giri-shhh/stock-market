package com.markews.data_ingestion.upstox;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxIndices.Contract;
import com.markews.data_ingestion.upstox.UpstoxIndices.Depth;
import com.markews.data_ingestion.upstox.UpstoxIndices.Level;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.mongodb.client.MongoClients;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class UpstoxDepthTest {
    @Test
    void resolvesKnownContractsAndRejectsUnqualifiedKeys() throws Exception {
        var markets = mock(UpstoxMarkets.class);
        var indices = mock(UpstoxIndices.class);
        var store = mock(UpstoxDepthStore.class);
        var mvc = MockMvcBuilders.standaloneSetup(
                new UpstoxDepthController(markets, mock(UpstoxStocks.class), indices, store)).build();
        var key = "NSE_FO|426";
        var expiry = LocalDate.of(2026, 12, 22);
        when(indices.depthContract("nifty-50", key, expiry))
                .thenReturn(new Contract(key, "NIFTY CE", "CE", expiry, BigDecimal.TEN));
        mvc.perform(get("/api/v1/market/upstox/order-book/history").param("index", "nifty-50")
                .param("contract", key).param("expiry", expiry.toString())
                .param("from", "0").param("through", "100").param("seconds", "15"))
                .andExpect(status().isOk()).andExpect(content().json("[]"));
        verify(store).history(key + "/" + expiry, 0, 100, 15);
        mvc.perform(get("/api/v1/market/upstox/order-book/stream").param("contract", key))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(markets);
    }

    @Test
    void routesSharedEquityBooksOnceRejectsLateTicksAndReleasesAfterLastViewer() {
        var service = mock(BitcoinMarketStreamService.class);
        var channel = mock(BitcoinMarketStreamService.OrderedChannel.class);
        when(service.orderedChannel()).thenReturn(channel);
        when(channel.hasSubscribers()).thenReturn(true);
        var writes = new ArrayList<Depth>();
        var stream = new UpstoxDepthStream(service, writes::add);
        var cash = new Contract("NSE_EQ|INE002A01018", "Reliance", "EQ", null, null);
        var now = Instant.parse("2026-12-18T05:00:00Z");
        stream.subscribe(cash);
        stream.subscribe(cash);
        verify(service).orderedChannel();
        assertThat(stream.flush(now, segment -> segment.equals("NSE_EQ") ? Market.OPEN : Market.CLOSED, true, true))
                .containsExactly(cash.key());
        var levels = MarketDataFeed.MarketLevel.newBuilder();
        for (int i = 1; i <= 7; i++) {
            levels.addBidAskQuote(MarketDataFeed.Quote.newBuilder().setBidP(i).setBidQ(10L * i));
        }
        var feed = MarketDataFeed.MarketFullFeed.newBuilder().setMarketLevel(levels).build();
        stream.tick(cash.key(), feed, now, now, true);
        stream.tick(cash.key(), feed, now, now, true);
        stream.tick(cash.key(), feed, now.minusMillis(1), now, true);
        stream.tick(cash.key(), feed, now.plusSeconds(30), now, true);
        assertThat(writes).hasSize(1);
        assertThat(writes.getFirst().bids()).hasSize(7);
        assertThat(writes.getFirst().bids().getFirst().price()).isEqualByComparingTo("7");
        assertThat(writes.getFirst().asks()).isEmpty();
        stream.flush(now.plusSeconds(16), segment -> Market.OPEN, true, true);
        verify(channel).publish(eq("depth"), argThat(data -> data instanceof UpstoxDepthStream.Snapshot snapshot
                && snapshot.status() == UpstoxDepthStream.Status.STALE));
        when(channel.hasSubscribers()).thenReturn(false);
        assertThat(stream.flush(now, segment -> Market.OPEN, true, true)).isEmpty();
        stream.tick(cash.key(), feed, now.plusMillis(5), now, true);
        assertThat(writes).hasSize(1);
    }

    private Depth book(long time) {
        return new Depth("NSE_EQ|X", "X", null, time,
                List.of(new Level(new BigDecimal("14.35"), BigDecimal.TEN)), List.of());
    }

    @Test
    void keepsLastObservationAndDoesNotBackfillEmptyBuckets() {
        var store = new UpstoxDepthStore(null, 5, 14);
        store.offer(book(4900));
        store.offer(book(1200));
        store.offer(book(10500));
        assertThat(store.drain(4999)).isEmpty();
        assertThat(store.drain(5000).values()).containsExactly(book(4900));
        assertThat(store.drain(15000).values()).containsExactly(book(10500));
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "DEPTH_TEST_MONGO_URI", matches = ".+")
    void timeSeriesRetentionAndSampleRoundTrip() {
        try (var client = MongoClients.create(System.getenv("DEPTH_TEST_MONGO_URI"))) {
            var mongo = new MongoTemplate(client, "depth_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var store = new UpstoxDepthStore(mongo, 5, 14);
                var start = System.currentTimeMillis() / 60000 * 60000 - 60000;
                store.offer(book(start + 100));
                store.offer(book(start + 7000));
                store.flush();
                assertThat(store.history("NSE_EQ|X", start, start + 60000, 5)).hasSize(2);
                var rows = store.history("NSE_EQ|X", start, start + 60000, 15);
                assertThat(rows).hasSize(1);
                assertThat(rows.getFirst().timestamp()).isEqualTo(start + 7000);
                assertThat(rows.getFirst().bids()).isEqualTo(book(0).bids());
                var options = mongo.getDb().listCollections().filter(new org.bson.Document("name", UpstoxDepthStore.COLLECTION))
                        .first().get("options", org.bson.Document.class);
                assertThat(options.get("timeseries", org.bson.Document.class).getString("metaField")).isEqualTo("instrument");
                assertThat(((Number) options.get("expireAfterSeconds")).longValue()).isEqualTo(14 * 86400);
            } finally {
                mongo.getDb().drop();
            }
        }
    }
}
