package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.markews.data_ingestion.marketnews.service.MarketNewsQueryService;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketFullFeed;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.MarketLevel;
import com.upstox.marketdatafeederv3udapi.rpc.proto.MarketDataFeed.Quote;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

class UpstoxStocksTest {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Instant NOW = Instant.parse("2026-11-26T05:00:00Z");
    private static final Instrument NSE = new Instrument("reliance", "NSE_EQ|INE002A01018", "INR", false, false, Duration.ofSeconds(90));
    private static final Instrument BSE = new Instrument("reliance-bse", "BSE_EQ|INE002A01018", "INR", false, false, Duration.ofSeconds(90));

    @Test
    void addsDatedNseMarketCapEvenWhenUpstoxRatiosAreUnavailable() throws Exception {
        var client = mock(UpstoxClient.class);
        when(client.cashMaster("NSE")).thenReturn(JSON.readTree("""
                [{"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INE002A01018",
                  "trading_symbol":"RELIANCE","name":"Reliance Industries"}]
                """));
        var config = new UpstoxWatchlist(List.of(NSE), Duration.ofSeconds(60));
        var history = mock(UpstoxScreenerHistory.class);
        when(history.marketCaps(org.mockito.ArgumentMatchers.any())).thenReturn(new UpstoxScreenerHistory.MarketCaps(
                LocalDate.of(2026, 11, 25), Map.of("RELIANCE", new BigDecimal("12345678000")), NOW));
        var market = mock(UpstoxMarkets.class);
        var stocks = new UpstoxStocks(client, market, new UpstoxIndices(client, market, config, history),
                config, mock(MarketNewsQueryService.class), history);
        assertThat(stocks.fundamentals("nse-reliance")).containsExactly(
                new UpstoxStocks.Metric("Market cap", "₹1,234.57 Cr", "25 Nov 2026", NOW.toEpochMilli()));
    }

    @Test
    void resolvesTheExchangeOperatorAsAConfiguredBseGroupAEquity() throws Exception {
        var operator = new Instrument("nse", "BSE_EQ|INE721I01024", "INR", false, false, Duration.ofSeconds(90),
                false, null, "National Stock Exchange of India Limited");
        var client = mock(UpstoxClient.class);
        when(client.cashMaster("NSE")).thenReturn(JSON.readTree("[]"));
        when(client.cashMaster("BSE")).thenReturn(JSON.readTree("""
                [{"segment":"BSE_EQ","instrument_type":"A","instrument_key":"BSE_EQ|INE721I01024",
                  "trading_symbol":"NSE","name":"National Stock Exchange of Ind"}]
                """));
        var market = mock(UpstoxMarkets.class);
        var stocks = new UpstoxStocks(client, market, mock(UpstoxIndices.class),
                new UpstoxWatchlist(List.of(operator), Duration.ofSeconds(60)), mock(MarketNewsQueryService.class),
                mock(UpstoxScreenerHistory.class));
        var listing = new UpstoxStocks.Listing("bse-nse", "nse", "NSE", operator.displayName(), "BSE", false,
                "SUPPORTED", false, false, "INE721I01024");
        assertThat(stocks.directory()).containsExactly(listing);
        assertThat(stocks.searchCatalog().listings()).containsExactly(listing);
        assertThat(stocks.findListing("bse-nse")).isEqualTo(listing);
        stocks.quote("bse-nse");
        org.mockito.Mockito.verify(market).stockQuote(operator);
        assertThatThrownBy(() -> stocks.findListing("nse-nse")).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void resolvesListingsAndDerivativesByExactExchangeKey() throws Exception {
        var nse = JSON.readTree("""
                [
                  {"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INE002A01018",
                   "trading_symbol":"RELIANCE","name":"Reliance Industries"},
                  {"instrument_type":"FUT","instrument_key":"NSE_FO|997","underlying_key":"NSE_EQ|INE002A01018",
                   "expiry":4102444800000},
                  {"segment":"BSE_EQ","instrument_type":"EQ","instrument_key":"BSE_EQ|INE002A01019",
                   "trading_symbol":"RELIANCE","name":"An unrelated listing"}
                ]
                """);
        var bse = JSON.readTree("""
                [{"segment":"BSE_EQ","instrument_type":"EQ","instrument_key":"BSE_EQ|INE002A01018",
                  "trading_symbol":"RELIANCE","name":"Reliance Industries"}]
                """);
        var client = mock(UpstoxClient.class);
        when(client.cashMaster("NSE")).thenReturn(nse);
        when(client.cashMaster("BSE")).thenReturn(bse);
        var stocks = new UpstoxStocks(client, mock(UpstoxMarkets.class), mock(UpstoxIndices.class),
                new UpstoxWatchlist(List.of(NSE, BSE), Duration.ofSeconds(60)), mock(MarketNewsQueryService.class),
                mock(UpstoxScreenerHistory.class));
        assertThat(stocks.directory()).extracting(UpstoxStocks.Listing::id)
                .containsExactly("bse-reliance-bse", "nse-reliance");
        assertThat(stocks.derivative("nse-reliance")).isSameAs(NSE);
        assertThat(stocks.findListing("nse-reliance").options()).isFalse();
        assertThatThrownBy(() -> stocks.derivative("bse-reliance-bse"))
                .isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        assertThatThrownBy(() -> stocks.quote("bse-reliance"))
                .isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
    }

    @Test
    void searchCatalogKeepsRosterFallbackAndMarksMissingMasterAsPartial() throws Exception {
        var derivatives = mock(UpstoxIndices.class);
        var reliance = new UpstoxIndices.Member(NSE.instrumentKey(), "RELIANCE", "Reliance Industries", "Energy");
        var constituent = new UpstoxIndices.Member("NSE_EQ|INE001A01011", "ROSTER", "Roster Company", "Energy");
        when(derivatives.stockRoster(false)).thenReturn(List.of(reliance));
        when(derivatives.stockRoster(true)).thenReturn(List.of(reliance, constituent));
        var client = mock(UpstoxClient.class);
        when(client.cashMaster("NSE")).thenThrow(new java.io.IOException("Unavailable"));
        var stocks = new UpstoxStocks(client, mock(UpstoxMarkets.class), derivatives,
                new UpstoxWatchlist(List.of(NSE), Duration.ofSeconds(60)), mock(MarketNewsQueryService.class),
                mock(UpstoxScreenerHistory.class));

        var catalog = stocks.searchCatalog();
        assertThat(catalog.partial()).isTrue();
        assertThat(catalog.listings()).extracting(UpstoxStocks.Listing::id)
                .containsExactly("nse-isin-ine001a01011", "nse-reliance");
        assertThat(catalog.listings()).allSatisfy(listing -> assertThat(stocks.findListing(listing.id())).isEqualTo(listing));
    }

    @Test
    void discoversNewEquitiesOutsideIndicesAndPreservesConfiguredIdentity() throws Exception {
        var client = mock(UpstoxClient.class);
        when(client.cashMaster("NSE")).thenReturn(JSON.readTree("""
                [
                  {"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INE002A01018",
                   "trading_symbol":"RELIANCE","name":"Reliance Industries"},
                  {"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INE001A01011",
                   "trading_symbol":"NEW","name":"New Company"},
                  {"instrument_type":"PE","instrument_key":"NSE_FO|998","underlying_key":"NSE_EQ|INE001A01011",
                   "expiry":4102444800000},
                  {"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INF001A01015",
                   "trading_symbol":"GOLDETF","name":"Gold ETF"},
                  {"segment":"NSE_EQ","instrument_type":"ST","instrument_key":"NSE_EQ|INE001A01012",
                   "trading_symbol":"SME","name":"New SME","security_type":"IPO"},
                  {"segment":"NSE_EQ","instrument_type":"EQ","instrument_key":"NSE_EQ|INF001A01013",
                   "trading_symbol":"FUND","name":"Fund"},
                  {"segment":"NSE_EQ","instrument_type":"N0","instrument_key":"NSE_EQ|INE001A01014",
                   "trading_symbol":"DEBT","name":"Bond"}
                ]
                """));
        var indices = mock(UpstoxIndices.class);
        var reliance = new UpstoxIndices.Member(NSE.instrumentKey(), "RELIANCE", "Reliance Industries", "Energy");
        when(indices.stockRoster(false)).thenReturn(List.of(reliance));
        when(indices.stockRoster(true)).thenReturn(List.of(reliance));
        var market = mock(UpstoxMarkets.class);
        var stocks = new UpstoxStocks(client, market, indices,
                new UpstoxWatchlist(List.of(NSE), Duration.ofSeconds(60)), mock(MarketNewsQueryService.class),
                mock(UpstoxScreenerHistory.class));

        var catalog = stocks.searchCatalog();
        assertThat(catalog.partial()).isFalse();
        assertThat(catalog.listings()).extracting(UpstoxStocks.Listing::id)
                .containsExactly("nse-isin-ine001a01011", "nse-isin-ine001a01012", "nse-isin-inf001a01015", "nse-reliance");
        assertThat(stocks.findListing("nse-reliance").isin()).isEqualTo(NSE.instrumentKey().substring(7));
        assertThat(stocks.findListing("nse-isin-ine001a01011").isin()).isEqualTo("INE001A01011");
        assertThat(stocks.findListing("nse-isin-ine001a01011").options()).isTrue();
        assertThat(stocks.derivative("nse-isin-ine001a01011").instrumentKey()).isEqualTo("NSE_EQ|INE001A01011");
        assertThat(stocks.findListing("nse-isin-inf001a01015").etf()).isTrue();
        assertThatThrownBy(() -> stocks.derivative("nse-isin-inf001a01015")).isInstanceOf(ResponseStatusException.class);
        assertThat(catalog.listings()).allSatisfy(listing -> assertThat(stocks.findListing(listing.id())).isEqualTo(listing));
        var directory = stocks.screenDirectory();
        assertThat(directory.all()).noneMatch(row -> row.listing().etf());
        assertThat(directory.nifty50()).containsExactly(NSE.instrumentKey());
        assertThat(directory.nifty500()).containsExactly(NSE.instrumentKey());
        assertThat(directory.all().getLast().sector()).isEqualTo("Energy");
        stocks.quote("nse-isin-ine001a01011");
        org.mockito.Mockito.verify(market).refreshStockQuote(new Instrument("isin-ine001a01011",
                "NSE_EQ|INE001A01011", "INR", false, false, Duration.ofSeconds(90)));
        org.mockito.Mockito.verify(client).cashMaster("NSE");
        assertThatThrownBy(() -> stocks.findListing("nse-isin-ine002a01018"))
                .isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
    }

    @Test
    void usesBookTimeIndependentlyAndDoesNotCarrySessionStatsAcrossDates() {
        var row = JSON.readTree("""
                {"ohlc":{"open":1359.80,"low":1357,"high":1394.20,"ts":"2026-11-25T00:00:00+05:30"},
                 "last_trade_time":"2026-11-26T10:20:00+05:30",
                 "timestamp":"2026-11-26T10:30:09+05:30","year_low":1152.2,"year_high":1611.8,"volume":18781717,
                 "depth":{"buy":[{"price":1373.9,"quantity":10},{"price":0,"quantity":0}],
                          "sell":[{"price":1374,"quantity":20}]}}
                """);
        var snapshot = UpstoxStocks.parseCash(row, NOW);
        assertThat(snapshot.stats().open()).isNull();
        assertThat(snapshot.stats().volume()).isNull();
        assertThat(snapshot.stats().yearLow()).isEqualByComparingTo("1152.2");
        assertThat(snapshot.book().timestamp()).isEqualTo(NOW.plusSeconds(9).toEpochMilli());
        assertThat(snapshot.book().bids()).hasSize(1);
        assertThat(snapshot.book().asks()).hasSize(1);
    }

    @Test
    void normalizesAtMostFiveStreamLevelsAndKeepsOneSidedBooks() {
        var levels = MarketLevel.newBuilder();
        for (int i = 0; i < 6; i++) {
            levels.addBidAskQuote(Quote.newBuilder().setBidP(1380 - i).setBidQ(500));
        }
        var feed = MarketFullFeed.newBuilder().setMarketLevel(levels).build();
        var book = UpstoxStocks.streamBook(NSE, feed, NOW, true);
        assertThat(book.bids()).hasSize(5);
        assertThat(book.asks()).isEmpty();
        assertThat(book.live()).isTrue();
        assertThat(book.timestamp()).isEqualTo(NOW.toEpochMilli());
    }

    @Test
    void matchesQuarterlyPeriodsAndPreservesLossesOnOneReportingBasis() {
        var data = JSON.readTree("""
                {"type":"consolidated","time_period":"quarterly","units_in":"crore","income_statement":[
                  {"category":"revenue","history":[{"period":"Mar 2026","value":210000},{"period":"Dec 2025","value":200000}]},
                  {"category":"net_profit","history":[{"period":"Dec 2025","value":-6500},{"period":"Sep 2025","value":5200}]}
                ]}
                """);
        var matched = UpstoxStocks.parseQuarters(data);
        assertThat(matched).hasSize(1);
        assertThat(matched.getFirst().periodEnd()).isEqualTo(LocalDate.of(2025, 12, 31));
        assertThat(matched.getFirst().netProfit()).isEqualByComparingTo("-6500");
        assertThat(UpstoxStocks.parseQuarters(JSON.readTree("""
                {"type":"standalone","time_period":"quarterly","units_in":"crore"}
                """))).isEmpty();
    }
}
