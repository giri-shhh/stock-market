package com.markews.data_ingestion.service;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class SpotMarketServiceTest {
    @Test
    void keepsTheStreamedPriceWhenRestFinishesAndUpdatesStatisticsIndependently() {
        var market = new CoinDcxMarket("ETHINR", "I-ETH_INR", true, "ETH", "INR");
        var bitcoin = new CoinDcxMarket("BTCINR", "I-BTC_INR", true, "BTC", "INR");
        var third = new CoinDcxMarket("SOLUSDT", "B-SOL_USDT", true, "SOL", "USDT");
        var untracked = new CoinDcxMarket("ETHUSDT", "B-ETH_USDT", true, "ETH", "USDT");
        var rest = mock(CoinDcxRestClient.class);
        var properties = mock(CoinDcxProperties.class);
        var stream = mock(BitcoinMarketStreamService.class);
        when(rest.markets()).thenReturn(List.of(bitcoin, market, third, untracked));
        when(properties.symbol()).thenReturn(bitcoin.symbol());
        when(properties.ethereum()).thenReturn(new CoinDcxProperties.Ethereum(""));
        when(properties.spot()).thenReturn(new CoinDcxProperties.Spot(List.of("b-sol_usdt"), List.of("SOLUSDT"), 90_000));
        var resolver = new CoinDcxMarketResolver(rest, properties);
        var service = new SpotMarketService(resolver, rest, stream, properties);
        Instant initial = Instant.now().minusSeconds(2);
        Instant streamed = initial.plusSeconds(3);
        Instant statistics = streamed.plusSeconds(1);
        when(rest.spotTickers())
                .thenReturn(Map.of("ETHINR", ticker("180000", "1.2", initial),
                        "SOLUSDT", ticker("144.2", "2.1", initial),
                        "ETHUSDT", ticker("2000", "2.1", initial)))
                .thenAnswer(request -> {
                    service.socketPrice(market, new BigDecimal("181000"), streamed, streamed);
                    return Map.of("ETHINR", ticker("180500", "2.2", statistics));
                });

        assertNull(service.snapshot(market).quote());
        service.refresh();
        assertEquals(List.of(bitcoin, market, third), resolver.catalog().tracked());
        assertEquals(List.of(bitcoin, third), resolver.catalog().fullHistory());
        assertEquals("REST", service.snapshot(market).quote().source());
        assertEquals(initial, service.snapshot(market).quote().priceTimestamp());
        assertEquals(new BigDecimal("144.2"), service.snapshot(third).quote().lastPrice());
        assertNull(service.snapshot(untracked).quote());
        service.connection(true);
        service.refresh();
        var current = service.snapshot(market).quote();
        assertEquals("SOCKET", current.source());
        assertEquals(new BigDecimal("181000"), current.lastPrice());
        assertEquals(streamed, current.priceTimestamp());
        assertEquals(statistics, current.statisticsTimestamp());
        assertEquals(new BigDecimal("2.2"), current.change24h());
        assertEquals(new BigDecimal("1234.5"), current.volume24h());
        assertEquals(new BigDecimal("144.2"), service.snapshot(third).quote().lastPrice());
        service.connection(false);
        assertFalse(service.snapshot(market).connected());
        assertFalse(service.snapshot(third).connected());
        assertEquals(current, service.snapshot(market).quote());
        verify(rest, times(2)).spotTickers();
        verify(stream).publishEthereum(service.snapshot(market));
        verify(stream).publishSpotMarket(service.snapshot(third));
    }

    private static CoinDcxRestClient.SpotTicker ticker(String price, String change, Instant timestamp) {
        return new CoinDcxRestClient.SpotTicker(new BigDecimal(price), null, null, null,
                null, new BigDecimal("1234.5"), new BigDecimal(change), timestamp, timestamp);
    }
}
