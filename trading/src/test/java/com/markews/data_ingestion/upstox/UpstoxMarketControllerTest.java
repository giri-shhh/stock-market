package com.markews.data_ingestion.upstox;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion;
import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@WebMvcTest(controllers = {UpstoxMarketController.class, UpstoxCommodityController.class},
        properties = "upstox.analytics-token=")
@Import({UpstoxMarkets.class, UpstoxClient.class, UpstoxCommodities.class})
class UpstoxMarketControllerTest {
    private static final String PATH = "/api/v1/market/upstox";
    @Autowired MockMvc mvc;
    @MockitoBean BitcoinMarketStreamService stream;
    @MockitoBean UpstoxDepthStore depthStore;
    @MockitoBean UpstoxCandleStore candleStore;
    @MockitoBean UpstoxCommodityStore commodityStore;
    @MockitoBean MarketEventExpiryIngestion expiryIngestion;
    @MockitoBean io.micrometer.core.instrument.MeterRegistry meters;

    @Test
    void servesTheConfiguredCatalogAndEmptyHistoryWithoutAToken() throws Exception {
        mvc.perform(get(PATH)).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.connection").value("DISABLED"))
                .andExpect(jsonPath("$.quotes.length()").value(36))
                .andExpect(jsonPath("$.quotes[0].instrumentKey").value("NSE_INDEX|Nifty 50"))
                .andExpect(jsonPath("$.quotes[1].instrumentKey").value("NSE_INDEX|Nifty Bank"))
                .andExpect(jsonPath("$.quotes[2].instrumentKey").value("BSE_INDEX|SENSEX"))
                .andExpect(jsonPath("$.quotes[3].id").value("india-vix"))
                .andExpect(jsonPath("$.quotes[3].instrumentKey").value("NSE_INDEX|India VIX"))
                .andExpect(jsonPath("$.quotes[4].id").value("nifty-midcap-100"))
                .andExpect(jsonPath("$.quotes[4].instrumentKey").value("NSE_INDEX|NIFTY MIDCAP 100"))
                .andExpect(jsonPath("$.quotes[5].id").value("nifty-smallcap-100"))
                .andExpect(jsonPath("$.quotes[5].instrumentKey").value("NSE_INDEX|NIFTY SMLCAP 100"))
                .andExpect(jsonPath("$.quotes[6].id").value("nifty-next-50"))
                .andExpect(jsonPath("$.quotes[6].instrumentKey").value("NSE_INDEX|Nifty Next 50"))
                .andExpect(jsonPath("$.quotes[7].id").value("nifty-500-value-50"))
                .andExpect(jsonPath("$.quotes[7].instrumentKey").value("NSE_INDEX|Nifty500 Value 50"))
                .andExpect(jsonPath("$.quotes[8].id").value("nifty-it"))
                .andExpect(jsonPath("$.quotes[8].instrumentKey").value("NSE_INDEX|Nifty IT"))
                .andExpect(jsonPath("$.quotes[9].id").value("nifty-fmcg"))
                .andExpect(jsonPath("$.quotes[9].instrumentKey").value("NSE_INDEX|Nifty FMCG"))
                .andExpect(jsonPath("$.quotes[10].id").value("nifty-pharma"))
                .andExpect(jsonPath("$.quotes[10].instrumentKey").value("NSE_INDEX|Nifty Pharma"))
                .andExpect(jsonPath("$.quotes[11].id").value("nifty-metal"))
                .andExpect(jsonPath("$.quotes[11].instrumentKey").value("NSE_INDEX|Nifty Metal"))
                .andExpect(jsonPath("$.quotes[12].id").value("nifty-oil-and-gas"))
                .andExpect(jsonPath("$.quotes[12].instrumentKey").value("NSE_INDEX|NIFTY OIL AND GAS"))
                .andExpect(jsonPath("$.quotes[13].id").value("nifty-auto"))
                .andExpect(jsonPath("$.quotes[13].instrumentKey").value("NSE_INDEX|Nifty Auto"))
                .andExpect(jsonPath("$.quotes[14].id").value("fin-nifty"))
                .andExpect(jsonPath("$.quotes[14].instrumentKey").value("NSE_INDEX|Nifty Fin Service"))
                .andExpect(jsonPath("$.quotes[15].instrumentKey").value("GLOBAL_INDEX|SGX NIFTY"))
                .andExpect(jsonPath("$.quotes[16].instrumentKey").value("GLOBAL_INDICATOR|USDINR"))
                .andExpect(jsonPath("$.quotes[16].unit").value("INR"))
                .andExpect(jsonPath("$.quotes[17].instrumentKey").value("GLOBAL_INDEX|^GSPC"))
                .andExpect(jsonPath("$.quotes[18].instrumentKey").value("GLOBAL_INDEX|IXIX"))
                .andExpect(jsonPath("$.quotes[19].instrumentKey").value("GLOBAL_INDEX|^FTSE"))
                .andExpect(jsonPath("$.quotes[20].instrumentKey").value("GLOBAL_INDEX|^GDAXI"))
                .andExpect(jsonPath("$.quotes[21].instrumentKey").value("GLOBAL_INDEX|^N225"))
                .andExpect(jsonPath("$.quotes[22].instrumentKey").value("GLOBAL_INDICATOR|CLUSD"))
                .andExpect(jsonPath("$.quotes[22].unit").value("USD/bbl"))
                .andExpect(jsonPath("$.quotes[0].provider").value("Upstox"))
                .andExpect(jsonPath("$.quotes[0].unit").value("points"))
                .andExpect(jsonPath("$.quotes[0].value").isEmpty())
                .andExpect(jsonPath("$.quotes[23].id").value("reliance"))
                .andExpect(jsonPath("$.quotes[23].instrumentKey").value("NSE_EQ|INE002A01018"))
                .andExpect(jsonPath("$.quotes[23].unit").value("INR"))
                .andExpect(jsonPath("$.quotes[24].id").value("hdfcbank"))
                .andExpect(jsonPath("$.quotes[25].id").value("bhartiartl"))
                .andExpect(jsonPath("$.quotes[26].id").value("tcs"))
                .andExpect(jsonPath("$.quotes[27].id").value("icicibank"))
                .andExpect(jsonPath("$.quotes[28].id").value("infy"))
                .andExpect(jsonPath("$.quotes[29].id").value("sbin"))
                .andExpect(jsonPath("$.quotes[30].id").value("lt"))
                .andExpect(jsonPath("$.quotes[31].id").value("itc"))
                .andExpect(jsonPath("$.quotes[32].id").value("nse"))
                .andExpect(jsonPath("$.quotes[32].instrumentKey").value("BSE_EQ|INE721I01024"))
                .andExpect(jsonPath("$.quotes[33].id").value("gold"))
                .andExpect(jsonPath("$.quotes[33].unit").value("INR/10 g"))
                .andExpect(jsonPath("$.quotes[33].freshness").value("UNAVAILABLE"))
                .andExpect(jsonPath("$.quotes[33].instrumentKey").isEmpty())
                .andExpect(jsonPath("$.quotes[34].id").value("silver"))
                .andExpect(jsonPath("$.quotes[34].unit").value("INR/kg"))
                .andExpect(jsonPath("$.quotes[35].id").value("copper"))
                .andExpect(jsonPath("$.quotes[35].sparkline").isEmpty());
        mvc.perform(get(PATH + "/nifty-50/candles")).andExpect(status().isOk())
                .andExpect(jsonPath("$.interval").value("1m"))
                .andExpect(jsonPath("$.candles").isEmpty());
        mvc.perform(get(PATH + "/wti/candles")).andExpect(status().isOk())
                .andExpect(jsonPath("$.instrumentId").value("wti"))
                .andExpect(jsonPath("$.candles").isEmpty());
        mvc.perform(get(PATH + "/usd-inr/candles")).andExpect(status().isOk())
                .andExpect(jsonPath("$.instrumentId").value("usd-inr"))
                .andExpect(jsonPath("$.interval").value("1m"))
                .andExpect(jsonPath("$.candles").isEmpty());
    }

    @Test
    void servesStockHistoryOnlyForConfiguredEquitiesAndSupportedRanges() throws Exception {
        mvc.perform(get(PATH + "/stocks/nse/history").param("range", "1D"))
                .andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        mvc.perform(get(PATH + "/stocks/reliance/history").param("range", "1W"))
                .andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        mvc.perform(get(PATH + "/stocks/nifty-50/history")).andExpect(status().isNotFound());
        mvc.perform(get(PATH + "/stocks/reliance/history").param("range", "1H"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void usesTheSharedSseTransport() throws Exception {
        var emitter = new SseEmitter(1000L);
        when(stream.subscribeUpstox(any(), any(), any())).thenReturn(emitter);
        try {
            mvc.perform(get(PATH + "/stream").accept(MediaType.TEXT_EVENT_STREAM))
                    .andExpect(status().isOk())
                    .andExpect(request().asyncStarted())
                    .andExpect(header().string("X-Accel-Buffering", "no"));
            verify(stream).subscribeUpstox(any(), any(), any());
        } finally {
            emitter.complete();
        }
    }

    @Test
    void exposesTheConfiguredCommodityAndValidatesChartInputs() throws Exception {
        var base = "/api/v1/market/commodities/brent";
        mvc.perform(get(base)).andExpect(status().isOk())
                .andExpect(jsonPath("$.instrumentKey").value("GLOBAL_INDICATOR|BZUSD"))
                .andExpect(jsonPath("$.provider").value("UPSTOX"))
                .andExpect(jsonPath("$.unit").value("BARREL"))
                .andExpect(jsonPath("$.price").isEmpty())
                .andExpect(jsonPath("$.dataStatus").value("UNAVAILABLE"))
                .andExpect(jsonPath("$.providerRefreshIntervalSeconds").value(20));
        mvc.perform(get(base + "/status")).andExpect(jsonPath("$.providerStatus").value("DISABLED"));
        mvc.perform(get(base + "/candles").param("interval", "1mo").param("range", "1Y"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.candles").isEmpty());
        mvc.perform(get(base + "/candles").param("interval", "1s")).andExpect(status().isBadRequest());
        mvc.perform(get(base + "/candles").param("range", "ALL")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/market/commodities/missing")).andExpect(status().isNotFound());
    }
}
