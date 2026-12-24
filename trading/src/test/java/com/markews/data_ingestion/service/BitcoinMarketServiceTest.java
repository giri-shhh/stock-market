package com.markews.data_ingestion.service;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.domain.BitcoinQuote;
import com.markews.data_ingestion.persistence.MarketPersistenceService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.*;

class BitcoinMarketServiceTest {
    private static final String SYMBOL = "BTCINR";
    private static final String PAIR = "I-BTC_INR";
    private final BitcoinMarketCache cache = new BitcoinMarketCache(new SimpleMeterRegistry());
    private final CoinDcxRestClient rest = mock(CoinDcxRestClient.class);
    private final CoinDcxMarketResolver resolver = mock(CoinDcxMarketResolver.class);
    private final CoinDcxProperties properties = mock(CoinDcxProperties.class);
    private final MarketPersistenceService persistence = mock(MarketPersistenceService.class);
    private final MarketDataPersistenceQueue queue = mock(MarketDataPersistenceQueue.class);
    private final BitcoinMarketService service = new BitcoinMarketService(rest, resolver, cache, properties, persistence, queue);

    @BeforeEach
    void market() {
        when(resolver.resolve()).thenReturn(new CoinDcxMarket(SYMBOL, PAIR, true));
        when(properties.symbol()).thenReturn(SYMBOL);
    }

    @Test
    void refreshesAnOldQuoteAndReusesTheFreshResult() {
        cache.quote(quote(6_000_000, Instant.now().minusSeconds(60), "SOCKET"));
        var latest = quote(6_100_000, Instant.now(), "REST");
        when(rest.ticker(SYMBOL, PAIR)).thenReturn(latest);

        assertEquals(latest, service.quote());
        assertEquals(latest, service.quote());
        verify(rest).ticker(SYMBOL, PAIR);
        verify(queue).quote(latest);
    }

    @Test
    void keepsTheOldPriceAndThrottlesRetriesWhenTheProviderFails() {
        var stale = quote(6_000_000, Instant.now().minusSeconds(60), "REST");
        cache.quote(stale);
        when(rest.ticker(SYMBOL, PAIR)).thenThrow(new IllegalStateException("Offline"));

        assertEquals(stale, service.quote());
        assertEquals(stale, service.quote());
        verify(rest).ticker(SYMBOL, PAIR);
        verifyNoInteractions(queue);
    }

    @Test
    void keepsANewerSocketPriceReceivedDuringRefresh() {
        Instant now = Instant.now();
        var socket = quote(6_200_000, now, "SOCKET");
        when(rest.ticker(SYMBOL, PAIR)).thenAnswer(invocation -> {
            cache.quote(socket);
            return quote(6_100_000, now.minusSeconds(1), "REST");
        });

        assertEquals(socket, service.quote());
        assertEquals(socket, cache.quote());
        verifyNoInteractions(queue);
    }

    private static BitcoinQuote quote(long value, Instant timestamp, String source) {
        return new BitcoinQuote(SYMBOL, PAIR, BigDecimal.valueOf(value), null, null, null, null,
                null, null, timestamp, timestamp, source);
    }
}
