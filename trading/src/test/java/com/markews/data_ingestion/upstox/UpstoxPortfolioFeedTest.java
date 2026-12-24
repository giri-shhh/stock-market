package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class UpstoxPortfolioFeedTest {
    @Test
    void pricesEquitiesOutsideTheWatchlistInBatchesAndCachesMissingListings() throws Exception {
        String nseIsin = "INE002A01018";
        String bseIsin = "INE155A01022";
        String missingIsin = "INE000X01010";
        var now = Instant.now();
        var json = new JsonMapper();
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        when(market.quotes()).thenReturn(new UpstoxMarketState.QuoteSnapshot(0, null, 90_000, List.of()));
        when(market.requestsAllowed()).thenReturn(true);
        when(client.enabled()).thenReturn(true);
        when(client.quotes(anyList())).thenAnswer(call -> {
            List<UpstoxWatchlist.Instrument> instruments = call.getArgument(0);
            if (instruments.getFirst().segment().equals("NSE_EQ")) {
                assertThat(instruments).extracting(UpstoxWatchlist.Instrument::instrumentKey)
                        .containsExactlyInAnyOrder("NSE_EQ|" + nseIsin, "NSE_EQ|" + bseIsin, "NSE_EQ|" + missingIsin);
                return json.readTree("""
                        {"NSE_EQ:RELIANCE":{"instrument_token":"NSE_EQ|%s","last_price":102.5,
                         "prev_close_price":100,"last_trade_time":"%d"}}
                        """.formatted(nseIsin, now.toEpochMilli()));
            }
            assertThat(instruments).extracting(UpstoxWatchlist.Instrument::instrumentKey)
                    .containsExactlyInAnyOrder("BSE_EQ|" + bseIsin, "BSE_EQ|" + missingIsin);
            return json.readTree("""
                    {"BSE_EQ:BSEONLY":{"instrument_token":"BSE_EQ|%s","last_price":51.5,"last_trade_time":"%d"},
                     "BSE_EQ:UNRELATED":{"instrument_token":"BSE_EQ|INE765G01017","last_price":900,"last_trade_time":"%d"}}
                    """.formatted(bseIsin, now.toEpochMilli(), now.toEpochMilli()));
        });
        var feed = new UpstoxPortfolioFeed(client, market);
        var requested = Set.of(nseIsin, bseIsin, missingIsin);
        var marks = feed.equityMarks(requested);
        assertThat(marks).containsOnlyKeys(nseIsin, bseIsin);
        assertThat(marks.get(nseIsin).quote().value()).isEqualByComparingTo("102.5");
        assertThat(marks.get(nseIsin).previousClose()).isEqualByComparingTo("100");
        assertThat(marks.get(bseIsin).quote().source()).isEqualTo("Upstox BSE quote");
        assertThat(marks.get(bseIsin).quote().at()).isEqualTo(Instant.ofEpochMilli(now.toEpochMilli()));
        assertThat(feed.equityMarks(requested)).isEqualTo(marks);
        verify(client, times(2)).quotes(anyList());
    }

    @Test
    void matchesCompactDerivativeSymbolsByContractMetadata() {
        var json = new JsonMapper();
        var monthly = json.readTree("""
                {"trading_symbol":"BANKINDIA 96 CE 31 JUL 25","underlying_symbol":"BANKINDIA",
                 "instrument_type":"CE","strike_price":96.0,"expiry":%d,"weekly":false}
                """.formatted(Instant.parse("2025-07-31T00:00:00Z").toEpochMilli()));
        var weekly = json.readTree("""
                {"trading_symbol":"NIFTY 25100 CE 14 OCT 25","underlying_symbol":"NIFTY",
                 "instrument_type":"CE","strike_price":25100,"expiry":%d,"weekly":true}
                """.formatted(Instant.parse("2025-10-14T00:00:00Z").toEpochMilli()));
        assertThat(UpstoxPortfolioFeed.derivativeSymbolMatches(monthly, "BANKINDIA25JUL96CE")).isTrue();
        assertThat(UpstoxPortfolioFeed.derivativeSymbolMatches(monthly, "BANKINDIA25JUL96PE")).isFalse();
        assertThat(UpstoxPortfolioFeed.derivativeSymbolMatches(weekly, "NIFTY25O1425100CE")).isTrue();
        assertThat(UpstoxPortfolioFeed.derivativeSymbolMatches(weekly, "NIFTY25O2125100CE")).isFalse();
    }
}
