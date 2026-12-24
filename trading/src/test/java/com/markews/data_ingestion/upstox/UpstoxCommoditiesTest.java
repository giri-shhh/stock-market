package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxCommodityData.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Commodity;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

class UpstoxCommoditiesTest {
    private static final Instant NOW = Instant.parse("2026-11-24T08:00:10Z");
    private static final Duration CADENCE = Duration.ofSeconds(20);
    private static final Duration STALE = Duration.ofSeconds(90);
    private static final String KEY = "GLOBAL_INDICATOR|BZUSD";
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private static final Commodity BRENT = new Commodity(true, KEY, "BRENT", "Brent Crude Oil", "USD", "BARREL",
            CADENCE, CADENCE, Transport.WEBSOCKET, true, STALE, 90, 400);
    private final UpstoxClient client = mock(UpstoxClient.class);
    private final BitcoinMarketStreamService stream = mock(BitcoinMarketStreamService.class);
    private final UpstoxCommodityStore store = mock(UpstoxCommodityStore.class);
    private final Clock clock = mock(Clock.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private UpstoxCommodities commodities;

    @BeforeEach
    void setup() throws Exception {
        when(clock.instant()).thenReturn(NOW);
        when(client.enabled()).thenReturn(true);
        when(client.globalSchedules()).thenReturn(Map.of(KEY, new Schedule("3.30AM Sunday", "2.35AM Saturday", "Sun-Fri")));
        when(client.commodityCandles(any(), any(), nullable(LocalDate.class), nullable(LocalDate.class), any()))
                .thenReturn(new UpstoxClient.CandleBatch(List.of(), false));
        commodities = new UpstoxCommodities(client, store, stream, meters,
                new UpstoxWatchlist(List.of(), CADENCE, Map.of("brent", BRENT)), clock);
    }

    @Test
    void usesDocumentedFieldsAndEncodesTheInstrumentExactlyOnce() throws Exception {
        var instrument = BRENT.instrument("brent");
        var quote = UpstoxClient.commodityQuote(JSON.readTree("""
                {"GLOBAL_INDICATOR:BZUSD":{"instrument_token":"GLOBAL_INDICATOR|BZUSD","last_price":84.28,
                  "prev_close_price":83,"ohlc":{"open":83.25,"high":85.01,"low":82.50},
                  "last_trade_time":"2026-11-24T13:30:00+05:30","volume":0}}
                """), instrument, NOW, false);
        assertEquals(new BigDecimal("84.28"), quote.price());
        assertEquals(new BigDecimal("85.01"), quote.high());
        assertEquals(NOW.minusSeconds(10), quote.sourceTimestamp());
        assertEquals(new BigDecimal("1.54216867"), percent(quote.price(), quote.previousClose()));
        assertNull(quote.volume());
        var ltp = UpstoxClient.commodityQuote(JSON.readTree("""
                {"GLOBAL_INDICATOR:BZUSD":{"last_price":84.28,"net_change":2}}
                """), instrument, NOW, true);
        assertNull(ltp.previousClose());
        assertNull(ltp.sourceTimestamp());
        assertEquals(Freshness.DELAYED, freshness(ltp, NOW, CADENCE, STALE, Market.UNKNOWN));
        assertEquals("/v3/market-quote/ltp?instrument_key=GLOBAL_INDICATOR%7CBZUSD",
                UpstoxClient.quotePath("ltp", List.of(instrument)));
        assertEquals("/v3/historical-candle/intraday/GLOBAL_INDICATOR%7CBZUSD/minutes/5",
                UpstoxClient.candlePath(instrument, Interval.FIVE_MINUTES, null, null));
        var day = LocalDate.of(2026, 11, 24);
        assertEquals("/v3/historical-candle/GLOBAL_INDICATOR%7CBZUSD/weeks/1/2026-11-24/2026-11-19",
                UpstoxClient.candlePath(instrument, Interval.WEEK, day.minusDays(5), day));
        assertThrows(IllegalArgumentException.class, () -> new UpstoxWatchlist(
                List.of(instrument), CADENCE, Map.of("brent", BRENT)));
    }

    @Test
    void normalizesSortsAndDeduplicatesProviderCandles() throws Exception {
        var batch = UpstoxClient.commodityBars(JSON.readTree("""
                {"candles":[["2026-11-24T13:30:00+05:30",84,85,83,84,null,0],
                  ["2026-11-24T13:27:00+05:30",84,85,83,84,21,3],
                  ["2026-11-24T13:27:00+05:30",84,85,83,84.10,22,5],
                  ["2026-11-24T13:28:00+05:30",84,82,83,84,0,0]]}
                """), Interval.MINUTE, NOW);
        assertTrue(batch.malformed());
        assertEquals(2, batch.candles().size());
        var closed = batch.candles().getFirst();
        assertTrue(closed.complete());
        assertEquals(new BigDecimal("84.1"), closed.close().stripTrailingZeros());
        assertEquals(5L, closed.openInterest());
        assertFalse(batch.candles().getLast().complete());
        assertNull(batch.candles().getLast().volume());
    }

    @Test
    void separatesWeeklyClosuresAndQuoteFreshnessFromFetchTiming() {
        var schedule = new Schedule("3.30AM Sunday", "2.35AM Saturday", "Sun-Fri");
        assertEquals(Market.CLOSED, schedule.status(Instant.parse("2026-11-21T21:59:59Z")));
        assertEquals(Market.UNKNOWN, schedule.status(Instant.parse("2026-11-21T22:00:00Z")));
        assertEquals(Market.UNKNOWN, schedule.status(Instant.parse("2026-11-20T21:04:59Z")));
        assertEquals(Market.CLOSED, schedule.status(Instant.parse("2026-11-20T21:05:00Z")));
        commodities.socketConnected(true);
        var instrument = commodities.subscriptions().getFirst();
        commodities.feed(instrument, new BigDecimal("84"), new BigDecimal("80"), NOW.minusSeconds(5), NOW);
        commodities.feed(instrument, new BigDecimal("84"), new BigDecimal("80"), NOW.plusSeconds(15), NOW.plusSeconds(20));
        when(clock.instant()).thenReturn(NOW.plusSeconds(21));
        var quote = commodities.quote("brent");
        assertEquals(Freshness.UPDATING, quote.dataStatus());
        assertEquals(NOW, quote.lastPriceChangeAt());
        assertEquals(NOW.plusSeconds(15), quote.sourceTimestamp());
        assertEquals(new BigDecimal("5.00000000"), quote.changePercent());
        verify(stream, times(1)).publishUpstox(eq(UpstoxCommodities.QUOTE_EVENT), any());
        when(clock.instant()).thenReturn(NOW.plusSeconds(120));
        assertEquals(Freshness.STALE, commodities.quote("brent").dataStatus());
        assertEquals(new BigDecimal("84"), commodities.quote("brent").price());
    }

    @Test
    void fallsBackToCompletedProviderCandlesAndRecoversStreaming() throws Exception {
        var instrument = BRENT.instrument("brent");
        when(client.quotes(List.of(instrument))).thenThrow(new UpstoxClient.ProviderResponse(400, 0));
        when(client.ltp(List.of(instrument))).thenThrow(new UpstoxClient.ProviderResponse(400, 0));
        var minute = NOW.minusSeconds(130);
        var bar = new Candle(minute, BigDecimal.valueOf(84), BigDecimal.valueOf(86), BigDecimal.valueOf(83),
                BigDecimal.valueOf(85), null, null, true, NOW);
        when(client.commodityCandles(eq(instrument), eq(Interval.MINUTE), isNull(), isNull(), any()))
                .thenReturn(new UpstoxClient.CandleBatch(List.of(bar), false));
        commodities.refresh(NOW, () -> true, response -> fail());
        for (int i = 0; i < 8; i++) commodities.historyCycle(() -> true, response -> fail());
        var quote = commodities.quote("brent");
        assertEquals(Transport.REST_POLLING, quote.transport());
        assertEquals(Transport.REST_POLLING, commodities.status("brent").ingestionTransport());
        assertEquals(Source.CANDLE_CLOSE, quote.source());
        assertEquals(BigDecimal.valueOf(85), quote.price());
        assertNull(quote.previousClose());
        assertEquals(BigDecimal.valueOf(86), quote.high());
        when(clock.instant()).thenReturn(NOW.plusSeconds(20));
        commodities.historyCycle(() -> true, response -> fail());
        verify(store).saveQuote(eq(KEY), eq("BRENT"), argThat(saved -> saved.price().equals(BigDecimal.valueOf(85))),
                eq(NOW), eq(400));
        verify(store).saveCandles(eq(KEY), eq("BRENT"), eq(Interval.MINUTE), eq(List.of(bar)), eq(400));
        commodities.socketConnected(true);
        commodities.feed(instrument, BigDecimal.valueOf(86), BigDecimal.valueOf(84), NOW.plusSeconds(18), NOW.plusSeconds(20));
        commodities.reconnect();
        commodities.refresh(NOW.plusSeconds(20), () -> true, response -> fail());
        assertEquals(Transport.WEBSOCKET, commodities.quote("brent").transport());
        assertEquals(Transport.WEBSOCKET, commodities.status("brent").ingestionTransport());
        verify(client, times(1)).quotes(List.of(instrument));
        verify(client, times(1)).ltp(List.of(instrument));
    }

    @Test
    void propagatesRateLimitsAndAuthorizationAndKeepsLastValidQuote() throws Exception {
        var instrument = BRENT.instrument("brent");
        commodities.feed(instrument, BigDecimal.valueOf(85), null, NOW, NOW);
        var responses = new java.util.ArrayList<UpstoxClient.ProviderResponse>();
        var rateLimit = new UpstoxClient.ProviderResponse(429, 180);
        var unauthorized = new UpstoxClient.ProviderResponse(401, 0);
        when(client.quotes(List.of(instrument))).thenThrow(rateLimit, unauthorized);

        var rateLimited = new java.util.concurrent.atomic.AtomicBoolean();
        commodities.refresh(NOW, () -> !rateLimited.get(), response -> {
            responses.add(response);
            rateLimited.set(true);
        });
        assertEquals(List.of(rateLimit), responses);
        verify(client, never()).ltp(any());
        assertEquals(Health.RATE_LIMITED, commodities.status("brent").providerStatus());
        assertEquals(1, meters.get("upstox.global.rate.limits").counter().count());

        when(clock.instant()).thenReturn(NOW.plusSeconds(200));
        commodities.refresh(NOW.plusSeconds(200), () -> true, responses::add);
        assertEquals(List.of(rateLimit, unauthorized), responses);
        assertEquals(Health.AUTHORIZATION_REQUIRED, commodities.status("brent").providerStatus());
        assertEquals(BigDecimal.valueOf(85), commodities.quote("brent").price());
    }
}
