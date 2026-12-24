package com.markews.data_ingestion.journal;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.time.*;
import static com.markews.data_ingestion.journal.JournalMath.*;
import static com.markews.data_ingestion.journal.JournalStore.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static java.math.BigDecimal.*;

class JournalControllerTest {
    final JournalStore store = mock(JournalStore.class);
    final PortfolioAccess access = mock(PortfolioAccess.class);
    final JournalController api = new JournalController(access, store, null, null);
    final Scope scope = new Scope("alice","Manual");
    final Position position = new Position("ABC","", "",null,"NSE","EQ","Manual",List.of(
            new Fill("buy",Instant.parse("2025-03-01T10:00:00Z"),5,TEN,ZERO,ZERO,ZERO),
            new Fill("sell",Instant.parse("2025-03-02T10:00:00Z"),-5,ONE,ZERO,ZERO,ZERO)));

    @Test void accountAuthorizationAndOwnerFilters() {
        when(access.authenticateOwner("token")).thenReturn("alice");
        when(access.journalAccounts("token")).thenReturn(List.of("GROWW:A"));
        var response = mock(HttpServletResponse.class);
        assertThrows(ResponseStatusException.class, () -> api.scope("token","GROWW:B",response));
        var allowed = api.scope("token","GROWW:A",response);
        var query = allowed.filter("review").getCriteriaObject();
        assertEquals("alice",query.get("owner"));
        assertEquals("GROWW:A",query.get("account"));
    }

    @Test void duplicateImportPreservesExistingTrade() {
        when(store.insert(scope,position,Map.of())).thenThrow(new DuplicateKeyException("existing execution"));
        var result = api.add(scope,List.of(new JournalController.Import(position,Map.of())));
        assertEquals(1,result.get("duplicates"));
        assertEquals(List.of(),result.get("keys"));
        verify(store).insert(scope,position,Map.of());
        verifyNoMoreInteractions(store);
    }

    private GrowwReview.Execution execution(String time, String side, int units, String price) {
        return new GrowwReview.Execution(time, time, Instant.parse("2025-03-" + time + ":00Z"), "ABC",
                "NSE", "FNO", "NRML", side, units, price);
    }

    @Test void growwDailyAndMonthIncludeScaleInsShortsAndOvernightCloses() {
        var groww = new Scope("alice", "GROWW:A");
        var controller = new JournalController(access, store, null,
                mock(com.markews.data_ingestion.marketevents.MarketEventRepository.class));
        when(store.executions(eq(groww), anyString())).thenReturn(List.of(
                execution("01T04:00","SELL",65,"10"),
                execution("02T04:00","BUY",65,"11"),
                execution("02T04:01","BUY",65,"24.4"),
                execution("02T04:02","SELL",65,"28.05"),
                execution("02T04:03","BUY",65,"11.65"),
                execution("02T04:04","BUY",65,"11.5"),
                execution("02T04:05","SELL",130,"13.85"),
                execution("02T04:06","BUY",65,"20")));
        var daily = (Map<?,?>) controller.daily(groww, "2025-03-02").get("summary");
        assertEquals(2, daily.get("wins"));
        assertEquals(1, daily.get("losses"));
        assertEquals(divide(valueOf(200), valueOf(3)), daily.get("winRate"));
        assertEquals(valueOf(46800, 2), daily.get("gross"));
        assertEquals(1, daily.get("beforeFees"));
        assertNull(daily.get("net"));
        assertNull(daily.get("r"));
        assertEquals(3, daily.get("missingR"));
        var month = controller.calendar(groww, YearMonth.of(2025,3));
        assertEquals(ZERO, month.get("2025-03-01").get("cumulativeGross"));
        assertEquals(daily.get("gross"), month.get("2025-03-02").get("cumulativeGross"));
    }

    @Test void matchingLoggedTradeSuppliesFeesAndRiskWithoutDoubleCounting() {
        var groww = new Scope("alice", "GROWW:A");
        var row = new Row("id","alice","GROWW:A","trade","key",List.of("2025-03-01","2025-03-02"),
                List.of("buy","sell"),"",Map.of("stop","5"),0L);
        when(store.range(groww,"trade","2025-03-01","2025-03-31")).thenReturn(List.of(row));
        when(store.position(row)).thenReturn(position);
        when(store.executions(groww,"2025-03-31")).thenReturn(List.of(
                execution("01T10:00","BUY",5,"10"), execution("02T10:00","SELL",5,"1")));
        var day = api.calendar(groww,YearMonth.of(2025,3)).get("2025-03-02");
        assertEquals(1, day.get("losses"));
        assertEquals(valueOf(-45), day.get("cumulative"));
        assertEquals(valueOf(-18,1), day.get("r"));
    }

    @Test
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named = "PORTFOLIO_TEST_MONGODB_URI", matches = ".+")
    void archiveReaderScopesOpeningAndClosingFillsToOneAccount() {
        try (var client = com.mongodb.client.MongoClients.create(System.getenv("PORTFOLIO_TEST_MONGODB_URI"))) {
            var mongo = new org.springframework.data.mongodb.core.MongoTemplate(client,
                    "journal_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var collection = mongo.getCollection("groww_executions");
                for (var prefix : List.of("alice|A|", "alice|AB|", "bob|A|")) {
                    for (var fill : List.of(execution("01T10:00","BUY",5,"10"),
                            execution("02T10:00","SELL",5,"11"), execution("03T10:00","SELL",5,"12"))) {
                        var doc = new org.bson.Document();
                        mongo.getConverter().write(fill, doc);
                        doc.put("_class", "com.markews.data_ingestion.portfolio.GrowwPortfolio$Execution");
                        collection.insertOne(new org.bson.Document("day", prefix + fill.time().atZone(IST).toLocalDate())
                                .append("fill", doc));
                    }
                }
                var reader = new JournalStore(mongo, null);
                var fills = reader.executions(new Scope("alice","GROWW:A"), "2025-03-02");
                assertEquals(2, fills.size());
                assertTrue(fills.contains(execution("01T10:00","BUY",5,"10")));
                assertTrue(fills.contains(execution("02T10:00","SELL",5,"11")));
            } finally {
                mongo.getDb().drop();
            }
        }
    }

    @Test void calendarPlacesOvernightPnlOnExitDate() {
        var row = new Row("id","alice","Manual","trade","key",List.of("2025-03-01","2025-03-02"),
                List.of("buy","sell"),"",Map.of(),0L);
        when(store.range(scope,"trade","2025-03-01","2025-03-31")).thenReturn(List.of(row));
        when(store.position(row)).thenReturn(position);
        var result = api.calendar(scope,YearMonth.of(2025,3));
        assertEquals(ZERO,result.get("2025-03-01").get("net"));
        assertEquals(valueOf(-45),result.get("2025-03-02").get("cumulative"));
    }
}
