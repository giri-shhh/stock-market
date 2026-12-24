package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.mongodb.client.MongoClients;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class ScreenTest {
    @Test
    void reloadsStoredCandlesOnRestart() {
        var context = new org.springframework.data.mongodb.core.mapping.MongoMappingContext();
        var converter = new org.springframework.data.mongodb.core.convert.MappingMongoConverter(
                org.springframework.data.mongodb.core.convert.NoOpDbRefResolver.INSTANCE, context);
        context.setSimpleTypeHolder(converter.getCustomConversions().getSimpleTypeHolder());
        context.afterPropertiesSet();
        converter.afterPropertiesSet();

        var day = new ScreenMetrics.Day(LocalDate.of(2026, 12, 18), 110, 98, 102);
        var stored = new ScreenSnapshots.Enrichment("nse-test", Map.of("pe", 19.4), List.of(day),
                java.time.Instant.EPOCH, java.time.Instant.EPOCH, List.of());
        var document = new org.bson.Document();
        converter.write(stored, document);
        assertEquals(stored, converter.read(ScreenSnapshots.Enrichment.class, document));
        document.remove("reports");
        assertEquals(day, converter.read(ScreenSnapshots.Enrichment.class, document).candles().getFirst());
    }

    @Test
    void computesOnlyAlignedGrowthAndCompletedIndicators() {
        var latest = LocalDate.of(2026, 6, 30);
        var reports = List.of(new UpstoxStocks.Quarter(latest, BigDecimal.TEN, BigDecimal.ONE),
                new UpstoxStocks.Quarter(latest.minusYears(1), BigDecimal.valueOf(8), BigDecimal.ZERO));
        var metrics = ScreenMetrics.fundamentals(List.of(new UpstoxStocks.Metric("ROCE", "8.3%", null, 0)), reports);
        assertEquals(Map.of("revenue", 25.0, "roce", 8.3), metrics);
        var bars = IntStream.rangeClosed(1, 30).mapToObj(i ->
                new ScreenMetrics.Day(latest.plusDays(i), i + 1, i - 1, i)).toList();
        var indicators = ScreenMetrics.technicals(bars);
        assertEquals(100, indicators.get("rsi"));
        assertEquals(20.5, indicators.get("dma20"));
        assertEquals(2, indicators.get("atr"));
        assertEquals(100, indicators.get("adx"), .00001);
        assertFalse(indicators.containsKey("year"));
    }

    @Test
    void retainsReportedQuartersAndReplacesRevisions() {
        var date = LocalDate.of(2026, 3, 31);
        var past = new ScreenSnapshots.Report(date.minusYears(1), 80, 8);
        var previous = new ScreenSnapshots.Report(date, 90, 9);
        var reports = ScreenSnapshots.mergeReports(List.of(previous, past),
                List.of(new UpstoxStocks.Quarter(date, BigDecimal.valueOf(100), BigDecimal.TEN)));
        assertEquals(2, reports.size());
        var metrics = ScreenMetrics.fundamentals(List.of(), reports.stream().map(ScreenSnapshots.Report::quarter).toList());
        assertEquals(25, metrics.get("revenue"));
        assertNull(metrics.get("cagr3"));
    }

    @Test
    void scoresIgnoreUnclassifiedAndInsufficientSamplesAndUseMidrank() {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int i : List.of(5, 5, 10, 11, 12, 13))
            rows.add(new HashMap<>(Map.of("sector", "Power", "pe", i)));
        ScreenMetrics.scores(rows.subList(0, 5));
        assertNull(rows.getFirst().get("valuationScore"));
        ScreenMetrics.scores(rows);
        assertEquals(90L, rows.getFirst().get("valuationScore"));
        assertEquals(0L, rows.getLast().get("valuationScore"));
        assertNull(rows.getFirst().get("growthScore"));
    }

    @Test
    void validatesPredicates() {
        var row = Map.<String, Object>of("price", 25, "sector", "Bank");
        for (var op : List.of("EQ", "GTE", "LTE", "IS_NOT_NULL", "BETWEEN"))
            assertTrue(new ScreenQuery.Filter("price", op, 20d, 25d, 25).compile().test(row));
        assertTrue(new ScreenQuery.Filter("pe", "IS_NULL", null, null, null).compile().test(row));
        assertTrue(new ScreenQuery.Filter("sector", "IN", null, null, List.of("Bank")).compile().test(row));
        assertTrue(new ScreenQuery.Filter("price", "NOT_IN", null, null, List.of(12)).compile().test(row));
        assertFalse(new ScreenQuery.Filter("price", "LT", null, null, 25).compile().test(row));
        assertFalse(new ScreenQuery.Filter("price", "GT", null, null, 25).compile().test(row));
        assertThrows(ResponseStatusException.class, () ->
                new ScreenQuery.Filter("price", "EQ", null, null, Map.of("$gt", 0)).compile());
    }

    @Test
    void servesFullProjectionAndCsvIndependentlyOfSearchPage() throws Exception {
        var snapshots = mock(ScreenSnapshots.class);
        when(snapshots.snapshot()).thenReturn(List.of(
                Map.of("id", "a", "symbol", "=SUM()", "price", 5, "pe", 7),
                Map.of("id", "b", "symbol", "B", "price", 20, "pe", 8),
                Map.of("id", "c", "symbol", "C", "price", 12)));
        var mvc = MockMvcBuilders.standaloneSetup(new ScreenController(snapshots, null, null, null)).build();
        String query = """
                {"universe":"ALL","size":1,"filters":[{"metric":"pe","operator":"BETWEEN","min":7,"max":8}],
                 "sort":[{"metric":"price","direction":"DESC"}]}
                """;
        String base = "/api/v1/screener/";
        mvc.perform(post(base + "search").contentType(MediaType.APPLICATION_JSON).content(query))
                .andExpect(status().isOk()).andExpect(jsonPath("$.rows.length()").value(1))
                .andExpect(jsonPath("$.rows[0].id").value("b")).andExpect(jsonPath("$.total").value(2));
        mvc.perform(post(base + "visualization").contentType(MediaType.APPLICATION_JSON).content(query))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(2));
        mvc.perform(post(base + "search").contentType(MediaType.APPLICATION_JSON).content(query.replace("pe", "$where")))
                .andExpect(status().isBadRequest());
        mvc.perform(post(base + "export").contentType(MediaType.APPLICATION_JSON).content(query))
                .andExpect(status().isOk()).andExpect(content().string(org.hamcrest.Matchers.containsString("'=SUM()")));
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "SCREENER_TEST_MONGODB_URI", matches = ".+")
    void isolatesPrivateScreensByAuthenticatedOwner() {
        try (var client = MongoClients.create(System.getenv("SCREENER_TEST_MONGODB_URI"))) {
            var db = new MongoTemplate(client, "screen_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var access = mock(PortfolioAccess.class);
                when(access.authenticateOwner("one")).thenReturn("alice");
                when(access.authenticateOwner("two")).thenReturn("bob");
                var api = new ScreenController(null, null, access, db);
                var created = api.save("one", new ScreenController.Screen(null, "Growth", "{}"));
                assertTrue(api.saved("two").getBody().isEmpty());
                assertThrows(ResponseStatusException.class, () -> api.update("two", created.id(), created));
                assertThrows(ResponseStatusException.class, () -> api.delete("two", created.id()));
                api.update("one", created.id(), new ScreenController.Screen(null, "Quality", "{}"));
                assertEquals("Quality", api.saved("one").getBody().getFirst().name());
                api.delete("one", created.id());
                assertTrue(api.saved("one").getBody().isEmpty());
            } finally {
                db.getDb().drop();
            }
        }
    }
}
