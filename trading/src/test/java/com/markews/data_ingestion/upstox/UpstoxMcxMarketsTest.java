package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Freshness;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMcxContracts.SessionWindow;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class UpstoxMcxMarketsTest {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final LocalDate NOVEMBER = LocalDate.parse("2026-11-30");
    private static final LocalDate DECEMBER = LocalDate.parse("2026-12-04");
    private static final String GOLD = "MCX_FO|495213";
    private static final String SILVER = "MCX_FO|495214";
    private static final String COPPER = "MCX_FO|578634";
    private static final String NEXT_COPPER = "MCX_FO|581714";

    @Test
    void selectsStandardContractsAndRollsOnVerifiedTradingDates() throws Exception {
        var catalog = catalog();
        var today = LocalDate.parse("2026-11-26");
        var base = UpstoxMcxContracts.select(catalog, today, today, false);
        assertEquals(List.of(GOLD, SILVER, COPPER), List.of(base.get("gold").instrumentKey(),
                base.get("silver").instrumentKey(), base.get("copper").instrumentKey()));
        assertEquals("GOLD FUT 04 DEC 26", base.get("gold").contract().symbol());
        assertEquals(DECEMBER, base.get("silver").contract().expiry());
        assertEquals("INR/10 g", base.get("gold").unit());
        assertEquals("INR/kg", base.get("silver").unit());
        assertEquals("INR/kg", base.get("copper").unit());
        assertEquals(2500, base.get("copper").contract().lotSize());

        // A synthetic holiday on Friday and no weekend trading make Monday the next trading date.
        var calendar = Map.of(today.plusDays(1), List.<SessionWindow>of(), today.plusDays(2), List.<SessionWindow>of(),
                today.plusDays(3), List.<SessionWindow>of(), NOVEMBER, List.of(window(NOVEMBER)));
        var through = UpstoxMcxContracts.rollThrough(today, 1, calendar);
        assertEquals(NOVEMBER, through);
        assertEquals(NEXT_COPPER, UpstoxMcxContracts.select(catalog, today, through, false).get("copper").instrumentKey());
        assertEquals(today, UpstoxMcxContracts.rollThrough(today, 1, Map.of()));
        assertEquals(COPPER, UpstoxMcxContracts.select(catalog, NOVEMBER, NOVEMBER, false).get("copper").instrumentKey());
        assertEquals(NEXT_COPPER, UpstoxMcxContracts.select(catalog, NOVEMBER, NOVEMBER, true).get("copper").instrumentKey());
        assertFalse(UpstoxMcxContracts.select(catalog, DECEMBER, DECEMBER, true).containsKey("gold"));
    }

    @Test
    void checkpointsBothMetalsAndRecoversWhenIntradayIsUnavailableAndArchiveLags() throws Exception {
        var client = mock(UpstoxClient.class);
        var store = mock(UpstoxCandleStore.class);
        var clock = mock(Clock.class);
        var close = window(NOVEMBER).end();
        var tomorrow = NOVEMBER.plusDays(1);
        var instruments = catalog().stream().filter(i -> List.of(GOLD, SILVER).contains(i.instrumentKey())).toList();
        when(clock.instant()).thenReturn(close.plusSeconds(180));
        when(client.enabled()).thenReturn(true);
        when(client.mcxSessions(NOVEMBER)).thenReturn(List.of(window(NOVEMBER)));
        when(client.mcxSessions(tomorrow)).thenReturn(List.of(window(tomorrow)));
        when(client.mcxInstruments()).thenReturn(instruments);
        when(client.market("MCX")).thenReturn(Market.CLOSED);
        when(client.quotes(any())).thenReturn(JSON.createObjectNode());
        when(client.intraday(any(), any())).thenThrow(new java.io.IOException());
        when(client.historical(any(), eq(NOVEMBER))).thenReturn(bars(close, 1100, 1110));
        when(client.historical(any(), eq(tomorrow))).thenReturn(bars(close.minus(Duration.ofDays(3)), 900, 910));
        var config = new UpstoxWatchlist(List.of(), Duration.ofSeconds(60), Map.of(), new UpstoxWatchlist.Mcx(0));
        var stream = mock(BitcoinMarketStreamService.class);
        var first = new UpstoxMarkets(client, config, stream, clock, store);
        var restarted = new UpstoxMarkets(client, config, stream, clock, store);
        try {
            first.cycle();
            first.checkpointCandles();
            first.checkpointCandles();
            assertEquals(2, instruments.size());
            for (var instrument : instruments) {
                var saved = first.deviceCandles(instrument);
                assertEquals(NOVEMBER, saved.session());
                verify(store).save(instrument, saved);
                when(store.load(instrument, tomorrow)).thenReturn(saved);
            }
            when(clock.instant()).thenReturn(close.plusSeconds(7200));
            restarted.cycle();
            restarted.checkpointCandles();
            for (var instrument : instruments) {
                assertEquals(NOVEMBER, restarted.deviceCandles(instrument).session());
                assertEquals(2, restarted.deviceCandles(instrument).candles().size());
                assertTrue(restarted.candles(instrument.id()).candles().isEmpty());
            }
        } finally {
            first.stop();
            restarted.stop();
        }
    }

    @Test
    void seedsAndUpdatesEachMetalAndIsolatesLatePricesAndCandlesAtRoll() throws Exception {
        var client = mock(UpstoxClient.class);
        var socket = mock(WebSocket.class);
        var sockets = new ArrayList<UpstoxSocket>();
        var subscriptions = new ArrayList<String>();
        var clock = mock(Clock.class);
        var session = window(NOVEMBER);
        var now = session.end().minusSeconds(420);
        when(clock.instant()).thenReturn(now);
        when(client.enabled()).thenReturn(true);
        when(client.mcxSessions(NOVEMBER)).thenReturn(List.of(session));
        var priorSession = NOVEMBER.minusDays(3);
        when(client.mcxSessions(priorSession)).thenReturn(List.of(window(priorSession)));
        when(client.mcxPreviousClose(argThat(instrument -> NEXT_COPPER.equals(instrument.instrumentKey())),
                eq(priorSession))).thenReturn(BigDecimal.valueOf(1000));
        when(client.market("MCX")).thenReturn(Market.OPEN);
        when(client.mcxInstruments()).thenReturn(catalog());
        when(socket.sendBinary(any(), eq(true))).thenAnswer(call -> {
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(call.<ByteBuffer>getArgument(0)).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(call -> {
            UpstoxSocket connection = call.getArgument(0);
            sockets.add(connection);
            connection.onOpen(socket);
            return null;
        }).when(client).connect(any());
        var batches = new ArrayList<List<String>>();
        when(client.quotes(any())).thenAnswer(call -> {
            List<Instrument> instruments = call.getArgument(0);
            batches.add(instruments.stream().map(Instrument::instrumentKey).toList());
            if (batches.size() > 1) return JSON.createObjectNode();
            send(socket, sockets.getFirst(), GOLD, now.minusSeconds(1), 120100, 120000);
            // REST was already in flight when the newer Gold tick reached the cache. Silver is absent.
            return JSON.readTree("""
                    {"gold":{"instrument_token":"%s","last_price":120090,"prev_close_price":119000,"last_trade_time":%d},
                     "copper":{"instrument_token":"%s","last_price":1110,"net_change":0,"last_trade_time":%d}}
                    """.formatted(GOLD, now.minusSeconds(2).toEpochMilli(), COPPER, now.minusSeconds(3).toEpochMilli()));
        });
        when(client.intraday(any(), eq(NOVEMBER))).thenAnswer(call -> {
            Instrument instrument = call.getArgument(0);
            if (instrument.instrumentKey().equals(COPPER)) return bars(now, 1100, 1110);
            if (instrument.instrumentKey().equals(NEXT_COPPER) && clock.instant().isAfter(session.end().plusSeconds(60))) {
                return bars(now, 1198, 1200);
            }
            return List.of();
        });
        var config = new UpstoxWatchlist(List.of(), Duration.ofSeconds(60), Map.of(), new UpstoxWatchlist.Mcx(0));
        var market = new UpstoxMarkets(client, config, mock(BitcoinMarketStreamService.class), clock);
        try {
            market.cycle();
            assertEquals(List.of(GOLD, SILVER, COPPER), batches.getFirst());
            assertTrue(List.of(GOLD, SILVER, COPPER).stream().allMatch(subscriptions.getFirst()::contains));
            assertEquals(Freshness.LIVE, quote(market, "gold").freshness());
            assertEquals(120100, quote(market, "gold").value().intValueExact());
            assertEquals(120000, quote(market, "gold").previousClose().intValueExact());
            assertEquals(Freshness.UNAVAILABLE, quote(market, "silver").freshness());
            var copper = quote(market, "copper");
            assertEquals(Freshness.SNAPSHOT, copper.freshness());
            assertNull(copper.previousClose());
            assertNull(copper.sessionChangePercent());
            assertEquals(List.of(BigDecimal.valueOf(1100), BigDecimal.valueOf(1110)),
                    copper.sparkline().stream().map(UpstoxMarketState.SparkPoint::close).toList());

            send(socket, sockets.getFirst(), SILVER, now, 150500, 150000);
            assertEquals(150500, quote(market, "silver").value().intValueExact());
            assertEquals(1110, quote(market, "copper").value().intValueExact());
            when(clock.instant()).thenReturn(now.plusSeconds(120));
            assertEquals(Freshness.STALE, quote(market, "silver").freshness());
            assertEquals(now.toEpochMilli(), quote(market, "silver").timestamp());
            market.cycle();
            assertEquals(List.of(GOLD, SILVER, COPPER), batches.getLast());

            var afterClose = session.end().plusSeconds(1);
            when(clock.instant()).thenReturn(afterClose);
            when(client.market("MCX")).thenReturn(Market.CLOSED);
            market.cycle();
            assertEquals(List.of(GOLD, SILVER, NEXT_COPPER), batches.getLast());
            assertTrue(subscriptions.getLast().contains(NEXT_COPPER));
            assertFalse(subscriptions.getLast().contains(COPPER));
            assertEquals(NEXT_COPPER, quote(market, "copper").instrumentKey());
            assertNull(quote(market, "copper").value());
            assertTrue(quote(market, "copper").sparkline().isEmpty());

            send(socket, sockets.getFirst(), COPPER, afterClose, 9999, 9000);
            send(socket, sockets.getLast(), COPPER, afterClose, 9988, 9000);
            assertNull(quote(market, "copper").value());
            send(socket, sockets.getLast(), NEXT_COPPER, now, 1200, 9000);
            var rolled = quote(market, "copper");
            assertEquals(1200, rolled.value().intValueExact());
            assertNull(rolled.previousClose());
            assertNull(rolled.sessionChangePercent());
            assertTrue(rolled.sparkline().isEmpty());
            assertEquals(Freshness.MARKET_CLOSED, rolled.freshness());
            assertEquals(150500, quote(market, "silver").value().intValueExact());

            when(clock.instant()).thenReturn(afterClose.plusSeconds(301));
            market.cycle();
            assertEquals(20, quote(market, "copper").sessionChangePercent().intValueExact());
            assertEquals(List.of(BigDecimal.valueOf(1198), BigDecimal.valueOf(1200)),
                    quote(market, "copper").sparkline().stream().map(UpstoxMarketState.SparkPoint::close).toList());
        } finally {
            market.stop();
        }
    }

    private static UpstoxMarketState.Quote quote(UpstoxMarkets market, String id) {
        return market.quotes().quotes().stream().filter(row -> row.id().equals(id)).findFirst().orElseThrow();
    }

    private static SessionWindow window(LocalDate date) {
        return new SessionWindow(date.atTime(9, 0).atZone(IST).toInstant(), date.atTime(23, 55).atZone(IST).toInstant());
    }

    private static List<Bar> bars(Instant now, int first, int last) {
        var start = now.truncatedTo(java.time.temporal.ChronoUnit.MINUTES).minusSeconds(120);
        return List.of(bar(start, first), bar(start.plusSeconds(60), last));
    }

    private static Bar bar(Instant time, int close) {
        var value = BigDecimal.valueOf(close);
        return new Bar(time.toEpochMilli(), value, value, value, value, 1L);
    }

    private static void send(WebSocket wire, UpstoxSocket socket, String key, Instant time, double last, double previous) {
        var tick = MarketDataFeed.LTPC.newBuilder().setLtp(last).setLtt(time.toEpochMilli()).setCp(previous);
        var frame = MarketDataFeed.FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed)
                .setCurrentTs(time.toEpochMilli()).putFeeds(key, MarketDataFeed.Feed.newBuilder().setLtpc(tick).build());
        socket.onBinary(wire, ByteBuffer.wrap(frame.build().toByteArray()), true);
    }

    private static List<Instrument> catalog() throws Exception {
        return UpstoxMcxContracts.parse(JSON.readTree("[" + String.join(",",
                row("GOLD", GOLD, "GOLD FUT 04 DEC 26", DECEMBER, 1, "FUT"),
                row("SILVER", SILVER, "SILVER FUT 04 DEC 26", DECEMBER, 30, "FUT"),
                row("COPPER", COPPER, "COPPER FUT 30 NOV 26", NOVEMBER, 2500, "FUT"),
                row("COPPER", NEXT_COPPER, "COPPER FUT 31 DEC 26", DECEMBER.withDayOfMonth(31), 2500, "FUT"),
                row("GOLD", "MCX_FO|1", "GOLD FUT 20 NOV 26", NOVEMBER.minusDays(10), 1, "FUT"),
                row("GOLD", "MCX_FO|2", "GOLD 27 NOV CE", NOVEMBER.minusDays(3), 1, "CE"),
                row("GOLDM", "MCX_FO|3", "GOLDM FUT 27 NOV 26", NOVEMBER.minusDays(3), 100, "FUT"),
                row("SILVERM", "MCX_FO|4", "SILVERM FUT 27 NOV 26", NOVEMBER.minusDays(3), 5, "FUT"),
                row("COPPER", "MCX_FO|5", "COPPER FUT 27 NOV 26", NOVEMBER.minusDays(3), 250, "FUT")
        ) + "]"));
    }

    private static String row(String underlying, String key, String symbol, LocalDate expiry, int lot, String type) {
        return """
                {"exchange":"MCX","segment":"MCX_FO","instrument_type":"%s","underlying_type":"COM",
                 "underlying_symbol":"%s","instrument_key":"%s","trading_symbol":"%s","expiry":%d,"lot_size":%d}
                """.formatted(type, underlying, key, symbol, expiry.atTime(23, 59).atZone(IST).toInstant().toEpochMilli(), lot);
    }
}
