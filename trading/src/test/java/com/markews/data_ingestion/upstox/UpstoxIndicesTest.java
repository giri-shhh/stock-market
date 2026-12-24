package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;

class UpstoxIndicesTest {
    private static final String NIFTY = "NSE_INDEX|Nifty 50";
    private static final LocalDate EXPIRY = LocalDate.parse("2026-12-01");
    private final JsonMapper mapper = JsonMapper.builder().build();

    @Test
    void pagesIndexCandlesBeforeTheFirstVisibleIstSessionWithoutChangingTheLatestSession() throws Exception {
        var index = instrument("nifty-next-50", "NSE_INDEX|Nifty Next 50", false);
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var indices = new UpstoxIndices(client, market,
                new UpstoxWatchlist(List.of(index), Duration.ofSeconds(60)), mock(UpstoxScreenerHistory.class));
        var mvc = MockMvcBuilders.standaloneSetup(new UpstoxIndexController(indices)).build();
        when(client.enabled()).thenReturn(true);
        when(market.requestsAllowed()).thenReturn(true);
        var before = LocalDate.of(2025, 12, 5);
        var midnight = Instant.parse("2025-12-04T18:30:00Z").toEpochMilli();
        var current = indexBar(midnight);
        var previous = indexBar(midnight - 86_400_000L);
        var older = indexBar(midnight - 172_800_000L);
        when(client.intraday(eq(index), any())).thenReturn(List.of(current));
        when(client.previousMinutes(index, before)).thenReturn(List.of(previous, older, previous, current));
        when(client.indexDaily(index, before.minusDays(1))).thenReturn(List.of(previous, older, current));
        var base = "/api/v1/market/upstox/indices/nifty-next-50/";
        for (var route : List.of("minute", "daily", "minute")) {
            mvc.perform(get(base + route).param("before", before.toString())).andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(2))
                    .andExpect(jsonPath("$[0].start").value(older.start()))
                    .andExpect(jsonPath("$[1].start").value(previous.start()));
        }
        verify(client).previousMinutes(index, before);
        mvc.perform(get(base + "minute")).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].start").value(current.start()));
        mvc.perform(get(base + "daily").param("before", "2999-12-05")).andExpect(status().isBadRequest());
    }

    private static UpstoxMarketState.Bar indexBar(long start) {
        return new UpstoxMarketState.Bar(start, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, null);
    }

    @Test
    void readsOnlyTheSelectedOptionAndReportsExpiredHistoryEntitlement() throws Exception {
        var underlying = instrument("nifty-50", NIFTY, true);
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var indices = new UpstoxIndices(client, market,
                new UpstoxWatchlist(List.of(underlying), Duration.ofSeconds(60)), mock(UpstoxScreenerHistory.class));
        when(client.enabled()).thenReturn(true);
        when(market.requestsAllowed()).thenReturn(true);
        var now = Instant.now();
        var today = UpstoxMarketState.sessionDate(now);
        var active = today.plusDays(7);
        var from = today.minusDays(7);
        var key = "NSE_FO|1234";
        when(client.optionContracts(underlying)).thenReturn(mapper.readTree("""
                [{"instrument_key":"NSE_FO|1234","trading_symbol":"NIFTY CE","instrument_type":"CE",
                  "expiry":"%s","strike_price":26000,"underlying_key":"NSE_INDEX|Nifty 50"}]
                """.formatted(active)));
        var first = new UpstoxMarketState.Bar(now.minusSeconds(60).toEpochMilli(),
                BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, BigDecimal.TEN, 20L);
        when(client.optionMinutes(eq(underlying), any(), eq(active), eq(from), eq(today), eq(false)))
                .thenReturn(List.of(first, first));
        assertThat(indices.optionHistory("nifty-50", key, active, from, today).candles()).containsExactly(first);
        assertThatThrownBy(() -> indices.optionHistory("nifty-50", "NSE_FO|9999", active, from, today))
                .hasMessageContaining("404");

        var expired = today.minusDays(2);
        when(client.optionMinutes(eq(underlying), any(), eq(expired), eq(from), eq(expired), eq(true)))
                .thenThrow(new UpstoxClient.ProviderResponse(403, 0, "UDAPI1149"));
        assertThat(indices.optionHistory("nifty-50", key, expired, from, expired).status()).isEqualTo("PLUS_REQUIRED");
    }

    @Test
    void directoryUsesConfiguredIndicesAndRejectsUnsupportedDerivativeRoutes() throws Exception {
        var list = List.of(instrument("nifty-50", NIFTY, true),
                instrument("bank-nifty", "NSE_INDEX|Nifty Bank", false),
                instrument("gift-nifty", "GLOBAL_INDEX|SGX NIFTY", false),
                instrument("spx", "GLOBAL_INDEX|^GSPC", false), instrument("wti", "GLOBAL_INDICATOR|CLUSD", false));
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var indices = new UpstoxIndices(client, market,
                new UpstoxWatchlist(list, Duration.ofSeconds(60)), mock(UpstoxScreenerHistory.class));
        var mvc = MockMvcBuilders.standaloneSetup(new UpstoxIndexController(indices)).build();
        var base = "/api/v1/market/upstox/indices";
        mvc.perform(get(base)).andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[0].sharedCandles").value(true))
                .andExpect(jsonPath("$[1].insights.constituents").value(true))
                .andExpect(jsonPath("$[1].insights.futuresDepth").value(true))
                .andExpect(jsonPath("$[2].insights.constituents").value(false))
                .andExpect(jsonPath("$[1].tabs[3]").value("options"))
                .andExpect(jsonPath("$[2].tabs.length()").value(3));
        mvc.perform(get(base + "/spx/chain").param("expiry", EXPIRY.toString())).andExpect(status().isNotFound());
        mvc.perform(get(base + "/nifty-50/chain").param("expiry", "other")).andExpect(status().isBadRequest());
        mvc.perform(get(base + "/nifty-50/chain")).andExpect(status().isServiceUnavailable());
        mvc.perform(get(base + "/gift-nifty/expiries")).andExpect(status().isNotFound());
        mvc.perform(get(base + "/unknown/daily")).andExpect(status().isNotFound());
        when(client.enabled()).thenReturn(true);
        when(market.requestsAllowed()).thenReturn(true);
        when(client.optionContracts(list.get(1))).thenReturn(mapper.createArrayNode());
        mvc.perform(get(base + "/bank-nifty/expiries")).andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
        verify(client).optionContracts(list.get(1));
    }

    @Test
    void validatesOptionSelectionAndKeepsZeroOiDistinctFromMissingData() throws Exception {
        var contracts = UpstoxIndices.parseContracts(mapper.readTree("""
                [
                  {"instrument_key":"NSE_FO|101","underlying_key":"NSE_INDEX|Nifty 50","instrument_type":"CE",
                   "expiry":"2026-12-01","strike_price":25800,"trading_symbol":"NIFTY 25800 CE"},
                  {"instrument_key":"NSE_FO|102","underlying_key":"NSE_INDEX|Nifty 50","instrument_type":"PE",
                   "expiry":"2026-12-01","strike_price":25800,"trading_symbol":"NIFTY 25800 PE"},
                  {"instrument_key":"NSE_FO|103","underlying_key":"NSE_INDEX|Nifty Bank","instrument_type":"CE",
                   "expiry":"2026-12-01","strike_price":25800,"trading_symbol":"BANKNIFTY 25800 CE"}
                ]
                """), NIFTY, false, EXPIRY);
        var data = mapper.readTree("""
                [
                  {"underlying_key":"NSE_INDEX|Nifty 50","expiry":"2026-12-08","strike_price":25800,
                   "call_options":{"instrument_key":"NSE_FO|101","market_data":{"oi":300},"option_greeks":{"rho":7}}},
                  {"underlying_key":"NSE_INDEX|Nifty 50","expiry":"2026-12-01","strike_price":25800,
                   "underlying_spot_price":25809,"call_options":{"instrument_key":"NSE_FO|101","market_data":{"oi":0,"prev_oi":150}},
                   "put_options":{"instrument_key":"NSE_FO|102","market_data":{"ltp":7.5,"prev_oi":-1},
                                  "option_greeks":{"delta":-0.2,"rho":-0.03125}}}
                ]
                """);
        var snapshot = UpstoxOptionChains.normalize(new UpstoxClient.OptionChainResponse(data, null),
                NIFTY, EXPIRY, contracts, Instant.parse("2026-11-25T09:30:00Z")).chain();
        assertThat(snapshot.coverage()).isEqualTo(new UpstoxOptionChains.Coverage(1, 1, 1, 1, 1, 0));
        assertThat(snapshot.strikes()).hasSize(1);
        assertThat(snapshot.asOf()).isNull();
        var strike = snapshot.strikes().getFirst();
        assertThat(strike.call().oi()).isZero();
        assertThat(strike.call().prevOi()).isEqualByComparingTo("150");
        assertThat(strike.call().rho()).isNull();
        assertThat(strike.put().oi()).isNull();
        assertThat(strike.put().prevOi()).isNull();
        assertThat(strike.put().delta()).isEqualByComparingTo("-0.2");
        assertThat(strike.put().rho()).isEqualByComparingTo("-0.03125");
    }

    @Test
    void matchesFutureMasterByUnderlyingAndUsesLastTradeForBasisTimestamp() throws Exception {
        var contracts = UpstoxIndices.parseContracts(mapper.readTree("""
                [
                  {"instrument_key":"NSE_FO|123","underlying_key":"NSE_INDEX|Nifty 50","instrument_type":"FUT",
                   "expiry":1798568999000,"strike_price":0,"trading_symbol":"NIFTY FUT 29 DEC 26"},
                  {"instrument_key":"NSE_FO|124","underlying_key":"NSE_INDEX|Nifty Bank","instrument_type":"FUT",
                   "expiry":1798568999000,"strike_price":0,"trading_symbol":"BANKNIFTY FUT 29 DEC 26"}
                ]
                """), NIFTY, true, EXPIRY);
        assertThat(contracts).hasSize(1);
        var snapshot = UpstoxIndices.parseFuture(contracts.getFirst(), mapper.readTree("""
                {"NSE_FO:NIFTY FUT 29 DEC 26":{"instrument_token":"NSE_FO|123","last_price":25937,
                  "prev_close_price":25504.7,"oi":145612,"last_trade_time":"2026-11-25T15:29:59+05:30",
                  "timestamp":"2026-11-25T16:25:00+05:30"}}
                """), Instant.parse("2026-11-25T11:00:00Z"));
        assertThat(snapshot.timestamp()).isEqualTo(Instant.parse("2026-11-25T09:59:59Z").toEpochMilli());
        assertThat(snapshot.change()).isEqualByComparingTo("432.3");
        assertThat(snapshot.oi()).isEqualByComparingTo("145612");
    }

    @Test
    void resolvesSensexByBseCodeAndRestrictsFuturesToTheCorrectExchange() throws Exception {
        var rows = mapper.createArrayNode();
        var master = mapper.createArrayNode();
        for (int i = 0; i < 30; i++) {
            rows.addObject().put("index_Code", 16).put("SCRIP_CODE", String.valueOf(500000 + i));
            master.addObject().put("segment", "BSE_EQ").put("exchange_token", 500000 + i)
                    .put("instrument_key", "BSE_EQ|IN%010d".formatted(i)).put("trading_symbol", "TEST" + i);
        }
        var members = UpstoxIndices.sensexMembers(rows, master);
        assertThat(members).hasSize(30);
        assertThat(members.getFirst().key()).isEqualTo("BSE_EQ|IN0000000000");
        master.remove(0);
        assertThatThrownBy(() -> UpstoxIndices.sensexMembers(rows, master)).isInstanceOf(IOException.class);
        var contracts = mapper.createArrayNode();
        for (var key : List.of("NSE_FO|12", "BSE_FO|13")) {
            contracts.addObject().put("underlying_key", "BSE_INDEX|SENSEX").put("instrument_key", key)
                    .put("expiry", EXPIRY.toString()).put("instrument_type", "FUT").put("trading_symbol", "SENSEX FUT");
        }
        assertThat(UpstoxIndices.parseContracts(contracts, "BSE_INDEX|SENSEX", true, EXPIRY))
                .extracting(UpstoxIndices.Contract::key).containsExactly("BSE_FO|13");
        assertThat(UpstoxIndices.parseContracts(contracts, NIFTY, true, EXPIRY)).isEmpty();
    }

    @Test
    void parsesOfficialRosterAndRejectsIncompleteMembership() throws Exception {
        var header = "Company Name,Industry,Symbol,Series,ISIN Code\n";
        var csv = new StringBuilder(rosterCsv());
        assertThat(UpstoxIndices.parseRoster(csv.toString())).hasSize(50)
                .allMatch(member -> member.name().equals("Test, Company") && member.sector().equals("Financial Services"));
        csv.append("New Listing,Financial Services,NEW,BE,IN0000000050\n");
        assertThat(UpstoxIndices.parseRoster(csv.toString())).hasSize(51);
        assertThatThrownBy(() -> UpstoxIndices.parseRoster(header))
                .isInstanceOf(IOException.class).hasMessage("Incomplete Nifty 50 roster");
    }

    @Test
    void servesTheRosterAndOneBatchOfCachedDailyClosesByInstrument() throws Exception {
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var history = mock(UpstoxScreenerHistory.class);
        when(client.niftyConstituents()).thenReturn(rosterCsv());
        when(market.quotes()).thenReturn(new UpstoxMarketState.QuoteSnapshot(1,
                UpstoxMarketState.Connection.DISABLED, 90_000, List.of()));
        var close = new UpstoxScreenerHistory.Close(BigDecimal.TEN, 1, BigDecimal.TEN, BigDecimal.TEN);
        when(history.read(any())).thenReturn(new UpstoxScreenerHistory.Snapshot(List.of(
                new UpstoxScreenerHistory.Session(EXPIRY, Map.of("NSE_EQ|IN0000000000", close, "NSE_EQ|IN9999999999", close))), false));
        var config = new UpstoxWatchlist(List.of(instrument("nifty-50", NIFTY, true)), Duration.ofSeconds(60));
        var indices = new UpstoxIndices(client, market, config, history);
        var mvc = MockMvcBuilders.standaloneSetup(new UpstoxIndexController(indices)).build();
        var base = "/api/v1/market/upstox/indices/nifty-50/";
        mvc.perform(get(base + "constituents")).andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(50))
                .andExpect(jsonPath("$[0].instrumentKey").value("NSE_EQ|IN0000000000"))
                .andExpect(jsonPath("$[0].quote").isEmpty());
        mvc.perform(get(base + "constituent-history")).andExpect(status().isOk())
                .andExpect(jsonPath("$.loading").value(false))
                .andExpect(jsonPath("$.sessions[0].closes['NSE_EQ|IN0000000000']").value(10))
                .andExpect(jsonPath("$.sessions[0].closes['NSE_EQ|IN9999999999']").doesNotExist());
        verify(client).niftyConstituents();
    }

    @Test
    void usesExactSessionClosesForRangeReturnsAndOmitsMissingPrices() throws Exception {
        String key = "NSE_EQ|IN0000000000";
        String missingEnd = "NSE_EQ|IN0000000001";
        String missingBaseline = "NSE_EQ|IN0000000002";
        var base = close("100");
        var archive = mock(UpstoxScreenerHistory.class);
        when(archive.read(any())).thenReturn(new UpstoxScreenerHistory.Snapshot(List.of(
                new UpstoxScreenerHistory.Session(LocalDate.parse("2026-10-30"), Map.of(key, base, missingEnd, base)),
                new UpstoxScreenerHistory.Session(LocalDate.parse("2026-11-02"), Map.of(key, close("105"))),
                new UpstoxScreenerHistory.Session(LocalDate.parse("2026-12-01"), Map.of(key, close("120"), missingBaseline, base))
        ), false));
        var client = mock(UpstoxClient.class);
        when(client.niftyConstituents()).thenReturn(rosterCsv());
        var config = new UpstoxWatchlist(List.of(instrument("nifty-50", NIFTY, true)), Duration.ofSeconds(60));
        var indices = new UpstoxIndices(client, mock(UpstoxMarkets.class), config, archive);
        var mvc = MockMvcBuilders.standaloneSetup(new UpstoxIndexController(indices)).build();
        var route = "/api/v1/market/upstox/indices/nifty-50/constituent-movement";
        mvc.perform(get(route).param("start", "2026-11-02").param("end", "2026-12-01"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.returns['" + key + "']").value(20))
                .andExpect(jsonPath("$.returns['" + missingEnd + "']").doesNotExist())
                .andExpect(jsonPath("$.returns['" + missingBaseline + "']").doesNotExist());
        mvc.perform(get(route).param("start", "2026-11-02").param("end", "2026-11-02"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.returns['" + key + "']").value(5));
        mvc.perform(get(route).param("start", "2026-10-30").param("end", "2026-11-02"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.returns").isEmpty());
        mvc.perform(get(route).param("start", "2026-11-02").param("end", "2026-12-02"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.returns").isEmpty());
        mvc.perform(get(route).param("start", "2026-12-02").param("end", "2026-12-01"))
                .andExpect(status().isBadRequest());
    }

    private static UpstoxScreenerHistory.Close close(String value) {
        var price = new BigDecimal(value);
        return new UpstoxScreenerHistory.Close(price, 1, price, price);
    }

    private static String rosterCsv() {
        var csv = new StringBuilder("Company Name,Industry,Symbol,Series,ISIN Code\n");
        for (int member = 0; member < 50; member++) {
            csv.append("\"Test, Company\",Financial Services,S").append(member).append(",EQ,IN")
                    .append("%010d".formatted(member)).append('\n');
        }
        return csv.toString();
    }

    private static Instrument instrument(String id, String key, boolean candles) {
        return new Instrument(id, key, "points", candles, false, Duration.ofSeconds(90));
    }
}
