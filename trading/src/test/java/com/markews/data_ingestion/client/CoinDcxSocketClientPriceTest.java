package com.markews.data_ingestion.client;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.service.*;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import com.markews.data_ingestion.domain.BitcoinCandle;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class CoinDcxSocketClientPriceTest {
    private final CoinDcxMarket bitcoin = new CoinDcxMarket("BTCINR", "I-BTC_INR", true, "BTC", "INR");
    private final CoinDcxMarket ethereum = new CoinDcxMarket("ETHINR", "I-ETH_INR", true, "ETH", "INR");
    private final CoinDcxMarket third = new CoinDcxMarket("SOLUSDT", "B-SOL_USDT", true, "SOL", "USDT");
    private final List<CoinDcxMarket> tracked = List.of(bitcoin, ethereum, third);
    private final BitcoinMarketCache cache = new BitcoinMarketCache(new SimpleMeterRegistry());
    private final SpotMarketService spot = mock(SpotMarketService.class);
    private final ObjectMapper mapper = JsonMapper.builder().build();

    @Test
    void routesTaggedAndBatchedPricesWithoutGuessingTheMarketOfAnonymousTicks() {
        var properties = mock(CoinDcxProperties.class);
        when(properties.symbol()).thenReturn(bitcoin.symbol());
        when(properties.socket()).thenReturn(new CoinDcxProperties.Socket(1000, 30000, 2));
        var socket = new CoinDcxSocketClient(properties, mock(CoinDcxMarketResolver.class), cache,
                mock(BitcoinMarketStreamService.class), mapper, mock(MarketDataPersistenceQueue.class),
                mock(MarketDataRecoveryService.class), spot);
        try {
            socket.handlePrices(false, new Object[]{"""
                    {"channel":"I-ETH_INR@prices","data":"{\\"p\\":\\"180002.20\\",\\"T\\":1795295738000}"}
                    """}, bitcoin, tracked);
            verify(spot).socketPrice(eq(ethereum), eq(new BigDecimal("180002.20")),
                    eq(Instant.ofEpochMilli(1795295738000L)), any(Instant.class));
            assertNull(cache.quote());

            socket.handlePrices(true, new Object[]{"""
                    {"data":{"prices":{"BTCINR":6481555.5,"ETHINR":181830.8,"ETHUSDT":1688.1,"SOLUSDT":144.2},"ts":1795295738121}}
                    """}, bitcoin, tracked);
            verify(spot).socketPrice(eq(ethereum), eq(new BigDecimal("181830.8")),
                    eq(Instant.ofEpochMilli(1795295738121L)), any(Instant.class));
            verify(spot).socketPrice(eq(third), eq(new BigDecimal("144.2")),
                    eq(Instant.ofEpochMilli(1795295738121L)), any(Instant.class));
            verify(spot).socketPrice(eq(bitcoin), eq(new BigDecimal("6481555.5")),
                    eq(Instant.ofEpochMilli(1795295738121L)), any(Instant.class));
            assertEquals(new BigDecimal("6481555.5"), cache.quote().lastPrice());
            assertEquals("BTCINR", cache.quote().symbol());

            socket.handlePrices(false, new Object[]{"""
                    {"data":{"p":"0.01","T":1795295739000,"pr":"spot"}}
                    """}, bitcoin, tracked);
            socket.handlePrices(true, new Object[]{"""
                    {"data":{"prices":{"BTCINR":1,"ETHINR":1}}}
                    """}, bitcoin, tracked);
            verifyNoMoreInteractions(spot);
            assertEquals(new BigDecimal("6481555.5"), cache.quote().lastPrice());
        } finally {
            socket.stop();
        }
    }

    @Test
    void routesTradesAndCandlesByPairAndIgnoresAmbiguousOrConflictingEvents() {
        var properties = mock(CoinDcxProperties.class);
        when(properties.symbol()).thenReturn(bitcoin.symbol());
        when(properties.socket()).thenReturn(new CoinDcxProperties.Socket(1000, 30000, 2));
        var history = mock(CoinDcxProperties.History.class);
        when(properties.history()).thenReturn(history);
        when(history.intervals()).thenReturn(List.of("1m", "15m"));
        var persistence = mock(MarketDataPersistenceQueue.class);
        var stream = mock(BitcoinMarketStreamService.class);
        var socket = new CoinDcxSocketClient(properties, mock(CoinDcxMarketResolver.class), cache, stream, mapper,
                persistence, mock(MarketDataRecoveryService.class), spot);
        var full = List.of(bitcoin, third);
        try {
            socket.handleHistory("trade", new Object[]{"""
                    {"event":"new-trade","data":[{"s":"I-BTC_INR","p":"6400000","q":"0.1","T":1795295738000},
                    {"s":"B-SOL_USDT","p":"144.2","q":"2","T":1795295738000},
                    {"p":"1","q":"1","T":1795295738000},
                    {"s":"I-ETH_INR","p":"180000","q":"1","T":1795295738000}]}
                    """}, bitcoin, full);
            var btcTrade = cache.trades(bitcoin.pair(), 10).getFirst();
            var solTrade = cache.trades(third.pair(), 10).getFirst();
            assertEquals(1, cache.trades(bitcoin.pair(), 10).size());
            assertEquals(1, cache.trades(third.pair(), 10).size());
            assertTrue(cache.trades(ethereum.pair(), 10).isEmpty());
            verify(persistence).trade(btcTrade, bitcoin.pair());
            verify(persistence).trade(solTrade, third.pair());
            verify(stream).publish("trade", btcTrade);
            verify(stream, never()).publish("trade", solTrade);
            verify(stream).publishSpotEvent(third.pair(), "trade", solTrade);

            socket.handleHistory("candle", new Object[]{"""
                    {"event":"candlestick","data":[
                      {"s":"SOLUSDT","channel":"B-SOL_USDT_15m","t":1795294800000,"T":1795295700000,
                       "o":"142","h":"146","l":"141","c":"144","v":"200","x":true},
                      {"s":"BTCINR","channel":"B-SOL_USDT_15m","t":1795294800000,"T":1795295700000,
                       "o":"1","h":"1","l":"1","c":"1","v":"1","x":true}]}
                    """}, bitcoin, full);
            BitcoinCandle candle = cache.candles(third.pair(), "15m", 10).getFirst();
            assertEquals(new BigDecimal("144"), candle.close());
            assertTrue(cache.candles(bitcoin.pair(), "15m", 10).isEmpty());
            verify(persistence).candle(candle);
            verify(stream).publishSpotEvent(third.pair(), "candle", candle);
            verifyNoMoreInteractions(persistence);
        } finally {
            socket.stop();
        }
    }
}
