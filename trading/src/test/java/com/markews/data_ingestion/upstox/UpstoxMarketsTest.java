package com.markews.data_ingestion.upstox;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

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
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxClient.StockPoint;
import com.markews.data_ingestion.upstox.UpstoxClient.StockRange;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Connection;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Delivery;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.FeedResponse;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.LTPC;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.json.JsonMapper;

class UpstoxMarketsTest {

    @Test
    void distinguishesBarVolumeFromAnOmittedFieldAndIndexPlaceholders() throws Exception {
        var missing = com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.OHLC.newBuilder().build();
        var zero = missing.toBuilder().setVol(0).build();
        assertFalse(missing.hasVol());
        assertTrue(com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.OHLC.parseFrom(zero.toByteArray()).hasVol());
        assertNull(UpstoxClient.candleVolume(NIFTY, 42));
        assertNull(UpstoxClient.candleVolume(RELIANCE, -1));
        assertEquals(0L, UpstoxClient.candleVolume(RELIANCE, 0));
        var future = new Instrument("future", "NSE_FO|123", "INR", false, false, DOMESTIC_FRESHNESS);
        assertEquals(15L, UpstoxClient.candleVolume(future, 15));
    }
    private static final Instant MINUTE = Instant.parse("2026-11-23T04:30:00Z");
    private static final LocalDate SESSION = LocalDate.parse("2026-11-23");
    private static final Duration REFRESH = Duration.ofSeconds(60);
    private static final Duration DOMESTIC_FRESHNESS = Duration.ofSeconds(90);
    private static final Instrument NIFTY = new Instrument("nifty-50", "NSE_INDEX|Nifty 50", "points", true, false, DOMESTIC_FRESHNESS);
    private static final Instrument BANK = new Instrument("bank-nifty", "NSE_INDEX|Nifty Bank", "points", false, false, DOMESTIC_FRESHNESS);
    private static final Instrument SENSEX = new Instrument("sensex", "BSE_INDEX|SENSEX", "points", false, false, DOMESTIC_FRESHNESS);
    private static final Instrument VIX = new Instrument("india-vix", "NSE_INDEX|India VIX", "points", false, false, DOMESTIC_FRESHNESS);
    private static final Instrument GIFT = new Instrument("gift-nifty", "GLOBAL_INDEX|SGX NIFTY", "points", false, false, Duration.ofMinutes(5));
    private static final Instrument USD = new Instrument("usd-inr", "GLOBAL_INDICATOR|USDINR", "INR", false, true, Duration.ofMinutes(3), true);
    private static final Instrument RELIANCE = new Instrument("reliance", "NSE_EQ|INE002A01018", "INR",
            false, false, DOMESTIC_FRESHNESS);
    private static final List<Instrument> WATCHLIST = List.of(NIFTY, BANK, SENSEX, VIX);
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final UpstoxClient client = mock(UpstoxClient.class);
    private final BitcoinMarketStreamService stream = mock(BitcoinMarketStreamService.class);
    private final Clock clock = mock(Clock.class);
    private final AtomicReference<UpstoxSocket> listener = new AtomicReference<>();
    private final WebSocket socket = mock(WebSocket.class);
    private final List<String> subscriptions = new ArrayList<>();

    @Test
    void seedsIndianStockQuotesAndLoadsHistoryOnlyOnDemand() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(10));
        when(client.market("NSE")).thenReturn(Market.CLOSED);
        when(client.quotes(List.of(RELIANCE))).thenReturn(JSON.readTree("""
                {"NSE_EQ:RELIANCE":{"instrument_token":"NSE_EQ|INE002A01018", "last_price":1500,
                 "last_trade_time":"1795408200000", "prev_close_price":1480}}
                """));
        var points = List.of(new StockPoint(MINUTE, new BigDecimal("1500")));
        when(client.stockHistory(eq(RELIANCE), eq(StockRange.DAY), any())).thenReturn(points);
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(List.of(RELIANCE), REFRESH), stream, clock);
        try {
            market.cycle();
            var quote = market.quotes().quotes().getFirst();
            assertEquals("INR", quote.unit());
            assertEquals(new BigDecimal("1500"), quote.value());
            assertEquals(new BigDecimal("20"), quote.sessionChange());
            assertEquals(Market.CLOSED, quote.marketState());
            verify(client, never()).stockHistory(any(), any(), any());
            assertEquals(points, market.stockHistory("reliance", StockRange.DAY));
            assertEquals(points, market.stockHistory("reliance", StockRange.DAY));
            verify(client).stockHistory(eq(RELIANCE), eq(StockRange.DAY), any());
            at(MINUTE.plusSeconds(71));
            assertEquals(points, market.stockHistory("reliance", StockRange.DAY));
            verify(client, times(2)).stockHistory(eq(RELIANCE), eq(StockRange.DAY), any());
        } finally {
            market.stop();
        }
    }

    @Test
    void sharesEquityFullModeAndReleasesItAfterTheLastViewer() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(10));
        var releases = new ArrayList<Runnable>();
        when(stream.subscribeUpstoxStock(eq(RELIANCE.id()), any(), any())).thenAnswer(invocation -> {
            releases.add(invocation.getArgument(2));
            return new SseEmitter();
        });
        when(socket.sendBinary(any(), eq(true))).thenAnswer(invocation -> {
            ByteBuffer bytes = invocation.getArgument(0);
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(bytes).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            return null;
        }).when(client).connect(any());
        when(client.quotes(List.of(RELIANCE))).thenReturn(JSON.readTree("{}"));
        when(client.market("NSE")).thenReturn(Market.OPEN);

        var market = new UpstoxMarkets(client, new UpstoxWatchlist(List.of(RELIANCE), REFRESH), stream, clock);
        try {
            market.subscribeStock(RELIANCE);
            market.subscribeStock(RELIANCE);
            market.cycle();
            assertEquals(List.of("sub:ltpc", "change_mode:full"), subscriptionModes());
            releases.getFirst().run();
            releases.getFirst().run();
            market.cycle();
            assertEquals(List.of("sub:ltpc", "change_mode:full"), subscriptionModes());
            releases.getLast().run();
            market.cycle();
            assertEquals(List.of("sub:ltpc", "change_mode:full", "change_mode:ltpc"), subscriptionModes());
            verify(client, times(1)).connect(any());
        } finally {
            market.stop();
        }
    }

    private List<String> subscriptionModes() {
        return subscriptions.stream().map(JSON::readTree)
                .map(command -> command.path("method").asText() + ":" + command.at("/data/mode").asText()).toList();
    }

    @Test
    void sharesOptionContractsAndStreamsVersionedPriceChangesUntilTheLastViewerLeaves() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(10));
        when(socket.sendBinary(any(), eq(true))).thenAnswer(invocation -> {
            ByteBuffer bytes = invocation.getArgument(0);
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(bytes).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_OPEN, clock.instant()));
            return null;
        }).when(client).connect(any());
        when(client.market(any())).thenReturn(Market.OPEN);
        when(client.quotes(WATCHLIST)).thenReturn(JSON.createObjectNode());
        var releases = new ArrayList<Runnable>();
        when(stream.subscribeUpstoxOptions(anyString(), any(), any())).thenAnswer(invocation -> {
            releases.add(invocation.getArgument(2));
            return new SseEmitter();
        });
        var call = new Instrument("call", "NSE_FO|123", "INR", false, true, DOMESTIC_FRESHNESS);
        var put = new Instrument("put", "NSE_FO|456", "INR", false, true, DOMESTIC_FRESHNESS);
        var expiry = SESSION.plusDays(1);
        var later = expiry.plusWeeks(1);
        var windows = List.of(new UpstoxOptionChains.Window(MINUTE, MINUTE.plusSeconds(3600)));
        var selection = new UpstoxOptionChains.StreamSelection("nifty-50", expiry, Set.of(call.instrumentKey()), SESSION, windows);
        var secondSelection = new UpstoxOptionChains.StreamSelection("nifty-50", later, Set.of(put.instrumentKey()), SESSION, windows);
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH, Map.of(), null, 1), stream, clock);
        try {
            market.subscribeOptions(selection);
            market.subscribeOptions(selection);
            market.subscribeOptions(secondSelection);
            market.cycle();
            market.flushDerivativeStreams();
            assertEquals(List.of("sub:full", "sub:ltpc", "sub:full"), subscriptionModes());
            assertEquals(call.instrumentKey(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());
            verify(stream).publishUpstoxOptions(eq("nifty-50:" + later), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                    && batch.status() == UpstoxOptionStream.Status.SNAPSHOT && batch.prices().isEmpty()));

            var depth = mock(BitcoinMarketStreamService.OrderedChannel.class);
            when(stream.orderedChannel()).thenReturn(depth);
            when(depth.hasSubscribers()).thenReturn(true);
            market.subscribeDepth(new UpstoxIndices.Contract(call.instrumentKey(), "NIFTY CE", "CE", expiry, BigDecimal.TEN));
            market.flushDerivativeStreams();
            assertEquals(3, subscriptions.size(), "The chain already has this option in full mode");

            send(ltpc(call, MINUTE.plusSeconds(5), 100));
            send(ltpc(call, MINUTE.plusSeconds(34), 105));
            send(ltpc(call, MINUTE.plusSeconds(6), 101));
            send(ltpc(call, MINUTE.plusSeconds(45), 106));
            market.flushDerivativeStreams();
            verify(stream).publishUpstoxOptions(eq("nifty-50:" + expiry), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                    && batch.status() == UpstoxOptionStream.Status.STREAMING && batch.prices().size() == 1
                    && batch.prices().getFirst().ltp() == 105));

            var full = MarketDataFeed.MarketFullFeed.newBuilder().setOi(250)
                    .setMarketLevel(MarketDataFeed.MarketLevel.newBuilder()
                            .addBidAskQuote(MarketDataFeed.Quote.newBuilder().setAskP(106).setAskQ(65)))
                    .setLtpc(LTPC.newBuilder().setLtt(MINUTE.plusSeconds(5).toEpochMilli()).setLtp(100));
            send(FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed).setCurrentTs(clock.instant().toEpochMilli())
                    .putFeeds(call.instrumentKey(), MarketDataFeed.Feed.newBuilder().setFullFeed(
                            MarketDataFeed.FullFeed.newBuilder().setMarketFF(full)).build()).build());
            market.flushDerivativeStreams();
            verify(stream).publishUpstoxOptions(eq("nifty-50:" + expiry), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                    && batch.prices().size() == 1 && batch.prices().getFirst().oi() != null
                    && batch.prices().getFirst().oi() == 250 && batch.prices().getFirst().ltp() == 105));

            verify(depth).publish(eq("depth"), argThat(event -> event instanceof UpstoxDepthStream.Snapshot snapshot
                    && snapshot.status() == UpstoxDepthStream.Status.LIVE
                    && snapshot.book().asks().getFirst().quantity().intValueExact() == 65));
            when(depth.hasSubscribers()).thenReturn(false);
            releases.getFirst().run();
            releases.getFirst().run();
            market.flushDerivativeStreams();
            assertEquals(3, subscriptions.size());
            releases.get(1).run();
            market.flushDerivativeStreams();
            assertEquals(List.of("sub:full", "sub:ltpc", "sub:full", "unsub:full", "sub:full"), subscriptionModes());
            assertEquals(put.instrumentKey(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());

            listener.get().onClose(socket, 1006, "");
            market.flushDerivativeStreams();
            verify(stream).publishUpstoxOptions(eq("nifty-50:" + later), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                    && batch.status() == UpstoxOptionStream.Status.RECONNECTING && batch.prices().isEmpty()));
            market.cycle();
            at(MINUTE.plusSeconds(13));
            market.cycle();
            market.flushDerivativeStreams();
            verify(client, times(2)).connect(any());
            assertEquals(put.instrumentKey(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());
            send(ltpc(put, MINUTE.plusSeconds(13), 75));
            market.flushDerivativeStreams();
            verify(stream).publishUpstoxOptions(eq("nifty-50:" + later), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                    && batch.status() == UpstoxOptionStream.Status.STREAMING && batch.prices().size() == 1
                    && batch.prices().getFirst().ltp() == 75));
        } finally {
            market.stop();
        }
    }

    @Test
    void separatesOptionPricesForDifferentUnderlyingsWithTheSameExpiry() {
        var optionStream = new UpstoxOptionStream(stream, 2);
        var expiry = SESSION.plusDays(1);
        var windows = List.of(new UpstoxOptionChains.Window(MINUTE, MINUTE.plusSeconds(3600)));
        var nifty = "NSE_FO|123";
        var bank = "NSE_FO|456";
        optionStream.subscribe(new UpstoxOptionChains.StreamSelection("nifty-50", expiry, Set.of(nifty), SESSION, windows));
        optionStream.subscribe(new UpstoxOptionChains.StreamSelection("bank-nifty", expiry, Set.of(bank), SESSION, windows));

        assertEquals(Set.of(nifty, bank), optionStream.flush(MINUTE, Market.OPEN, true, true));
        optionStream.tick(nifty, LTPC.newBuilder().setLtt(MINUTE.toEpochMilli()).setLtp(99).build(), null, MINUTE, MINUTE);
        optionStream.tick(bank, LTPC.newBuilder().setLtt(MINUTE.toEpochMilli()).setLtp(199).build(), null, MINUTE, MINUTE);
        optionStream.flush(MINUTE, Market.OPEN, true, true);
        verify(stream).publishUpstoxOptions(eq("nifty-50:" + expiry), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                && batch.prices().size() == 1 && batch.prices().getFirst().key().equals(nifty)));
        verify(stream).publishUpstoxOptions(eq("bank-nifty:" + expiry), argThat(event -> event instanceof UpstoxOptionStream.Batch batch
                && batch.prices().size() == 1 && batch.prices().getFirst().key().equals(bank)));
    }

    @Test
    void sharesFuturesDepthOnTheExistingSocketAndKeepsTheLastBookOnClose() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(10));
        when(socket.sendBinary(any(), eq(true))).thenAnswer(invocation -> {
            ByteBuffer bytes = invocation.getArgument(0);
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(bytes).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_OPEN, clock.instant()));
            return null;
        }).when(client).connect(any());
        when(client.market(any())).thenReturn(Market.OPEN);
        when(client.quotes(WATCHLIST)).thenReturn(JSON.createObjectNode());
        var first = mock(BitcoinMarketStreamService.OrderedChannel.class);
        var second = mock(BitcoinMarketStreamService.OrderedChannel.class);
        when(stream.orderedChannel()).thenReturn(first, second);
        when(first.hasSubscribers()).thenReturn(true);
        when(second.hasSubscribers()).thenReturn(true);
        var near = new UpstoxIndices.Contract("NSE_FO|123", "NIFTY NEAR FUT", "FUT", SESSION.plusDays(1), null);
        var far = new UpstoxIndices.Contract("NSE_FO|456", "NIFTY FAR FUT", "FUT", SESSION.plusWeeks(4), null);
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            market.subscribeDepth(near);
            market.subscribeDepth(near);
            market.cycle();
            market.flushDerivativeStreams();
            market.flushDerivativeStreams();
            verify(stream, times(1)).orderedChannel();
            verify(first, times(2)).subscribe(any());
            assertEquals(List.of("sub:full", "sub:ltpc", "sub:full"), subscriptionModes());
            assertEquals(near.key(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());

            var levels = MarketDataFeed.MarketLevel.newBuilder()
                    .addBidAskQuote(MarketDataFeed.Quote.newBuilder().setBidP(26000).setBidQ(130))
                    .addBidAskQuote(MarketDataFeed.Quote.newBuilder().setAskP(26000.1).setAskQ(65));
            var book = MarketDataFeed.Feed.newBuilder().setFullFeed(MarketDataFeed.FullFeed.newBuilder()
                    .setMarketFF(MarketDataFeed.MarketFullFeed.newBuilder().setMarketLevel(levels))).build();
            send(FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed)
                    .setCurrentTs(clock.instant().toEpochMilli()).putFeeds(near.key(), book).build());
            market.flushDerivativeStreams();
            verify(first).publish(eq("depth"), argThat(event -> event instanceof UpstoxDepthStream.Snapshot snapshot
                    && snapshot.status() == UpstoxDepthStream.Status.LIVE
                    && snapshot.book().timestamp() == clock.instant().toEpochMilli()
                    && snapshot.book().bids().getFirst().quantity().intValueExact() == 130
                    && snapshot.book().asks().getFirst().quantity().intValueExact() == 65));

            listener.get().onClose(socket, 1006, "");
            market.flushDerivativeStreams();
            verify(first).publish(eq("depth"), argThat(event -> event instanceof UpstoxDepthStream.Snapshot snapshot
                    && snapshot.status() == UpstoxDepthStream.Status.RECONNECTING && snapshot.book() != null));
            market.cycle();
            at(MINUTE.plusSeconds(13));
            market.cycle();
            market.flushDerivativeStreams();
            verify(client, times(2)).connect(any());
            assertEquals(near.key(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());

            when(first.hasSubscribers()).thenReturn(false);
            market.subscribeDepth(far);
            market.flushDerivativeStreams();
            assertEquals("unsub:full", subscriptionModes().get(subscriptions.size() - 2));
            assertEquals(far.key(), JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys/0").asText());
            send(FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed)
                    .setCurrentTs(clock.instant().toEpochMilli()).putFeeds(near.key(), book).build());
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_CLOSE, clock.instant()));
            market.flushDerivativeStreams();
            assertEquals("unsub:full", subscriptionModes().getLast());
            verify(second).publish(eq("depth"), argThat(event -> event instanceof UpstoxDepthStream.Snapshot snapshot
                    && snapshot.status() == UpstoxDepthStream.Status.CLOSED && snapshot.book() == null));
        } finally {
            market.stop();
        }
    }

    @Test
    void sharesOneUpstreamConnectionAndRecoversCandlesOnReconnect() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(10));
        when(socket.sendBinary(any(), eq(true))).thenAnswer(invocation -> {
            ByteBuffer bytes = invocation.getArgument(0);
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(bytes).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_OPEN, clock.instant()));
            return null;
        }).when(client).connect(any());
        when(client.market(any())).thenReturn(Market.OPEN);
        when(client.quotes(WATCHLIST)).thenAnswer(invocation -> {
            send(prices(MINUTE.plusSeconds(6), MINUTE.plusSeconds(12), 102, true));
            return JSON.readTree("""
                    {"NSE_INDEX:Nifty 50":{"last_price":99.1,"last_trade_time":"1795408211000","prev_close_price":100},
                     "NSE_INDEX:Nifty Bank":{"last_price":52000,"last_trade_time":"1795408200000","prev_close_price":51500},
                     "BSE_INDEX:SENSEX":{"last_price":80000,"last_trade_time":"1795408200000","prev_close_price":79500},
                     "NSE_INDEX:India VIX":{"last_price":14,"last_trade_time":"1795408200000","prev_close_price":0}}
                    """);
        });
        when(client.intraday(NIFTY, SESSION)).thenReturn(List.of(bar(MINUTE.minusSeconds(60), 100), bar(MINUTE, 101)))
                .thenReturn(List.of(bar(MINUTE.plusSeconds(60), 104), bar(MINUTE, 103)));

        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            market.subscribe();
            market.subscribe();
            market.cycle();
            verify(stream, times(2)).subscribeUpstox(any());
            verify(client).connect(any());
            verify(stream, times(2)).publishUpstox(eq("quote-update"), any());
            assertEquals(List.of("full", "ltpc"), subscriptions.stream()
                    .map(text -> JSON.readTree(text).path("data").path("mode").asText()).toList());
            assertEquals(NIFTY.instrumentKey(), JSON.readTree(subscriptions.getFirst()).at("/data/instrumentKeys/0").asText());
            assertEquals(3, JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys").size());
            assertEquals(Connection.CONNECTED, market.quotes().connection());
            assertEquals(4, market.quotes().quotes().stream().filter(row -> row.value() != null).count());
            var quote = market.quotes().quotes().getFirst();
            assertEquals(0, quote.value().compareTo(BigDecimal.valueOf(102)));
            assertEquals(0, quote.sessionChangePercent().compareTo(BigDecimal.valueOf(2)));
            assertEquals(MINUTE.plusSeconds(6).toEpochMilli(), quote.timestamp());
            assertNull(market.quotes().quotes().getLast().sessionChangePercent());

            send(prices(MINUTE.plusSeconds(4), MINUTE.plusSeconds(11), 98, true));
            assertEquals(quote, market.quotes().quotes().getFirst());
            assertEquals(0, market.candles(NIFTY.id()).candles().getLast().close().compareTo(BigDecimal.valueOf(102)));
            assertTrue(market.candles(NIFTY.id()).candles().getLast().provisional());
            assertNull(market.candles(NIFTY.id()).candles().getLast().volume());

            listener.get().onClose(socket, 1006, "");
            at(MINUTE.plusSeconds(69));
            market.cycle();
            assertEquals(Connection.RECONNECTING, market.quotes().connection());
            verify(client).connect(any());
            at(MINUTE.plusSeconds(71));
            market.cycle();
            verify(client, times(2)).connect(any());
            verify(client, times(2)).quotes(WATCHLIST);
            verify(client, times(2)).intraday(NIFTY, SESSION);
            var bars = market.candles(NIFTY.id()).candles();
            assertEquals(List.of(MINUTE.minusSeconds(60).toEpochMilli(), MINUTE.toEpochMilli(),
                    MINUTE.plusSeconds(60).toEpochMilli()), bars.stream().map(UpstoxMarketState.Candle::start).toList());
            assertEquals(BigDecimal.valueOf(103), bars.get(1).close());
            assertFalse(bars.get(1).provisional());
        } finally {
            market.stop();
        }
    }

    @Test
    void missingAndRejectedTokensAreIsolated() throws Exception {
        at(MINUTE);
        var disabled = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            disabled.cycle();
            assertEquals(Connection.DISABLED, disabled.quotes().connection());
            assertEquals(4, disabled.quotes().quotes().size());
            verify(client, never()).connect(any());
        } finally {
            disabled.stop();
        }
        when(client.enabled()).thenReturn(true);
        doThrow(new UpstoxClient.ProviderResponse(401, 0)).when(client).connect(any());
        var rejected = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            rejected.cycle();
            at(MINUTE.plusSeconds(90));
            rejected.cycle();
            assertEquals(Connection.UNAVAILABLE, rejected.quotes().connection());
            verify(client, times(1)).connect(any());
            verify(client, never()).quotes(any());
        } finally {
            rejected.stop();
        }
    }

    @Test
    void honorsRetryAfterAcrossRestRequestsAndFeedAuthorization() throws Exception {
        when(client.enabled()).thenReturn(true);
        doThrow(new UpstoxClient.ProviderResponse(429, 120)).doNothing().when(client).connect(any());
        at(MINUTE);
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            market.cycle();
            at(MINUTE.plusSeconds(119));
            market.cycle();
            verify(client).connect(any());
            verify(client, never()).quotes(any());
            when(client.quotes(WATCHLIST)).thenReturn(JSON.createObjectNode());
            when(client.market(any())).thenReturn(Market.CLOSED);
            at(MINUTE.plusSeconds(120));
            market.cycle();
            verify(client, times(2)).connect(any());
            verify(client).quotes(WATCHLIST);
        } finally {
            market.stop();
        }
    }

    @Test
    void usesHistoricalFallbackOnClosedSessionAndRetainsNewerSession() throws Exception {
        when(client.enabled()).thenReturn(true);
        var friday = MINUTE.minusSeconds(3 * 86_400);
        var sunday = SESSION.minusDays(1);
        var now = MINUTE.minusSeconds(86_400);
        at(now);
        when(client.quotes(WATCHLIST)).thenReturn(JSON.createObjectNode());
        when(client.market(any())).thenReturn(Market.CLOSED);
        when(client.historical(NIFTY, sunday)).thenReturn(List.of(bar(friday.plusSeconds(120), 102),
                bar(friday, 99), bar(friday.plusSeconds(60), 101))).thenReturn(List.of(bar(friday, 100)));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            market.cycle();
            assertTrue(market.quotes().quotes().stream().allMatch(row -> row.marketState() == Market.CLOSED));
            assertEquals(SESSION.minusDays(3), market.candles(NIFTY.id()).session());
            assertFalse(market.candles(NIFTY.id()).candles().getFirst().provisional());
            verify(client, never()).intraday(any(), any());
            at(now.plusSeconds(300));
            market.cycle();
            var mvc = MockMvcBuilders.standaloneSetup(new UpstoxMarketController(market)).build();
            mvc.perform(get("/api/v1/market/upstox/nifty-50/candles"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.session").value("2026-11-20"))
                    .andExpect(jsonPath("$.candles.length()").value(3))
                    .andExpect(jsonPath("$.candles[0].close").value(100))
                    .andExpect(jsonPath("$.candles[2].close").value(102))
                    .andExpect(jsonPath("$.warmupCandles").doesNotExist());
            when(client.previousMinutes(NIFTY, SESSION.minusDays(3))).thenReturn(List.of(
                    bar(friday.minusSeconds(86_340), 98), bar(friday.minusSeconds(86_400), 97)));
            for (int i = 0; i < 2; i++) {
                mvc.perform(get("/api/v1/market/upstox/nifty-50/candles").param("warmup", "true"))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.candles.length()").value(3))
                        .andExpect(jsonPath("$.warmupCandles.length()").value(2))
                        .andExpect(jsonPath("$.warmupCandles[0].close").value(97))
                        .andExpect(jsonPath("$.warmupCandles[0].provisional").value(false));
            }
            verify(client).previousMinutes(NIFTY, SESSION.minusDays(3));
        } finally {
            market.stop();
        }

        var cache = new UpstoxMarketState(WATCHLIST, Connection.CONNECTED);
        var previousClose = friday.plusSeconds(5 * 3600 + 30 * 60);
        assertTrue(cache.merge(NIFTY, List.of(bar(MINUTE, 101)), MINUTE, false).candles().isEmpty());
        assertEquals(3, cache.merge(NIFTY, List.of(bar(friday, 99), bar(friday.plusSeconds(60), 100),
                bar(previousClose, 101)), MINUTE, true).candles().size());
        cache.merge(NIFTY, List.of(bar(MINUTE, 101)), MINUTE, false);
        assertEquals(SESSION.minusDays(3), cache.candles(NIFTY.id()).session());
        assertEquals(3, cache.candles(NIFTY.id()).candles().size());
        var initial = cache.merge(NIFTY, List.of(bar(MINUTE.minusSeconds(60), 100)), MINUTE.plusSeconds(10), true);
        assertEquals(2, initial.candles().size());
        assertEquals(SESSION, cache.candles(NIFTY.id()).session());
        cache.merge(NIFTY, List.of(bar(MINUTE, 103)), MINUTE.plusSeconds(30), false);
        cache.merge(NIFTY, List.of(), MINUTE.plusSeconds(40), true);
        assertEquals(2, cache.candles(NIFTY.id()).candles().size());
        assertEquals(BigDecimal.valueOf(103), cache.candles(NIFTY.id()).candles().getLast().close());
    }

    @Test
    void streamsNiftyCandlesFromLiveQuotesBeforeMinuteOhlcArrives() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(5));
        when(socket.sendBinary(any(), eq(true))).thenReturn(CompletableFuture.completedFuture(socket));
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            return null;
        }).when(client).connect(any());
        when(client.market("NSE")).thenReturn(Market.OPEN);
        when(client.quotes(WATCHLIST)).thenReturn(JSON.createObjectNode());
        when(client.intraday(NIFTY, SESSION)).thenReturn(List.of(bar(MINUTE.minusSeconds(60), 100)))
                .thenReturn(List.of(bar(MINUTE, 103)));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        var battleTicks = new java.util.ArrayList<UpstoxMarkets.MarketWarsTick>();
        market.observeMarketWars(battleTicks::add);
        try {
            market.cycle();
            send(ltpc(NIFTY, MINUTE.plusSeconds(4), 102).toBuilder().setType(MarketDataFeed.Type.initial_feed).build());
            assertTrue(battleTicks.isEmpty());
            assertEquals(MINUTE.minusSeconds(60).toEpochMilli(), market.candles(NIFTY.id()).lastCandleStart());

            send(ltpc(NIFTY, MINUTE.plusSeconds(5), 101));
            at(MINUTE.plusSeconds(15));
            send(ltpc(NIFTY, MINUTE.plusSeconds(15), 110));
            at(MINUTE.plusSeconds(20));
            send(ltpc(NIFTY, MINUTE.plusSeconds(20), 97));
            assertEquals(List.of(MINUTE.plusSeconds(5), MINUTE.plusSeconds(15), MINUTE.plusSeconds(20)),
                    battleTicks.stream().map(UpstoxMarkets.MarketWarsTick::time).toList());
            var current = market.candles(NIFTY.id()).candles().getLast();
            assertEquals(MINUTE.toEpochMilli(), current.start());
            assertEquals(0, current.open().compareTo(BigDecimal.valueOf(101)));
            assertEquals(0, current.high().compareTo(BigDecimal.valueOf(110)));
            assertEquals(0, current.low().compareTo(BigDecimal.valueOf(97)));
            assertEquals(0, current.close().compareTo(BigDecimal.valueOf(97)));
            assertTrue(current.provisional());
            verify(stream).publishUpstox(eq("candles"), argThat(event -> event instanceof UpstoxMarketState.CandleSnapshot snapshot
                    && snapshot.candles().equals(List.of(current))));

            at(MINUTE.plusSeconds(61));
            send(ltpc(NIFTY, MINUTE.plusSeconds(19), 99));
            assertEquals(current, market.candles(NIFTY.id()).candles().getLast());
            send(prices(MINUTE.plusSeconds(61), MINUTE.plusSeconds(61), 105, true));
            var next = market.candles(NIFTY.id()).candles().getLast();
            assertEquals(MINUTE.plusSeconds(60).toEpochMilli(), next.start());
            assertEquals(0, next.close().compareTo(BigDecimal.valueOf(105)));
            assertTrue(next.provisional());

            at(MINUTE.plusSeconds(75));
            market.cycle();
            var candles = market.candles(NIFTY.id()).candles();
            assertEquals(BigDecimal.valueOf(103), candles.get(1).close());
            assertFalse(candles.get(1).provisional());
            assertEquals(next, candles.getLast());
        } finally {
            market.stop();
        }
    }

    @Test
    void decodesCandleRowsWithoutInventingIndexVolume() throws Exception {
        var bars = UpstoxClient.bars(JSON.readTree("""
                {"candles":[["2026-11-23T10:00:00+05:30",100.25,103.5,99.5,101.75,0,0],
                            ["2026-11-23T10:01:00+05:30",100.25,95,99.5,101.75,0,0]]}
                """), NIFTY);
        assertEquals(List.of(new Bar(MINUTE.toEpochMilli(), new BigDecimal("100.25"), new BigDecimal("103.5"),
                new BigDecimal("99.5"), new BigDecimal("101.75"), null)), bars);
    }

    @Test
    void recoversMatchingClosedSessionAfterTheArchiveLags() throws Exception {
        var friday = SESSION.minusDays(3);
        var fridayOpen = MINUTE.minusSeconds(3 * 86_400);
        var closed = Instant.parse("2026-11-23T10:35:00Z");
        at(closed);
        when(client.enabled()).thenReturn(true);
        when(client.market(any())).thenReturn(Market.CLOSED);
        when(client.quotes(WATCHLIST)).thenReturn(JSON.readTree("""
                {"NSE_INDEX:Nifty 50":{"last_price":25349.65,"prev_close_price":25800.60,
                    "last_trade_time":"2026-11-23T16:00:00+05:30"}}
                """));
        when(client.historical(NIFTY, SESSION)).thenReturn(List.of(bar(fridayOpen, 100), bar(fridayOpen.plusSeconds(60), 103)));
        when(client.intraday(NIFTY, SESSION)).thenReturn(List.of(bar(MINUTE, 100)))
                .thenReturn(List.of(bar(MINUTE.plusSeconds(60), 103), bar(MINUTE, 101)));
        when(client.previousClose(NIFTY, friday)).thenReturn(BigDecimal.valueOf(99));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(WATCHLIST, REFRESH), stream, clock);
        try {
            market.cycle();
            assertEquals(SESSION, quote(market, NIFTY).session());
            var fallback = market.candles(NIFTY.id());
            assertEquals(friday, fallback.session());
            assertEquals(2, fallback.candles().size());
            assertEquals(BigDecimal.valueOf(99), fallback.previousClose());
            assertEquals(fridayOpen.toEpochMilli(), fallback.firstCandleStart());

            at(closed.plusSeconds(300));
            market.cycle();
            var matching = market.candles(NIFTY.id());
            assertEquals(SESSION, matching.session());
            assertEquals(2, matching.candles().size());
            assertEquals(0, new BigDecimal("25800.60").compareTo(matching.previousClose()));
            assertEquals(MINUTE.plusSeconds(60).toEpochMilli(), matching.lastCandleStart());
        } finally {
            market.stop();
        }
    }

    @Test
    void usesRealFeedMinutesWhenRestIsLateAndRestCanConfirmThem() {
        var friday = MINUTE.minus(Duration.ofDays(3));
        var cache = new UpstoxMarketState(WATCHLIST, Connection.CONNECTED);
        cache.merge(NIFTY, List.of(bar(friday, 100), bar(friday.plusSeconds(60), 101)), MINUTE, true);
        cache.merge(NIFTY, List.of(bar(MINUTE, 102)), MINUTE.plusSeconds(10), false);
        cache.merge(NIFTY, List.of(bar(MINUTE, 103)), MINUTE.plusSeconds(20), false);
        assertEquals(SESSION.minusDays(3), cache.candles(NIFTY.id()).session());

        var live = cache.merge(NIFTY, List.of(bar(MINUTE.plusSeconds(120), 104)), MINUTE.plusSeconds(125), false);
        assertEquals(SESSION, live.session());
        assertEquals(List.of(MINUTE.toEpochMilli(), MINUTE.plusSeconds(120).toEpochMilli()),
                live.candles().stream().map(UpstoxMarketState.Candle::start).toList());
        assertTrue(live.candles().stream().allMatch(UpstoxMarketState.Candle::provisional));

        cache.merge(NIFTY, List.of(bar(MINUTE, 105)), MINUTE.plusSeconds(140), true);
        var first = cache.candles(NIFTY.id()).candles().getFirst();
        assertFalse(first.provisional());
        assertEquals(BigDecimal.valueOf(105), first.close());
    }

    @Test
    void restoresLatestCompletedSessionAfterRestartWhileArchiveStillLags() throws Exception {
        var store = mock(UpstoxCandleStore.class);
        var catalog = new UpstoxWatchlist(List.of(NIFTY), REFRESH);
        when(client.enabled()).thenReturn(true);
        when(client.quotes(List.of(NIFTY))).thenReturn(JSON.createObjectNode());
        when(client.market("NSE")).thenReturn(Market.OPEN);
        when(client.intraday(NIFTY, SESSION)).thenReturn(List.of(bar(MINUTE, 102), bar(MINUTE.plusSeconds(60), 103)));
        at(MINUTE.plusSeconds(180));

        var started = new UpstoxMarkets(client, catalog, stream, clock, store);
        var captured = new AtomicReference<UpstoxMarketState.CandleSnapshot>();
        doAnswer(call -> {
            captured.set(call.getArgument(1));
            return null;
        }).when(store).save(eq(NIFTY), any());
        try {
            started.cycle();
            started.checkpointCandles();
            started.checkpointCandles();
            verify(store, times(1)).save(eq(NIFTY), any());
        } finally {
            started.stop();
        }

        var nextDay = SESSION.plusDays(1);
        var friday = MINUTE.minus(Duration.ofDays(3));
        at(Instant.parse("2026-11-23T20:23:00Z"));
        when(store.load(NIFTY, nextDay)).thenReturn(captured.get());
        when(client.market("NSE")).thenReturn(Market.CLOSED);
        when(client.historical(NIFTY, nextDay)).thenReturn(List.of(bar(friday, 100), bar(friday.plusSeconds(60), 101)));
        var restarted = new UpstoxMarkets(client, catalog, stream, clock, store);
        try {
            restarted.checkpointCandles();
            restarted.cycle();
            var current = restarted.candles(NIFTY.id());
            assertEquals(SESSION, current.session());
            assertEquals(List.of(BigDecimal.valueOf(102), BigDecimal.valueOf(103)),
                    current.candles().stream().map(UpstoxMarketState.Candle::close).toList());
            assertTrue(current.candles().stream().noneMatch(UpstoxMarketState.Candle::provisional));
            assertEquals(Market.CLOSED, quote(restarted, NIFTY).marketState());
        } finally {
            restarted.stop();
        }
    }

    @Test
    void pollsOpenDomesticQuotesWhenTheFeedHasNoFreshInstrumentPrice() throws Exception {
        var catalog = new UpstoxWatchlist(List.of(NIFTY), REFRESH);
        at(MINUTE);
        when(client.enabled()).thenReturn(true);
        when(client.market("NSE")).thenReturn(Market.OPEN);
        when(client.quotes(List.of(NIFTY))).thenReturn(JSON.createObjectNode()).thenReturn(JSON.readTree("""
                {"NSE_INDEX:Nifty 50":{"last_price":25349.65,"last_trade_time":"2026-11-23T10:01:00+05:30"}}
                """));
        var market = new UpstoxMarkets(client, catalog, stream, clock);
        try {
            market.cycle();
            assertNull(quote(market, NIFTY).value());

            at(MINUTE.plusSeconds(60));
            market.cycle();
            var quote = quote(market, NIFTY);
            assertEquals(Delivery.SNAPSHOT, quote.delivery());
            assertEquals(MINUTE.plusSeconds(60).toEpochMilli(), quote.timestamp());
            verify(client, times(2)).quotes(List.of(NIFTY));
        } finally {
            market.stop();
        }
    }

    @Test
    void selectsLatestIstSessionFromRawHistoricalRows() throws Exception {
        var data = JSON.readTree("""
                {"candles":[["2026-11-22T15:29:00+05:30",100,104,98,102,0,0],
                            ["2026-11-22T15:29:00+05:30",100,104,98,102,0,0],
                            ["2026-11-20T15:29:00+05:30",100,104,98,102,0,0],
                            ["2026-11-20T04:00:00Z",100,104,98,101,0,0],
                            ["2026-11-20T09:28:00+05:30",100,103,99,100,0,0],
                            ["2026-11-19T15:29:00+05:30",100,104,98,101,0,0]]}
                """);
        assertEquals(3, UpstoxClient.sessionBars("historical", NIFTY, data, SESSION.minusDays(1), true).size());
        assertTrue(UpstoxClient.sessionBars("intraday", NIFTY, data, SESSION, false).isEmpty());
    }

    @Test
    void refreshesGiftSnapshotsAndKeepsUsdInrOnTheSharedSocket() throws Exception {
        when(client.enabled()).thenReturn(true);
        var catalog = List.of(NIFTY, GIFT, USD);
        var seed = List.of(NIFTY, GIFT);
        var rest = JSON.readTree("""
                {"GLOBAL_INDEX:GIFT NIFTY":{"instrument_token":"GLOBAL_INDEX|SGX NIFTY","last_price":25125.5,
                  "net_change":125.5,"last_trade_time":"1795408200000","timestamp":"2026-11-23T10:00:15+05:30"}}
                """);
        when(client.quotes(seed)).thenReturn(rest);
        when(client.market(any())).thenReturn(Market.CLOSED);
        when(socket.sendBinary(any(), eq(true))).thenAnswer(invocation -> {
            ByteBuffer bytes = invocation.getArgument(0);
            subscriptions.add(java.nio.charset.StandardCharsets.UTF_8.decode(bytes).toString());
            return CompletableFuture.completedFuture(socket);
        });
        doAnswer(invocation -> {
            UpstoxSocket connection = invocation.getArgument(0);
            listener.set(connection);
            connection.onOpen(socket);
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_CLOSE, clock.instant()));
            return null;
        }).when(client).connect(any());
        at(MINUTE.plusSeconds(15));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(catalog, Duration.ofSeconds(30)), stream, clock);
        try {
            market.cycle();
            verify(client).quotes(seed);
            var ltpc = JSON.readTree(subscriptions.getLast()).at("/data/instrumentKeys");
            assertEquals(GIFT.instrumentKey(), ltpc.get(0).asText());
            assertEquals(USD.instrumentKey(), ltpc.get(1).asText());
            assertEquals(Delivery.SNAPSHOT, quote(market, GIFT).delivery());
            assertEquals(MINUTE.toEpochMilli(), quote(market, GIFT).timestamp());
            assertEquals(Market.UNKNOWN, quote(market, GIFT).marketState());
            assertNull(quote(market, USD).value());

            send(ltpc(USD, MINUTE.plusSeconds(5), 93.492));
            assertEquals(Delivery.STREAM, quote(market, USD).delivery());
            assertEquals(Market.UNKNOWN, quote(market, USD).marketState());
            assertEquals("INR", quote(market, USD).unit());
            assertEquals(180_000, quote(market, USD).freshnessMs());
            assertEquals(Delivery.SNAPSHOT, quote(market, GIFT).delivery());

            at(MINUTE.plusSeconds(44));
            market.cycle();
            verify(client, never()).quotes(List.of(GIFT));
            at(MINUTE.plusSeconds(45));
            when(client.quotes(List.of(GIFT))).thenAnswer(invocation -> {
                send(ltpc(GIFT, MINUTE.plusSeconds(20), 25143));
                return rest;
            });
            market.cycle();
            verify(client).quotes(List.of(GIFT));
            assertEquals(Delivery.STREAM, quote(market, GIFT).delivery());
            assertEquals(BigDecimal.valueOf(25143.0), quote(market, GIFT).value());
            assertEquals(MINUTE.plusSeconds(20).toEpochMilli(), quote(market, GIFT).timestamp());
            assertEquals(MINUTE.plusSeconds(5).toEpochMilli(), quote(market, USD).timestamp());

            listener.get().onClose(socket, 1006, "");
            at(MINUTE.plusSeconds(46));
            market.cycle();
            at(MINUTE.plusSeconds(48));
            market.cycle();
            verify(client, times(2)).connect(any());
            verify(client, times(2)).quotes(seed);
            send(ltpc(USD, MINUTE.plusSeconds(48), 93.5));
            assertEquals(MINUTE.plusSeconds(48).toEpochMilli(), quote(market, USD).timestamp());
            assertEquals(MINUTE.plusSeconds(20).toEpochMilli(), quote(market, GIFT).timestamp());
        } finally {
            market.stop();
        }
    }

    @Test
    void backfillsTheCompletedUsdInrSparklineAndReplacesItWithTheNextSession() throws Exception {
        when(client.enabled()).thenReturn(true);
        at(MINUTE.plusSeconds(15));
        var lastSession = LocalDate.parse("2026-11-20");
        var lastClose = Instant.parse("2026-11-20T12:00:00Z");
        when(client.intraday(USD, SESSION)).thenReturn(List.of());
        when(client.historical(USD, SESSION)).thenReturn(List.of(bar(lastClose, 93), bar(lastClose.minusSeconds(60), 92)));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(List.of(USD), REFRESH), stream, clock);
        try {
            market.cycle();
            var completed = market.candles(USD.id());
            assertEquals(lastSession, completed.session());
            assertEquals(List.of(lastClose.minusSeconds(60).toEpochMilli(), lastClose.toEpochMilli()),
                    completed.candles().stream().map(UpstoxMarketState.Candle::start).toList());
            verify(stream).publishUpstox("candles", completed);
            verify(client, never()).quotes(any());

            at(MINUTE.plusSeconds(75));
            when(client.intraday(USD, SESSION)).thenReturn(List.of(bar(MINUTE, 93), bar(MINUTE.plusSeconds(60), 94)));
            market.cycle();
            var current = market.candles(USD.id());
            assertEquals(SESSION, current.session());
            assertEquals(2, current.candles().size());
            verify(stream).publishUpstox("candles", current);
            verify(client, times(1)).historical(USD, SESSION);
        } finally {
            market.stop();
        }
    }

    @Test
    void rejectsGlobalSnapshotsWithOnlyTheRequestTimestamp() {
        var response = JSON.readTree("""
                {"GLOBAL_INDEX:SGX NIFTY":{"last_price":25125.5,"timestamp":"2026-11-23T10:01:00+05:30"}}
                """);
        assertNull(UpstoxClient.quote(response, GIFT, MINUTE));
    }

    @Test
    void refreshesPartialBatchesForIndicesWithoutTicksAndKeepsWtiOnTheFeed() throws Exception {
        var spx = new Instrument("spx", "GLOBAL_INDEX|^GSPC", "points", false, false, Duration.ofMinutes(3));
        var ftse = new Instrument("ftse", "GLOBAL_INDEX|^FTSE", "points", false, false, Duration.ofMinutes(20));
        var wti = new Instrument("wti", "GLOBAL_INDICATOR|CLUSD", "USD/bbl", false, true, Duration.ofMinutes(3), true);
        var seed = List.of(BANK, spx, ftse);
        when(client.enabled()).thenReturn(true);
        when(client.market("NSE")).thenReturn(Market.CLOSED);
        when(client.quotes(seed)).thenReturn(JSON.readTree("""
                {"GLOBAL_INDEX:unexpected-label":{"instrument_token":"GLOBAL_INDEX|^FTSE","last_price":10462.36,
                    "net_change":116.02,"last_trade_time":"1795408200000","price_quote_unit":"points"},
                 "GLOBAL_INDEX:^GSPC":{"instrument_token":"GLOBAL_INDEX|IXIX","last_price":1,
                    "last_trade_time":"1795408200000"}}
                """));
        when(client.intraday(wti, SESSION)).thenReturn(List.of(bar(MINUTE.minusSeconds(60), 101), bar(MINUTE, 102)));
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(0));
            send(marketInfo(MarketDataFeed.MarketStatus.NORMAL_CLOSE, clock.instant()));
            return null;
        }).when(client).connect(any());
        at(MINUTE.plusSeconds(15));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(List.of(BANK, spx, ftse, wti), REFRESH), stream, clock);
        try {
            market.cycle();
            verify(client).quotes(seed);
            assertNull(quote(market, spx).value());
            assertEquals(Delivery.SNAPSHOT, quote(market, ftse).delivery());
            assertEquals(new BigDecimal("10346.34"), quote(market, ftse).previousClose());
            assertEquals(Market.UNKNOWN, quote(market, ftse).marketState());
            assertEquals(2, market.candles(wti.id()).candles().size());
            send(ltpc(wti, MINUTE.plusSeconds(10), 80.19));
            send(ltpc(spx, MINUTE.plusSeconds(12), 7257.03));
            send(ltpc(ftse, MINUTE, 10462.36).toBuilder().setType(MarketDataFeed.Type.initial_feed).build());
            assertEquals(Delivery.STREAM, quote(market, wti).delivery());
            assertEquals(Delivery.SNAPSHOT, quote(market, ftse).delivery());
            assertEquals("USD/bbl", quote(market, wti).unit());

            // FTSE has REST quotes but no ticks, while S&P's feed remains fresh.
            at(MINUTE.plusSeconds(75));
            when(client.quotes(List.of(ftse))).thenReturn(JSON.createObjectNode());
            market.cycle();
            verify(client).quotes(List.of(ftse));
            assertEquals(MINUTE.toEpochMilli(), quote(market, ftse).timestamp());
            assertEquals(MINUTE.plusSeconds(10).toEpochMilli(), quote(market, wti).timestamp());
            assertEquals(MINUTE.plusSeconds(12).toEpochMilli(), quote(market, spx).timestamp());
        } finally {
            market.stop();
        }
    }

    private static UpstoxMarketState.Quote quote(UpstoxMarkets market, Instrument instrument) {
        return market.quotes().quotes().stream().filter(row -> row.id().equals(instrument.id())).findFirst().orElseThrow();
    }

    private FeedResponse ltpc(Instrument instrument, Instant sourceTime, double last) {
        return FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed).setCurrentTs(clock.instant().toEpochMilli())
                .putFeeds(instrument.instrumentKey(), MarketDataFeed.Feed.newBuilder()
                        .setLtpc(MarketDataFeed.LTPC.newBuilder().setLtp(last).setLtt(sourceTime.toEpochMilli()))
                        .build()).build();
    }

    private void at(Instant instant) {
        when(clock.instant()).thenReturn(instant);
    }

    private void send(FeedResponse message) {
        byte[] bytes = message.toByteArray();
        int half = bytes.length / 2;
        listener.get().onBinary(socket, ByteBuffer.wrap(bytes, 0, half), false);
        listener.get().onBinary(socket, ByteBuffer.wrap(bytes, half, bytes.length - half), true);
    }

    private static FeedResponse marketInfo(MarketDataFeed.MarketStatus status, Instant time) {
        return FeedResponse.newBuilder().setCurrentTs(time.toEpochMilli()).setMarketInfo(MarketDataFeed.MarketInfo
                .newBuilder().putSegmentStatus("NSE_INDEX", status).putSegmentStatus("BSE_INDEX", status)).build();
    }

    private static FeedResponse prices(Instant sourceTime, Instant observedAt, double close, boolean includeCandle) {
        var full = MarketDataFeed.IndexFullFeed.newBuilder().setLtpc(MarketDataFeed.LTPC.newBuilder()
                .setLtp(close).setLtt(sourceTime.toEpochMilli()).setCp(100));
        if (includeCandle) full.setMarketOHLC(MarketDataFeed.MarketOHLC.newBuilder()
                .addOhlc(MarketDataFeed.OHLC.newBuilder().setInterval("I1").setTs(MINUTE.toEpochMilli())
                        .setOpen(100).setHigh(110).setLow(90).setClose(close)));
        return FeedResponse.newBuilder().setType(MarketDataFeed.Type.live_feed).setCurrentTs(observedAt.toEpochMilli()).putFeeds(NIFTY.instrumentKey(),
                MarketDataFeed.Feed.newBuilder().setFullFeed(MarketDataFeed.FullFeed.newBuilder().setIndexFF(full)).build())
                .build();
    }

    private static Bar bar(Instant start, long close) {
        return new Bar(start.toEpochMilli(), BigDecimal.valueOf(100), BigDecimal.valueOf(110),
                BigDecimal.valueOf(90), BigDecimal.valueOf(close), null);
    }
}
