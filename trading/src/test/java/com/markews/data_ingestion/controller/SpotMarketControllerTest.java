package com.markews.data_ingestion.controller;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.domain.SpotMarketSnapshot;
import com.markews.data_ingestion.service.CoinDcxMarketResolver;
import com.markews.data_ingestion.service.BitcoinMarketService;
import com.markews.data_ingestion.service.MarketStorageService;
import com.markews.data_ingestion.service.SpotMarketService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(SpotMarketController.class)
class SpotMarketControllerTest {
    @Autowired MockMvc http;
    @MockitoBean CoinDcxMarketResolver resolver;
    @MockitoBean SpotMarketService service;
    @MockitoBean BitcoinMarketService history;
    @MockitoBean MarketStorageService storage;

    @Test
    void discoversActivePairsAndRoutesOnlyTrackedPairsToQuotesAndStreams() throws Exception {
        var btc = new CoinDcxMarket("BTCINR", "I-BTC_INR", true, "BTC", "INR");
        var sol = new CoinDcxMarket("SOLUSDT", "B-SOL_USDT", true, "SOL", "USDT", 3);
        var untracked = new CoinDcxMarket("SOLINR", "I-SOL_INR", true, "SOL", "INR");
        var quoteOnly = new CoinDcxMarket("ETHINR", "I-ETH_INR", true, "ETH", "INR");
        when(resolver.catalog()).thenReturn(new CoinDcxMarketResolver.Catalog(
                List.of(btc, untracked, sol, quoteOnly), List.of(btc, quoteOnly, sol), List.of(btc, sol), btc, quoteOnly));
        when(history.candles(sol, "15m", null, null, 100, 0)).thenReturn(List.of());
        when(history.candles(quoteOnly, "1m", null, null, 500, 0)).thenReturn(List.of());
        when(history.candleIntervals()).thenReturn(List.of("1m", "15m", "1h", "1d"));
        when(service.snapshot(sol)).thenReturn(new SpotMarketSnapshot(
                sol.symbol(), sol.pair(), sol.quoteCurrency(), null, true, 90_000, 1));
        var pairStream = new SseEmitter();
        var combinedStream = new SseEmitter();
        when(service.subscribe(sol)).thenReturn(pairStream);
        when(service.subscribeTracked()).thenReturn(combinedStream);

        http.perform(get("/api/v1/market/spot"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].history").value(true))
                .andExpect(jsonPath("$[0].primary").value(true))
                .andExpect(jsonPath("$[1].symbol").value(quoteOnly.symbol()))
                .andExpect(jsonPath("$[1].history").value(false))
                .andExpect(jsonPath("$[1].tracked").value(true))
                .andExpect(jsonPath("$[1].candleIntervals[2]").value("1h"))
                .andExpect(jsonPath("$[2].symbol").value(sol.symbol()))
                .andExpect(jsonPath("$[2].history").value(true))
                .andExpect(jsonPath("$[2].primary").value(false))
                .andExpect(jsonPath("$[2].pricePrecision").value(3))
                .andExpect(jsonPath("$[3].tracked").value(false));
        http.perform(get("/api/v1/market/spot/solusdt/quote"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pair").value(sol.pair()))
                .andExpect(jsonPath("$.quoteCurrency").value("USDT"));
        http.perform(get("/api/v1/market/spot/SOLINR/quote")).andExpect(status().isNotFound());
        http.perform(get("/api/v1/market/spot/ETHINR/history")).andExpect(status().isOk()).andExpect(jsonPath("$").isArray());
        http.perform(get("/api/v1/market/spot/ETHINR/history/coverage")).andExpect(status().isNotFound());
        http.perform(get("/api/v1/market/spot/ETHINR/trades")).andExpect(status().isNotFound());
        http.perform(get("/api/v1/market/spot/SOLINR/history")).andExpect(status().isNotFound());
        http.perform(get("/api/v1/market/spot/SOLUSDT/history?interval=15m&limit=100"))
                .andExpect(status().isOk()).andExpect(jsonPath("$").isArray());
        http.perform(get("/api/v1/market/spot/SOLUSDT/trades?limit=101")).andExpect(status().isBadRequest());
        http.perform(get("/api/v1/market/spot/B-SOL_USDT/stream")).andExpect(request().asyncStarted());
        http.perform(get("/api/v1/market/spot/stream")).andExpect(request().asyncStarted());
        verify(service).subscribe(sol);
        verify(service).subscribeTracked();
        verify(history).candles(sol, "15m", null, null, 100, 0);
        pairStream.complete();
        combinedStream.complete();
    }
}
