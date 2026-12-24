package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.UpstoxScreener.Direction.ASC;
import static com.markews.data_ingestion.upstox.UpstoxScreener.Direction.DESC;
import static com.markews.data_ingestion.upstox.UpstoxScreener.Group.NONE;
import static com.markews.data_ingestion.upstox.UpstoxScreener.Group.SECTOR;
import static com.markews.data_ingestion.upstox.UpstoxScreener.Universe.NIFTY500;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

class UpstoxScreenerTest {
    private static final String KEY = "NSE_EQ|INE002A01018";
    private static final Instant NOW = Instant.parse("2026-11-26T07:00:00Z");
    private static final LocalDate DATE = LocalDate.of(2026, 11, 26);

    @Test
    void loadsAndReusesAllQuoteBatches() throws Exception {
        var stocks = mock(UpstoxStocks.class);
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var history = mock(UpstoxScreenerHistory.class);
        when(history.marketCaps(any())).thenReturn(new UpstoxScreenerHistory.MarketCaps(DATE,
                Map.of("S600", BigDecimal.TEN, "S0", BigDecimal.ONE), NOW));
        var listings = new ArrayList<UpstoxStocks.ScreenListing>();
        for (int i = 0; i < 601; i++) {
            var entry = listing("S" + i, "Energy");
            var instrument = new UpstoxWatchlist.Instrument(entry.instrument().id(), "NSE_EQ|INE%09d".formatted(i),
                    "INR", false, false, Duration.ofSeconds(90));
            listings.add(new UpstoxStocks.ScreenListing(instrument, entry.listing(), entry.sector()));
        }
        when(stocks.screenDirectory()).thenReturn(new UpstoxStocks.ScreenDirectory(listings, Set.of(), Set.of(), true));
        when(client.enabled()).thenReturn(true);
        when(market.requestsAllowed()).thenReturn(true);
        when(market.stockQuotes(any())).thenReturn(new UpstoxMarketState.QuoteSnapshot(0, null, 0, List.of()));
        var mapper = JsonMapper.builder().build();
        var requests = new AtomicInteger();
        var overlapping = new CountDownLatch(2);
        when(client.quotes(any())).thenAnswer(call -> {
            List<UpstoxWatchlist.Instrument> batch = call.getArgument(0);
            requests.incrementAndGet();
            overlapping.countDown();
            assertThat(overlapping.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(UpstoxClient.quotePath("quotes", batch).length()).isLessThan(8192);
            var data = mapper.createObjectNode();
            for (var instrument : batch) {
                data.putObject(instrument.id()).put("instrument_token", instrument.instrumentKey())
                        .put("last_price", 100).put("last_trade_time", NOW.toEpochMilli());
            }
            return data;
        });
        var config = new UpstoxWatchlist(List.of(listings.getFirst().instrument()), Duration.ofSeconds(60));
        var indices = new UpstoxIndices(client, market, config, history);
        var screener = new UpstoxScreener(stocks, market, indices, client, history);
        var query = new UpstoxScreener.Query(UpstoxScreener.Universe.ALL, UpstoxScreener.Scan.ALL, SECTOR,
                null, null, "", "", "", null, null, null, 0, 25, null);
        try {
            var initial = screener.screen(query);
            assertThat(initial.refreshing()).isTrue();
            assertThat(initial.coverage().universeSize()).isZero();
            var page = ready(screener, query);
            assertThat(page.selectedMatches()).isFalse();
            assertThat(page.coverage().quoted()).isEqualTo(listings.size());
            assertThat(page.rows()).hasSize(25);
            assertThat(page.rows()).allSatisfy(row -> assertThat(row.isin())
                    .isEqualTo("INE%09d".formatted(Integer.parseInt(row.stock().symbol().substring(1)))));
            assertThat(page.coverage().marketCapDate()).isEqualTo(DATE);
            assertThat(page.coverage().sorts()).contains(UpstoxScreener.Sort.CAP);
            var byCap = new UpstoxScreener.Query(UpstoxScreener.Universe.ALL, UpstoxScreener.Scan.ALL, NONE,
                    UpstoxScreener.Sort.CAP, DESC, "", "", "", null, null, null, 0, 3, null);
            assertThat(screener.screen(byCap).rows()).extracting(UpstoxScreener.Row::marketCap)
                    .containsExactly(BigDecimal.TEN, BigDecimal.ONE, null);
            org.mockito.Mockito.verify(stocks, org.mockito.Mockito.never()).fundamentals(any());
            assertThat(requests.get()).isEqualTo(3);
            assertThat(screener.screen(query)).isEqualTo(page);
            var mvc = MockMvcBuilders.standaloneSetup(new UpstoxStocksController(stocks, indices, screener)).build();
            var endpoint = "/api/v1/market/upstox/stocks/screener";
            mvc.perform(get(endpoint).param("selectedId", "nse-s600").param("size", "1"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.total").value(601))
                    .andExpect(jsonPath("$.rows.length()").value(1))
                    .andExpect(jsonPath("$.selectedMatches").value(true))
                    .andExpect(jsonPath("$.refreshing").value(false))
                    .andExpect(jsonPath("$.matchingIds").doesNotHaveJsonPath());
            mvc.perform(get(endpoint).param("selectedId", "nse-s600").param("q", "S1"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.selectedMatches").value(false));
            mvc.perform(get(endpoint).param("selectedId", "bad/id")).andExpect(status().isBadRequest());
            assertThat(requests.get()).isEqualTo(3);
        } finally {
            screener.close();
        }
    }

    private static UpstoxScreener.Page ready(UpstoxScreener screener, UpstoxScreener.Query query)
            throws InterruptedException {
        var deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        do {
            var page = screener.screen(query);
            if (!page.refreshing()) return page;
            Thread.sleep(10);
        } while (System.nanoTime() < deadline);
        throw new AssertionError("Screener snapshot was not published");
    }

    @Test
    void servesPreviousQuotesDuringOneSharedBackgroundRefresh() throws Exception {
        var stocks = mock(UpstoxStocks.class);
        var client = mock(UpstoxClient.class);
        var market = mock(UpstoxMarkets.class);
        var history = mock(UpstoxScreenerHistory.class);
        var listing = listing("REL", "Energy");
        when(stocks.screenDirectory()).thenReturn(new UpstoxStocks.ScreenDirectory(List.of(listing), Set.of(), Set.of(), true));
        when(history.marketCaps(any())).thenReturn(UpstoxScreenerHistory.MarketCaps.EMPTY);
        when(market.stockQuotes(any())).thenReturn(new UpstoxMarketState.QuoteSnapshot(0, null, 0, List.of()));
        var indices = mock(UpstoxIndices.class);
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var calls = new AtomicInteger();
        when(indices.provider(any(), any(), any(), any(), any())).thenAnswer(call -> {
            int price = calls.incrementAndGet();
            if (price == 2) {
                started.countDown();
                if (!release.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("Refresh blocked");
            }
            var quote = new UpstoxMarketState.Price(BigDecimal.valueOf(price), BigDecimal.ONE, NOW, Instant.now(), false);
            return Map.of(KEY, new UpstoxScreener.CashQuote(quote, null, null));
        });
        var screener = new UpstoxScreener(stocks, market, indices, client, history);
        var query = new UpstoxScreener.Query(UpstoxScreener.Universe.ALL, UpstoxScreener.Scan.ALL, NONE,
                null, null, "", "", "", null, null, null, 0, 25, "nse-rel");
        try {
            var initial = ready(screener, query);
            assertThat(initial.rows().getFirst().ltp()).isEqualByComparingTo("1");
            var expired = Instant.now().plusSeconds(26);
            var during = screener.screen(query, expired);
            assertThat(started.await(2, TimeUnit.SECONDS)).isTrue();
            assertThat(during.refreshing()).isTrue();
            assertThat(during.selectedMatches()).isTrue();
            assertThat(during.rows()).isEqualTo(initial.rows());
            assertThat(screener.screen(query, expired)).isEqualTo(during);
            assertThat(screener.screen(query, expired.plusSeconds(100)).rows()).isEmpty();
            release.countDown();
            assertThat(ready(screener, query).rows().getFirst().ltp()).isEqualByComparingTo("2");
            assertThat(calls.get()).isEqualTo(2);
        } finally {
            release.countDown();
            screener.close();
        }
    }

    @Test
    void filtersAndRanksBeforePaginationWithSortOverride() {
        var rows = new ArrayList<UpstoxScreener.Row>();
        for (int rank = 0; rank < 35; rank++) rows.add(row("S%02d".formatted(rank), "Energy", rank, 100 + rank, 10L));
        rows.add(row("DOWN", "Energy", -20, 1, 10L));
        rows.add(row("MISSING", null, null, null, null));
        var gainers = new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.GAINERS, NONE, null, null,
                "", "", "", null, null, null, 0, 25, "nse-s01");
        var ranked = UpstoxScreener.page(gainers, rows, true, true, null, false);
        assertThat(ranked.rows()).hasSize(25);
        assertThat(ranked.rows().getFirst().stock().symbol()).isEqualTo("S34");
        assertThat(ranked.total()).isEqualTo(34);
        assertThat(ranked.rows()).noneMatch(row -> row.stock().id().equals("nse-s01"));
        assertThat(ranked.selectedMatches()).isTrue();
        var overridden = new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.GAINERS, NONE,
                UpstoxScreener.Sort.PRICE, ASC, "s", "", "", BigDecimal.valueOf(104), BigDecimal.valueOf(115),
                BigDecimal.TEN, 1, 5, "nse-s01");
        var filtered = UpstoxScreener.page(overridden, rows, true, true, null, false);
        assertThat(filtered.selectedMatches()).isFalse();
        assertThat(filtered.total()).isEqualTo(12);
        assertThat(filtered.rows().stream().map(row -> row.stock().symbol())).containsExactly("S09", "S10", "S11", "S12", "S13");
    }

    @Test
    void sortsWithinGroupsAndUsesStableTiesAndMissingLastInBothDirections() {
        var rows = List.of(row("B", "Energy", 2, 200, 10L), row("A", "Energy", 2, 200, 10L),
                row("HIGH", "Energy", 5, 300, 10L), row("MISSING", "Energy", null, null, null),
                row("BANK", "Financial Services", 9, 20, 10L));
        for (var direction : List.of(ASC, DESC)) {
            var query = new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.ALL, SECTOR, UpstoxScreener.Sort.CHANGE,
                    direction, "", "", "", null, null, null, 0, 4, "nse-a");
            var page = UpstoxScreener.page(query, rows, true, true, null, false);
            assertThat(page.selectedMatches()).isTrue();
            assertThat(page.groups()).containsEntry("Energy", 4).containsEntry("Financial Services", 1);
            assertThat(page.rows().stream().map(row -> row.stock().symbol())).containsExactlyElementsOf(direction == ASC
                    ? List.of("A", "B", "HIGH", "MISSING") : List.of("HIGH", "A", "B", "MISSING"));
        }
        assertThatThrownBy(() -> new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.ALL, NONE, null, null,
                "", "", "", BigDecimal.TEN, BigDecimal.ONE, null, 0, 25, null)).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.ALL, NONE, null, null,
                "", "", "", null, null, null, 0, 101, null)).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> new UpstoxScreener.Query(NIFTY500, UpstoxScreener.Scan.ALL, NONE, null, null,
                "", "", "", null, null, null, 0, 25, "bad/id")).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void requiresTwentyPriorSessionsAndEvidenceForNewExtremes() {
        var listing = listing("REL", "Energy");
        var sessions = new ArrayList<UpstoxScreenerHistory.Session>();
        for (int i = 20; i > 0; i--) sessions.add(session(DATE.minusDays(i), 100));
        sessions.add(session(DATE, 500));
        var range = new UpstoxScreener.ObservedRange(DATE, BigDecimal.valueOf(50), BigDecimal.valueOf(101));
        var yesterday = new UpstoxScreener.ObservedRange(DATE.minusDays(1), BigDecimal.valueOf(50), BigDecimal.valueOf(100));
        var row = UpstoxScreener.row(listing, null, quote(101), sessions, new UpstoxScreener.SessionRanges(range, yesterday), NOW);
        assertThat(row.averageVolume()).isEqualByComparingTo("100");
        assertThat(row.relativeVolume()).isEqualByComparingTo("2.5");
        assertThat(row.highSignal()).isEqualTo("NEW");
        assertThat(row.sparkline()).hasSize(5);
        var near = UpstoxScreener.row(listing, null, quote(100), sessions, null, NOW);
        assertThat(near.highSignal()).isEqualTo("NEAR");
        assertThat(near.highDistance()).isBetween(new BigDecimal("0.9"), BigDecimal.ONE);
        var at = UpstoxScreener.row(listing, null, quote(101), sessions, null, NOW);
        assertThat(at.highSignal()).isEqualTo("AT");
        var incomplete = UpstoxScreener.row(listing, null, quote(101), sessions.subList(1, sessions.size()), null, NOW);
        assertThat(incomplete.relativeVolume()).isNull();
        var zero = sessions.stream().map(session -> session(session.date(), 0)).toList();
        assertThat(UpstoxScreener.row(listing, null, quote(101), zero, null, NOW).relativeVolume()).isNull();
    }

    @Test
    void readsRupeesFromTheDatedPressReportAndOnlyMatchesNseEquities() throws Exception {
        var output = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(output)) {
            zip.putNextEntry(new ZipEntry("bh26112026.csv"));
            zip.putNextEntry(new ZipEntry("mcap26112026.csv"));
            zip.write("""
                    Trade Date,Symbol,Series,Security Name,Market Cap(Rs.)\s
                    26 NOV 2026,ARE&M,EQ,AMARA RAJA,   129563655175.60
                    26 NOV 2026,SME,ST,Small, 120000000
                    26 NOV 2026,OFFICE,RR,Office REIT, 300000000
                    26 NOV 2026,OTHER,N0,Bond, 1000
                    26 NOV 2026,BAD,EQ,Missing, -
                    26 NOV 2026,ZERO,EQ,Zero, 0.00
                    """.getBytes(StandardCharsets.UTF_8));
        }
        var report = UpstoxScreenerHistory.parseMarketCaps(DATE, new ByteArrayInputStream(output.toByteArray()));
        assertThat(report.bySymbol()).containsOnlyKeys("ARE&M", "SME", "OFFICE");
        assertThat(report.value(listing("ARE&M", null).listing())).isEqualByComparingTo("129563655175.60");
        assertThat(report.value(new UpstoxStocks.Listing("bse-x", "x", "ARE&M", "Other", "BSE", false,
                "SUPPORTED", false, false, "INE002A01018"))).isNull();
        assertThatThrownBy(() -> UpstoxScreenerHistory.parseMarketCaps(DATE.minusDays(1),
                new ByteArrayInputStream(output.toByteArray()))).isInstanceOf(java.io.IOException.class);
    }

    @Test
    void readsOnlyTheRegularEquitySeriesFromTheFinalCashArchive() throws Exception {
        var output = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(output)) {
            zip.putNextEntry(new ZipEntry("market.csv"));
            zip.write(("""
                    TradDt,ISIN,SctySrs,ClsPric,HghPric,LwPric,TtlTradgVol
                    2026-11-26,INE002A01018,EQ,98.50,101.00,96.50,142
                    2026-11-26,INE002A01018,BE,83.00,85.00,82.00,33
                    """).getBytes(StandardCharsets.UTF_8));
        }
        var archive = UpstoxScreenerHistory.parseZip(DATE, new ByteArrayInputStream(output.toByteArray()));
        assertThat(archive.equities()).containsOnlyKeys(KEY);
        assertThat(archive.equities().get(KEY).volume()).isEqualTo(142);
        assertThat(archive.equities().get(KEY).price()).isEqualByComparingTo("98.50");
    }

    private static UpstoxScreenerHistory.Session session(LocalDate date, long volume) {
        return new UpstoxScreenerHistory.Session(date, Map.of(KEY, new UpstoxScreenerHistory.Close(
                BigDecimal.valueOf(98), volume, BigDecimal.valueOf(100), BigDecimal.valueOf(96))));
    }

    private static UpstoxScreener.CashQuote quote(int last) {
        var price = new UpstoxMarketState.Price(BigDecimal.valueOf(last), BigDecimal.valueOf(98), NOW, NOW, false);
        var stats = new UpstoxStocks.Stats(DATE, BigDecimal.valueOf(98), BigDecimal.valueOf(96), BigDecimal.valueOf(101),
                BigDecimal.valueOf(50), BigDecimal.valueOf(101), 250L, NOW.toEpochMilli());
        return new UpstoxScreener.CashQuote(price, stats, BigDecimal.valueOf(25_000));
    }

    private static UpstoxScreener.Row row(String symbol, String sector, Integer change, Integer ltp, Long volume) {
        return new UpstoxScreener.Row(listing(symbol, sector).listing(), KEY.split("\\|")[1], sector, null, null, null,
                ltp == null ? null : BigDecimal.valueOf(ltp), change == null ? null : BigDecimal.valueOf(change),
                volume, null, null, null, null, null, null, null, null, null, null, null, List.of(),
                null, UpstoxMarketState.Market.UNKNOWN, false);
    }

    private static UpstoxStocks.ScreenListing listing(String symbol, String sector) {
        var id = symbol.toLowerCase(java.util.Locale.ROOT);
        var instrument = new UpstoxWatchlist.Instrument(id, KEY, "INR", false, false, Duration.ofSeconds(90));
        return new UpstoxStocks.ScreenListing(instrument, new UpstoxStocks.Listing("nse-" + id, id, symbol, symbol,
                "NSE", false, "SUPPORTED", false, false, "INE002A01018"), sector);
    }
}
