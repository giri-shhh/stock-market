package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxMarketState.IST;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMcxContracts.SessionWindow;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.LTPC;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketFullFeed;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketOHLC;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.OHLC;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.json.JsonMapper;

class UpstoxMcxFuturesTest {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final LocalDate TODAY = LocalDate.parse("2026-12-08");
    private static final Instant OPEN = TODAY.atTime(9, 0).atZone(IST).toInstant();
    private static final Instant NOW = OPEN.plusSeconds(120);

    @Test
    void preservesExactFamiliesAndTheProviderTickIncrement() throws Exception {
        var gold = row("GOLD", "GOLD FUT 05 FEB 27", 1, 100, 1);
        var mini = row("GOLD", "GOLDM FUT 05 FEB 27", 1, 100, 2);
        var crude = row("CRUDEOIL", "CRUDEOIL FUT 05 FEB 27", 100, 100, 3);
        var naturalGas = row("NATURALGAS", "NATURALGAS FUT 05 FEB 27", 1250, 10, 4);
        var zinc = row("ZINC", "ZINC FUT 05 FEB 27", 5, 5, 5);
        var aluminium = row("ALUMINIUM", "ALUMINIUM FUT 05 FEB 27", 5, 5, 6);
        var instruments = UpstoxMcxContracts.parse(JSON.readTree("[" + String.join(",", gold, mini, crude,
                naturalGas, zinc, aluminium) + "]"));
        assertEquals(List.of("gold", "crude-oil", "natural-gas", "zinc", "aluminium"),
                instruments.stream().map(Instrument::id).toList());
        assertEquals("INR/MMBtu", instruments.get(2).unit());
        assertEquals(new BigDecimal("0.05"), instruments.getLast().contract().tickSize());
    }

    @Test
    void usesTheFullQuoteReferenceAndExposesZeroVolumeWithoutInventingOpenInterest() throws Exception {
        var instrument = contract(1);
        var data = JSON.readTree("""
                {"GOLD":{"instrument_token":"MCX_FO|1","last_trade_time":"%d","last_price":104,
                  "net_change":4,"volume":0}}
                """.formatted(NOW.toEpochMilli()));
        var quote = UpstoxMcxFutures.snapshot(data, instrument, NOW, Market.OPEN);
        assertEquals(new BigDecimal("100"), quote.previousClose());
        assertEquals(new BigDecimal("4"), quote.changePercent());
        assertEquals(0L, quote.volume());
        assertNull(quote.openInterest());
        assertNull(UpstoxMcxFutures.snapshot(data, contract(2), NOW, Market.OPEN));
    }

    @Test
    void liveBarsAndQuotesFollowOnlyTheSubscribedInstrumentAndStopDuringAClosure() throws Exception {
        var stream = mock(BitcoinMarketStreamService.class);
        var release = ArgumentCaptor.forClass(Runnable.class);
        when(stream.subscribeUpstoxStock(anyString(), any(), release.capture())).thenReturn(new SseEmitter());
        var futures = new UpstoxMcxFutures(stream);
        var first = contract(1);
        var other = contract(2);
        futures.subscribe(first);
        assertEquals(Set.of(first.instrumentKey()), futures.flush(NOW, Market.OPEN, true, List.of(first, other)));
        var bar = OHLC.newBuilder().setInterval("I1").setTs(NOW.toEpochMilli())
                .setOpen(101).setHigh(104).setLow(101).setClose(103).setVol(12);
        var feed = MarketFullFeed.newBuilder().setLtpc(LTPC.newBuilder().setLtp(103).setLtt(NOW.toEpochMilli()).setCp(100))
                .setVtt(54).setOi(805).setMarketOHLC(MarketOHLC.newBuilder().addOhlc(bar)).build();
        var windows = List.of(new SessionWindow(OPEN, OPEN.plusSeconds(3600)));
        futures.tick(other.instrumentKey(), feed, NOW, NOW, Market.OPEN, windows);
        futures.tick(first.instrumentKey(), feed, NOW, NOW, Market.OPEN, windows);
        futures.flush(NOW.plusMillis(180), Market.OPEN, true, List.of(first, other));
        var updates = ArgumentCaptor.forClass(UpstoxMcxFutures.Update.class);
        verify(stream, times(2)).publishUpstoxStock(eq("mcx:" + first.cacheKey()), eq("mcx-update"), updates.capture());
        var update = updates.getValue();
        assertEquals(first.instrumentKey(), update.instrumentKey());
        assertEquals(first.contract().expiry(), update.expiry());
        assertEquals(54L, update.quote().volume());
        assertEquals(805, update.quote().openInterest().intValueExact());
        assertEquals(103, update.minute().getFirst().close().intValueExact());
        assertTrue(futures.flush(NOW.plusSeconds(1), Market.CLOSED, true, List.of(first, other)).isEmpty());
        release.getValue().run();
        assertTrue(futures.flush(NOW.plusSeconds(2), Market.OPEN, true, List.of(first, other)).isEmpty());
    }

    private static Instrument contract(int token) throws Exception {
        return UpstoxMcxContracts.parse(JSON.readTree("[" + row("GOLD", "GOLD FUT 05 FEB 27", 1, 100, token) + "]")).getFirst();
    }

    private static String row(String product, String symbol, int lot, int tick, int token) {
        return """
                {"exchange":"MCX","segment":"MCX_FO","instrument_type":"FUT","underlying_type":"COM",
                 "underlying_symbol":"%s","instrument_key":"MCX_FO|%d","trading_symbol":"%s","expiry":%d,
                 "lot_size":%d,"tick_size":%d}
                """.formatted(product, token, symbol, LocalDate.parse("2027-02-05").atStartOfDay(IST).toInstant().toEpochMilli(), lot, tick);
    }
}
