package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.junit.jupiter.api.Assertions.*;

import java.time.*;
import java.util.*;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class UsExplorerTest {
    final UsMarket market = new UsMarket();
    final LocalDate date = LocalDate.parse("2026-12-11");

    Bar bar(LocalDate day, double close, long volume) {
        return new Bar(day.atStartOfDay(NY).toInstant(),close,close+1,close-1,close,volume,close,1,true);
    }

    @Test void sessionBoundariesAndDst() {
        market.calendar(new JsonMapper().readTree("""
                [{"date":"2026-11-27","close":"13:00"},{"date":"2026-11-30","close":"16:00"}]
                """),date.minusDays(15),date.minusDays(11));
        var holiday = market.clock(Instant.parse("2026-11-26T15:30:00Z"));
        assertEquals("HOLIDAY",holiday.get("session"));
        assertEquals("2026-11-25",holiday.get("date"));
        assertEquals(Instant.parse("2026-11-27T18:00:00Z"),holiday.get("nextClose"));
        var friday = market.clock(Instant.parse("2026-11-27T19:00:00Z"));
        assertEquals("AFTER_HOURS",friday.get("session"));
        assertEquals(Instant.parse("2026-11-30T14:30:00Z"),friday.get("nextOpen"));
        assertEquals(Instant.parse("2026-03-09T13:30:00Z"),market.clock(Instant.parse("2026-03-06T21:00:00Z")).get("nextOpen"));
    }

    @Test void regularCloseAndExtendedPriceRemainSeparate() {
        var at = Instant.parse("2026-12-11T21:25:00Z");
        var quote = new AlpacaPrices.Snapshot("US:A","A",130d,100d,30d,30d,null,null,0,0,null,at,null,
                bar(date,110,1000),"AFTER_HOURS","iex","REST",false,null,1,null);
        var row = UsMetrics.quote(quote,market,date);
        assertEquals(110d,row.get("price"));
        assertEquals(10d,row.get("percent"));
        assertEquals(111d,row.get("high"));
        assertEquals(109d,row.get("low"));
        assertEquals(130d,row.get("after"));
        assertEquals("STALE",UsMetrics.quote(quote,market,date.plusDays(3)).get("source"));
        assertNull(UsMetrics.quote(quote,market,date.plusDays(3)).get("price"));
        assertNull(UsMetrics.percent(10,null));
        assertNull(UsMetrics.percent(10,0d));
    }

    @Test void splitAdjustedBaselinesAreDeduplicatedAndExcludeCurrentDay() {
        var bars = new ArrayList<Bar>();
        bars.add(bar(LocalDate.of(2025,12,31),200,1));
        bars.add(bar(LocalDate.of(2025,12,31),100,1));
        for (int i=370;i>0;i--) {
            var day = date.minusDays(i);
            if (market.close(day) != 0 && !day.equals(LocalDate.of(2025,12,31))) bars.add(bar(day,105,500));
        }
        bars.add(bar(date,999,10000));
        var stats = UsMetrics.history(bars,date,market);
        var row = new Document("date",date.toString()).append("price",120d).append("volume",1000L).append("eps",4d);
        UsMetrics.enrich(row,stats);
        assertEquals(20d,row.get("ytd"));
        assertEquals(2d,row.get("rvol"));
        assertEquals(30d,row.get("pe"));
        assertEquals(106d,row.get("yearHigh"));
        assertEquals(105d,row.get("sma200"));
        var ipo = new Document("date",date.toString()).append("price",5d);
        UsMetrics.enrich(ipo,UsMetrics.history(List.of(bar(date.minusDays(1),5,20)),date,market));
        for (String key : List.of("pe","cap","ytd","rvol","rsi","yearHigh")) assertNull(ipo.get(key));
    }

    @Test void correctsRawPreviousCloseAfterReverseSplit() {
        var row = new Document("date",date.toString()).append("price",11d).append("previous",0.5d);
        var history = UsMetrics.history(List.of(bar(date.minusDays(1),10,50)),date,market);
        UsMetrics.enrich(row,history);
        assertEquals(10d,row.get("previous"));
        assertEquals(10d,row.get("percent"));
        assertEquals(1d,row.get("change"));
        assertTrue(UsExplorerData.older("2026-12-11T15:10:00Z","2026-12-11T15:10:00.010Z"));
        assertFalse(UsExplorerData.older("2026-12-11T15:10:00.010Z","2026-12-11T15:10:00Z"));
    }

    @Test void rankBeforePaginationAndFilterMissingObservations() {
        var a = new Document("symbol","A").append("percent",1d).append("price",12d).append("sma20",10d);
        var b = new Document("symbol","B").append("percent",3d).append("high",35d).append("yearHigh",35d);
        var c = new Document("symbol","C");
        assertTrue(UsExplorerController.match(b,"52W High",Map.of()));
        assertFalse(UsExplorerController.match(c,"52W Low",Map.of()));
        assertTrue(UsExplorerController.match(a,"Gainers",Map.of("min_price","10","sma20","above")));
        assertFalse(UsExplorerController.match(a,"Losers",Map.of()));
        assertFalse(UsExplorerController.match(c,"All Stocks",Map.of("min_volume","10")));
        var rows = List.of(a,c,b);
        assertEquals(List.of(b),UsExplorerController.page(rows,"percent",true,0,1));
        assertEquals(List.of(a),UsExplorerController.page(rows,"percent",true,1,1));
        assertEquals(List.of(c),UsExplorerController.page(rows,"percent",true,2,1));
    }
}
