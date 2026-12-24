package com.markews.data_ingestion.twelvedata;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class TwelveDataMarketsTest {
    private final ObjectMapper json = new ObjectMapper();
    private final TwelveDataClient client = mock(TwelveDataClient.class);

    @Test
    void partialBatchPreservesLastQuoteAndKeepsUnmappedIndicesUnavailable() {
        var markets = new TwelveDataMarkets(client, "", "", 20, 0, 60);
        when(client.enabled()).thenReturn(true);
        when(client.quotes(anyList())).thenReturn(json.readTree("""
                {"BRK.B:NYSE":{"symbol":"BRK.B","exchange":"NYSE","currency":"USD","name":"Berkshire Hathaway",
                              "last_quote_at":1763744400,"close":"508.25","percent_change":"1.23","is_market_open":true},
                 "JPM:NYSE":{"status":"error","code":404}}
                """), json.readTree("""
                {"BRK.B:NYSE":{"status":"error","code":429}}
                """));

        Instant now = Instant.now();
        markets.refreshQuotes(now);
        verify(client).quotes(List.of("AAPL:NASDAQ", "MSFT:NASDAQ", "AMZN:NASDAQ", "GOOGL:NASDAQ", "TSLA:NASDAQ",
                "NVDA:NASDAQ", "META:NASDAQ", "BRK.B:NYSE", "JPM:NYSE"));
        assertThat(row(markets, "brk-b").quote().value()).isEqualByComparingTo("508.25");
        assertThat(row(markets, "jpm").status()).isEqualTo("Unavailable");
        assertThat(row(markets, "gift-nifty").quote()).isNull();

        markets.refreshQuotes(now.plusSeconds(60));
        assertThat(row(markets, "brk-b").status()).isEqualTo("Stale");
        assertThat(row(markets, "brk-b").quote().timestamp()).isEqualTo(Instant.ofEpochSecond(1763744400));
    }

    @Test
    void historyUsesLatestExchangeLocalSessionAndCachesResults() {
        var markets = new TwelveDataMarkets(client, "nikkei-225=N225::15", "", 20, 0, 60);
        when(client.enabled()).thenReturn(true);
        when(client.history("N225", "", "5min", 288)).thenReturn(json.readTree("""
                {"meta":{"exchange_timezone":"Asia/Tokyo"},"values":[
                  {"datetime":"2026-11-20 00:05:00","close":"2"},
                  {"datetime":"2026-11-20 00:00:00","close":"1"},
                  {"datetime":"2026-11-19 06:00:00","close":"3"}]}
                """));

        var first = markets.history("nikkei-225", TwelveDataMarkets.Range.DAY);
        assertThat(first).extracting(TwelveDataMarkets.Point::timestamp)
                .containsExactly(Instant.parse("2026-11-20T00:00:00Z"), Instant.parse("2026-11-20T00:05:00Z"));
        assertThat(markets.history("nikkei-225", TwelveDataMarkets.Range.DAY)).isEqualTo(first);
        verify(client).history("N225", "", "5min", 288);
    }

    @Test
    void basicPlanSpreadsInitialQuotesOverTwoMinutesAndReusesTheCache() {
        var markets = new TwelveDataMarkets(client, "", "", 8, 800, 900);
        when(client.enabled()).thenReturn(true);
        when(client.quotes(anyList())).thenAnswer(invocation -> {
            var payload = json.createObjectNode();
            for (String ticker : invocation.<List<String>>getArgument(0)) {
                String[] parts = ticker.split(":");
                payload.putObject(ticker).put("symbol", parts[0]).put("exchange", parts[1]).put("currency", "USD")
                        .put("timestamp", 1763744400).put("close", "200").put("percent_change", "1.0");
            }
            return payload;
        });
        Instant now = Instant.parse("2026-11-22T18:00:00Z");
        markets.refreshQuotes(now);
        verify(client).quotes(List.of("AAPL:NASDAQ", "MSFT:NASDAQ", "AMZN:NASDAQ", "GOOGL:NASDAQ", "TSLA:NASDAQ",
                "NVDA:NASDAQ", "META:NASDAQ"));
        markets.refreshQuotes(now.plusSeconds(60));
        verify(client).quotes(List.of("BRK.B:NYSE", "JPM:NYSE"));
        assertThat(markets.snapshot().rows()).filteredOn(row -> row.group().equals("us-stocks"))
                .allSatisfy(row -> assertThat(row.quote()).isNotNull());
        markets.refreshQuotes(now.plusSeconds(120));
        verify(client, times(2)).quotes(anyList());
    }

    @Test
    void forexQuotesKeepProviderFieldsAndStayOutOfTheEquitiesWatchlist() {
        var markets = new TwelveDataMarkets(client, "", "USD/JPY,EUR/USD", 20, 0, 60);
        when(client.enabled()).thenReturn(true);
        markets.forex();
        when(client.quotes(anyList())).thenReturn(json.readTree("""
                {"USD/JPY":{"symbol":"USD/JPY","exchange":"Forex","datetime":"2026-11-21",
                            "timestamp":1795204800,"last_quote_at":1795220000,"close":"149.126",
                            "percent_change":"-0.42","bid":"149.11","low":"148.13","high":"150.13"},
                 "EUR/USD":{"symbol":"USD/EUR","close":"0.90","timestamp":1795220000}}
                """));
        markets.refreshQuotes(Instant.now());
        assertThat(markets.snapshot().rows()).noneMatch(row -> row.group().equals("forex"));
        var pair = markets.forex().getFirst();
        assertThat(pair.id()).isEqualTo("usd-jpy");
        assertThat(pair.instrumentId()).isEqualTo("USD/JPY");
        assertThat(pair.base()).isEqualTo("USD");
        assertThat(pair.currency()).isEqualTo("JPY");
        assertThat(pair.precision()).isEqualTo(2);
        assertThat(pair.quote().timestamp()).isEqualTo(Instant.ofEpochSecond(1795220000));
        assertThat(pair.quote().changePercent()).isEqualByComparingTo("-0.42");
        assertThat(pair.quote().bid()).isEqualByComparingTo("149.11");
        assertThat(pair.quote().ask()).isNull();
        assertThat(pair.quote().low()).isEqualByComparingTo("148.13");
        assertThat(pair.quote().high()).isEqualByComparingTo("150.13");
        assertThat(markets.forex().getLast().quote()).isNull();
    }

    @Test
    void forexHistoryKeepsTheProvidersDateAndGapsAndRejectsIncompleteOrWrongPairBars() {
        var payload = json.readTree("""
                {"meta":{"symbol":"EUR/USD","interval":"1day","type":"Physical Currency"},"values":[
                  {"datetime":"2026-12-07","open":"1.2","high":"1.25","low":"1.1","close":"1.22"},
                  {"datetime":"2026-12-06","close":"1.2"},
                  {"datetime":"2026-12-04","open":"1.18","high":"1.23","low":"1.16","close":"1.2","volume":"20"}]}
                """);
        var quote = new TwelveDataMarkets.FxQuote(null, null, java.time.LocalDate.parse("2026-12-07"),
                Instant.parse("2026-12-06T20:00:00Z"), null, null, null, null, null);
        var bars = TwelveDataMarkets.parseForexBars(payload, "EUR/USD", TwelveDataMarkets.FxInterval.D1, quote);
        assertThat(bars).extracting(TwelveDataMarkets.FxBar::start)
                .containsExactly(Instant.parse("2026-12-03T20:00:00Z"), Instant.parse("2026-12-06T20:00:00Z"));
        assertThat(bars.getFirst().volume()).isEqualByComparingTo("20");
        assertThat(bars.getLast().volume()).isNull();
        assertThat(TwelveDataMarkets.parseForexBars(payload, "USD/EUR", TwelveDataMarkets.FxInterval.D1, quote)).isEmpty();
    }

    private static TwelveDataMarkets.Row row(TwelveDataMarkets markets, String id) {
        return markets.snapshot().rows().stream().filter(row -> row.id().equals(id)).findFirst().orElseThrow();
    }
}
