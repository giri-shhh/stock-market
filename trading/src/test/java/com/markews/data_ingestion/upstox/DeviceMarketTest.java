package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol.*;
import static com.markews.data_ingestion.upstox.DeviceMarketService.*;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.markews.data_ingestion.upstox.DeviceMarketHistory.Point;
import com.markews.data_ingestion.upstox.DeviceMarketService.Freshness;
import com.markews.data_ingestion.upstox.DeviceMarketProperties.Symbol;
import com.markews.data_ingestion.upstox.UpstoxMcxContracts.SessionWindow;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

class DeviceMarketTest {
    final Instant now = Instant.parse("2026-12-24T11:00:00Z");
    final Clock clock = Clock.fixed(now, ZoneOffset.UTC);
    final UpstoxMarkets market = mock(UpstoxMarkets.class);
    final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    final DeviceMarketProperties config = new DeviceMarketProperties(2, Duration.ofSeconds(60), Map.of());
    final DeviceMarketService service = new DeviceMarketService(market, config, meters, clock);
    final Instrument nifty = index("nifty-50", "NSE_INDEX|Nifty 50");
    final Instrument sensex = index("sensex", "BSE_INDEX|SENSEX");

    private Instrument index(String id, String key) {
        return new Instrument(id, key, "points", false, false, Duration.ofMinutes(1));
    }

    private Instrument futures(Symbol symbol, int days, String key) {
        var product = UpstoxMcxContracts.Product.valueOf(symbol.name());
        return new Instrument(symbol.id, "MCX_FO|" + key, product.quoteUnit, false, false, Duration.ofMinutes(1),
                false, new UpstoxMcxContracts.Contract(symbol.name() + " FUT JAN", sessionDate(now).plusDays(days),
                product.lotSize, BigDecimal.ONE));
    }

    @Test
    void resolvesWatchlistAndIsolatesExpiriesAndBaselines() {
        assertTrue(valid(NIFTY50, nifty, sessionDate(now)));
        assertTrue(valid(SENSEX, sensex, sessionDate(now)));
        assertFalse(valid(SENSEX, nifty, sessionDate(now)));
        assertTrue(valid(SILVER, futures(SILVER, 4, "4"), sessionDate(now)));
        assertFalse(valid(GOLD, futures(GOLD, -1, "1"), sessionDate(now)));
        var old = futures(GOLD, 1, "1");
        var next = futures(GOLD, 20, "2");
        var state = new UpstoxMarketState(List.of(nifty, sensex), Connection.CONNECTED, true, clock);
        state.selectMcx(Map.of("gold", old));
        var p = new Price(BigDecimal.TEN, BigDecimal.ONE, now, now, true);
        assertTrue(state.price(old, p));
        state.merge(old, List.of(new Bar(now.toEpochMilli(), p.last(), p.last(), p.last(), p.last(), null)), now, true);
        state.selectMcx(Map.of("gold", next));
        assertFalse(state.price(old, p));
        assertNull(state.deviceInput("gold", "MCX_FO", now).price());
        assertTrue(state.candles(next).candles().isEmpty());
        assertTrue(state.price(next, new Price(BigDecimal.TEN, null, now, now, true)));
        assertFalse(state.price(next, new Price(BigDecimal.ONE, BigDecimal.TEN, now.minusSeconds(1), now, true)));
        var gold = service.quote(GOLD, state.deviceInput("gold", "MCX_FO", now), Status.OPEN, now, "CONNECTED");
        assertNull(gold.previousClose());
        assertEquals("MCX_FO|2", gold.contract().instrumentKey());
    }

    @Test
    void calculatesUsingTheCloseWithFullPrecisionAndIndependentFreshness() {
        var p = new Price(new BigDecimal("101.23456"), new BigDecimal("99"), now, now, true);
        var input = new DeviceInput(nifty, p, null, Market.OPEN, now);
        var quote = service.quote(NIFTY50, input, Status.OPEN, now, "CONNECTED");
        assertEquals(new BigDecimal("2.23456"), quote.change());
        assertEquals(new BigDecimal("2.26"), quote.changePercent());
        assertEquals(Freshness.FRESH, quote.dataStatus());
        assertEquals(Freshness.STALE, service.quote(NIFTY50, input, Status.OPEN, now.plusSeconds(61), "CONNECTED").dataStatus());
        assertEquals(Freshness.CACHED, service.quote(NIFTY50, input, Status.CLOSED, now.plusSeconds(61), "CONNECTED").dataStatus());
        assertEquals(Freshness.STALE, service.quote(NIFTY50, input, Status.OPEN, now, "AUTH_REQUIRED").dataStatus());
        for (var close : new BigDecimal[] {null, BigDecimal.ZERO}) {
            var snapshot = new Price(p.last(), close, now, now, false);
            var delayed = service.quote(NIFTY50, new DeviceInput(nifty, snapshot, null, Market.OPEN, now),
                    Status.OPEN, now, "CONNECTED");
            assertEquals(Freshness.DELAYED, delayed.dataStatus());
            assertNull(delayed.changePercent());
            assertNull(delayed.change());
            assertEquals(p.last(), delayed.currentPrice());
        }
    }

    @Test
    void appliesExchangeWindowsHolidaysAndBreaksIndependently() {
        var morning = new SessionWindow(now.minusSeconds(5000), now.minusSeconds(60));
        var evening = new SessionWindow(now.minusSeconds(5), now.plusSeconds(3000));
        assertEquals(Status.CLOSED, status(now, Market.OPEN, List.of(morning)));
        assertEquals(Status.OPEN, status(now, Market.OPEN, List.of(evening)));
        assertEquals(Status.HOLIDAY, status(now, Market.UNKNOWN, List.of()));
        assertEquals(Status.HALTED, status(now.minusSeconds(20), Market.OPEN, List.of(morning, evening)));
        assertEquals(Status.PRE_OPEN, status(now.minusSeconds(20), Market.PRE_OPEN, List.of(evening)));
        assertEquals(Status.CLOSED, status(now.plus(Duration.ofDays(2)), Market.UNKNOWN, List.of()));
    }

    @Test
    void normalizesTheWholeSessionAndRetainsBothExtremes() {
        var data = new ArrayList<Point>();
        for (int i = 360; i >= 0; i--) data.add(new Point(now.minusSeconds(i * 60L).toEpochMilli(), BigDecimal.TEN));
        data.add(new Point(now.minusSeconds(60 * 243).toEpochMilli(), BigDecimal.ONE));
        data.add(new Point(now.minusSeconds(60 * 246).toEpochMilli(), BigDecimal.valueOf(1800)));
        data.add(new Point(now.toEpochMilli(), BigDecimal.ZERO));
        data.add(new Point(now.minusSeconds(86400).toEpochMilli(), BigDecimal.valueOf(9999)));
        var sorted = DeviceMarketHistory.normalize(data, sessionDate(now), now, null);
        assertEquals(361, sorted.size());
        var sampled = DeviceMarketHistory.sample(sorted, 120);
        assertEquals(120, sampled.size());
        assertEquals(sorted.getFirst(), sampled.getFirst());
        assertEquals(sorted.getLast(), sampled.getLast());
        assertTrue(sampled.stream().map(Point::price).toList().containsAll(List.of(BigDecimal.ONE, BigDecimal.valueOf(1800))));
    }

    @Test
    void sharedSnapshotAndHistoryRemainPartialAndBounded() {
        when(market.providerConnection()).thenReturn(Connection.CONNECTED);
        when(market.deviceInput(anyString(), anyString(), any())).thenReturn(new DeviceInput(null, null, null, Market.UNKNOWN, now));
        when(market.deviceInput("sensex", "BSE_INDEX", now)).thenReturn(new DeviceInput(sensex,
                new Price(BigDecimal.TEN, BigDecimal.ONE, now, now, true), null, Market.OPEN, now));
        var snapshot = service.snapshot();
        assertSame(snapshot, service.snapshot());
        assertEquals(4, snapshot.instruments().size());
        assertNull(snapshot.instruments().getFirst().currentPrice());
        assertEquals(BigDecimal.TEN, snapshot.instruments().get(1).currentPrice());
        assertEquals(List.of(NIFTY50, GOLD), Symbol.select("GOLD,NIFTY50"));
        assertThrows(ResponseStatusException.class, () -> Symbol.select("GOLDM"));
        var indices = mock(UpstoxIndices.class);
        when(market.deviceCandles(sensex)).thenReturn(new CandleSnapshot("sensex", "1m", null, List.of(), null, null, null));
        var history = new DeviceMarketHistory(market, indices, meters);
        history.history(snapshot, 120);
        history.history(snapshot, 150);
        verify(indices, times(1)).minute("sensex");
        verify(market, never()).subscribe();
    }

    @Test
    void waitsForMatchingQuoteSessionEvenAfterCloseAndRejectsReusedMcxTokens() {
        var gold = futures(GOLD, 25, "123");
        var input = new DeviceInput(gold, new Price(BigDecimal.TEN, BigDecimal.ONE, now, now, true),
                null, Market.CLOSED, now);
        when(market.deviceInput(eq("gold"), eq("MCX_FO"), any())).thenReturn(input);
        when(market.deviceSessions(eq("MCX"), any())).thenReturn(null);
        var state = new UpstoxMarketState(List.of(), Connection.CONNECTED, true, clock);
        var earlier = now.minus(Duration.ofDays(1));
        state.merge(gold, bars(earlier), now, true);
        when(market.deviceCandles(gold)).thenAnswer(call -> state.candles(gold));
        var history = new DeviceMarketHistory(market, mock(UpstoxIndices.class), meters);
        var closed = service.quote(GOLD, input, Status.CLOSED, now, "CONNECTED");
        var frame = new Frame("a", 1, now.atOffset(ZoneOffset.UTC), "Asia/Kolkata", "CONNECTED", List.of(closed));
        var archive = history.history(frame, 120).instruments().getFirst();
        assertEquals(sessionDate(now), archive.sessionDate());
        assertTrue(archive.points().isEmpty());
        var open = service.quote(GOLD, input, Status.OPEN, now, "CONNECTED");
        assertTrue(history.history(new Frame("a", 2, frame.serverTime(), frame.timezone(), "CONNECTED",
                List.of(open)), 120).instruments().getFirst().points().isEmpty());
        state.merge(gold, bars(now), now, true);
        var refreshed = new Frame("a", 3, frame.serverTime().plusSeconds(30), frame.timezone(), "CONNECTED", List.of(closed));
        var exact = history.history(refreshed, 120).instruments().getFirst();
        assertEquals(sessionDate(now), exact.sessionDate());
        assertEquals(2, exact.points().size());
        var rolled = futures(GOLD, 55, "123");
        when(market.deviceInput(eq("gold"), eq("MCX_FO"), any()))
                .thenReturn(new DeviceInput(rolled, null, null, Market.CLOSED, now));
        var late = new Frame("a", 4, frame.serverTime().plusSeconds(60), frame.timezone(), "CONNECTED", List.of(closed));
        assertTrue(history.history(late, 120).instruments().getFirst().points().isEmpty());
    }

    private static List<Bar> bars(Instant time) {
        var price = BigDecimal.TEN;
        return List.of(new Bar(time.minusSeconds(60).toEpochMilli(), price, price, price, price, null),
                new Bar(time.toEpochMilli(), price, price, price, price, null));
    }

    @Test
    void sensexUsesTheLastTradeDateAfterMidnightAndRestoresWithoutProviderAccess() throws Exception {
        var client = mock(UpstoxClient.class);
        var store = mock(UpstoxCandleStore.class);
        var stream = mock(com.markews.data_ingestion.service.BitcoinMarketStreamService.class);
        var config = new UpstoxWatchlist(List.of(sensex), Duration.ofSeconds(60));
        var day = sessionDate(Instant.now()).minusDays(1);
        var previous = day.atTime(15, 29).atZone(IST).toInstant();
        when(client.enabled()).thenReturn(true);
        when(market.requestsAllowed()).thenReturn(true);
        when(market.completedIndexSession(sensex)).thenReturn(day);
        when(client.intraday(sensex, day)).thenReturn(bars(previous));
        var indices = new UpstoxIndices(client, market, config, mock(UpstoxScreenerHistory.class));
        assertEquals(bars(previous), indices.minute("sensex"));
        verify(client, never()).historical(any(), any());
        var started = new UpstoxMarkets(client, config, stream, Clock.systemUTC(), store);
        var restarted = new UpstoxMarkets(client, config, stream, Clock.systemUTC(), store);
        try {
            started.rememberIndexMinutes(sensex, indices.minute("sensex"), Instant.now());
            started.checkpointCandles();
            started.checkpointCandles();
            var saved = ArgumentCaptor.forClass(CandleSnapshot.class);
            verify(store).save(eq(sensex), saved.capture());
            when(store.load(eq(sensex), any())).thenReturn(saved.getValue());
            restarted.checkpointCandles();
            restarted.rememberIndexMinutes(sensex, bars(previous.minus(Duration.ofDays(1))), Instant.now());
            assertEquals(day, restarted.deviceCandles(sensex).session());
            assertEquals(2, restarted.deviceCandles(sensex).candles().size());
        } finally {
            started.stop();
            restarted.stop();
        }
    }

    @Test
    void slowConsumerSkipsFramesWithoutDelayingOthersAndReleasesCapacity() throws Exception {
        var frames = mock(DeviceMarketService.class);
        var first = new Frame("one", 1, now.atOffset(ZoneOffset.UTC), "Asia/Kolkata", "CONNECTED", List.of());
        var second = new Frame("one", 2, first.serverTime().plusSeconds(10), "Asia/Kolkata", "AUTH_REQUIRED", List.of());
        when(frames.snapshot()).thenReturn(first, first, second);
        assertEquals("PROVIDER_STATUS", DeviceMarketStream.event(first, second));
        var access = mock(PortfolioAccess.class);
        var stream = new DeviceMarketStream(frames, access, config, meters);
        var slow = mock(SseEmitter.class);
        var fast = mock(SseEmitter.class);
        var latch = new CountDownLatch(1);
        doAnswer(i -> { latch.await(5, TimeUnit.SECONDS); return null; }).when(slow).send(any(SseEmitter.SseEventBuilder.class));
        try {
            stream.subscribe(List.of(GOLD), "a", slow);
            stream.subscribe(List.of(GOLD), "b", fast);
            assertThrows(ResponseStatusException.class, () -> stream.subscribe(List.of(GOLD), "c"));
            verify(fast, timeout(2000)).send(any(SseEmitter.SseEventBuilder.class));
            for (int i = 0; i < 10; i++) stream.publish();
            verify(fast, timeout(2000).times(2)).send(any(SseEmitter.SseEventBuilder.class));
            verify(slow, times(1)).send(any(SseEmitter.SseEventBuilder.class));
            var release = ArgumentCaptor.forClass(Runnable.class);
            verify(slow).onCompletion(release.capture());
            release.getValue().run();
            assertEquals(1, meters.get("device.market.connections.active").gauge().value());
        } finally {
            latch.countDown();
            stream.shutdown();
        }
        assertEquals(0, meters.get("device.market.connections.active").gauge().value());
    }
}
