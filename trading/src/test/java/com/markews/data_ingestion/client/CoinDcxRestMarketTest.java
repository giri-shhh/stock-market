package com.markews.data_ingestion.client;

import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.exception.MarketDataException;
import com.markews.data_ingestion.service.CoinDcxMarketResolver;
import java.math.BigDecimal;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.ExpectedCount;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class CoinDcxRestMarketTest {
    @Test
    void pollingPreservesTheQuoteTimestampAndRejectsUntimedPrices() {
        var builder = RestClient.builder().baseUrl("https://api.coindcx.com");
        var server = MockRestServiceServer.bindTo(builder).build();
        var endpoint = "https://api.coindcx.com/exchange/ticker";
        server.expect(ExpectedCount.twice(), requestTo(endpoint)).andRespond(withSuccess("""
                [{"market":"BTCINR","last_price":"6481555.5","timestamp":1795295728}]
                """, MediaType.APPLICATION_JSON));
        server.expect(requestTo(endpoint)).andRespond(withSuccess("""
                [{"market":"BTCINR","last_price":"6481555.5"}]
                """, MediaType.APPLICATION_JSON));
        var rest = new CoinDcxRestClient(builder.build());
        for (int i = 0; i < 2; i++) {
            assertEquals(Instant.ofEpochSecond(1795295728), rest.ticker("BTCINR", "I-BTC_INR").exchangeTimestamp());
        }
        assertThrows(MarketDataException.class,
                () -> rest.ticker("BTCINR", "I-BTC_INR"));
        server.verify();
    }

    @Test
    void resolvesTheEthMarketUsingBtcsQuoteCurrencyAndReadsTheTickerSourceTime() {
        var builder = RestClient.builder().baseUrl("https://api.coindcx.com");
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo("https://api.coindcx.com/exchange/v1/markets_details"))
                .andRespond(withSuccess("""
                        [
                          {"coindcx_name":"BTCINR","pair":"I-BTC_INR","target_currency_short_name":"BTC","base_currency_short_name":"INR","status":"active"},
                          {"coindcx_name":"ETHUSDT","pair":"B-ETH_USDT","target_currency_short_name":"ETH","base_currency_short_name":"USDT","status":"active"},
                          {"coindcx_name":"ETHINR","pair":"I-ETH_INR","target_currency_short_name":"ETH","base_currency_short_name":"INR","status":"active"}
                        ]
                        """, MediaType.APPLICATION_JSON));
        server.expect(requestTo("https://api.coindcx.com/exchange/ticker")).andRespond(withSuccess("""
                [
                  {"market":"ETHUSDT","last_price":"1688.07","change_24_hour":"5.385","timestamp":1795295728},
                  {"market":"ETHINR","last_price":"181830.80","change_24_hour":"5.49153","timestamp":1795295728}
                ]
                """, MediaType.APPLICATION_JSON));
        var rest = new CoinDcxRestClient(builder.build());
        var properties = mock(CoinDcxProperties.class);
        when(properties.symbol()).thenReturn("BTCINR");
        when(properties.ethereum()).thenReturn(new CoinDcxProperties.Ethereum(""));
        var resolver = new CoinDcxMarketResolver(rest, properties);

        assertEquals("I-BTC_INR", resolver.resolve().pair());
        var eth = resolver.catalog().ethereum();
        assertEquals("I-ETH_INR", eth.pair());
        assertEquals("INR", eth.quoteCurrency());
        var ticker = rest.spotTicker(eth.symbol(), eth.pair());
        assertEquals(Instant.ofEpochSecond(1795295728), ticker.timestamp());
        assertEquals(new BigDecimal("181830.80"), ticker.lastPrice());
        assertEquals(new BigDecimal("5.49153"), ticker.change24h());
        server.verify();
    }
}
