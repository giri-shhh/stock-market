package com.markews.data_ingestion.service;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.BitcoinCandle;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import com.markews.data_ingestion.persistence.MarketSyncStateDocument;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

import static org.mockito.Mockito.*;

class CoinDcxHistoricalDataServiceTest {
    @Test
    void recoversFromEachPairsCheckpointAndContinuesWhenAnotherPairFails() {
        var btc = new CoinDcxMarket("BTCINR", "I-BTC_INR", true, "BTC", "INR");
        var sol = new CoinDcxMarket("SOLUSDT", "B-SOL_USDT", true, "SOL", "USDT");
        var eth = new CoinDcxMarket("ETHINR", "I-ETH_INR", true, "ETH", "INR");
        var resolver = mock(CoinDcxMarketResolver.class);
        var rest = mock(CoinDcxRestClient.class);
        var storage = mock(MarketPersistenceService.class);
        var props = mock(CoinDcxProperties.class);
        var config = mock(CoinDcxProperties.History.class);
        when(props.history()).thenReturn(config);
        when(config.enabled()).thenReturn(true);
        when(config.persistenceEnabled()).thenReturn(true);
        when(config.intervals()).thenReturn(List.of("1h"));
        when(config.lookbackDays("1h")).thenReturn(1L);
        when(config.overlapCandles()).thenReturn(2L);
        when(config.requestLimit()).thenReturn(100);
        when(resolver.catalog()).thenReturn(new CoinDcxMarketResolver.Catalog(
                List.of(btc, sol, eth), List.of(btc, sol, eth), List.of(btc, sol), btc, eth));

        Instant now = Instant.now();
        Instant checkpoint = now.minusSeconds(10_800);
        when(storage.syncState(sol.pair(), "1h")).thenReturn(new MarketSyncStateDocument(
                null, "COINDCX", "SPOT", sol.symbol(), sol.pair(), "1h", checkpoint, checkpoint,
                checkpoint, checkpoint, "COMPLETE", null, now));
        when(rest.candles(eq(btc.symbol()), eq(btc.pair()), eq("1h"), anyLong(), anyLong(), eq(100)))
                .thenThrow(new IllegalStateException("BTC request failed"));
        var candle = new BitcoinCandle(sol.symbol(), sol.pair(), "1h", now.minusSeconds(7200),
                now.minusSeconds(3600), BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE,
                BigDecimal.ONE, BigDecimal.ONE, null, true);
        long start = checkpoint.minusSeconds(7200).toEpochMilli();
        when(rest.candles(eq(sol.symbol()), eq(sol.pair()), eq("1h"), eq(start), anyLong(), eq(100)))
                .thenReturn(List.of(candle));

        var metrics = new SimpleMeterRegistry();
        new CoinDcxHistoricalDataService(rest, resolver, storage, props, metrics).syncAll();
        metrics.close();

        verify(storage).persistCandles(List.of(candle));
        verify(storage).syncState(argThat(state -> state.pair().equals(btc.pair()) && state.syncStatus().equals("FAILED")));
        verify(storage).syncState(argThat(state -> state.pair().equals(sol.pair())
                && candle.openTime().equals(state.lastPersistedCandleTime())));
        verify(rest).candles(eq(btc.symbol()), eq(btc.pair()), eq("1h"), anyLong(), anyLong(), eq(100));
        verify(rest).candles(eq(sol.symbol()), eq(sol.pair()), eq("1h"), eq(start), anyLong(), eq(100));
        verifyNoMoreInteractions(rest);
    }
}
