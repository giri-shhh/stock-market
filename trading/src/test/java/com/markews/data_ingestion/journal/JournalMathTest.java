package com.markews.data_ingestion.journal;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static com.markews.data_ingestion.journal.JournalMath.*;
import static java.math.BigDecimal.*;

class JournalMathTest {
    Fill fill(int i, int units, int price) {
        return new Fill("id"+i, Instant.parse("2025-01-01T18:28:00Z").plusSeconds(i*60L),
                units, valueOf(price), ONE, ONE, ONE);
    }
    Position position(Fill... fills) {
        return new Position("Option CE","NSE_FO|100","",null,"NSE","FO","Manual",List.of(fills));
    }

    @Test void underlyingUnitsAndCostsAppliedOnce() {
        var p = position(fill(0,65,110),fill(1,-65,160));
        var r = calculate(p,valueOf(90),null);
        assertEquals(valueOf(3250),r.gross());
        assertEquals(valueOf(3244),r.net());
        assertEquals(valueOf(1300),r.risk());
        assertEquals(2.49538,r.r().doubleValue(),.00001);
        assertNull(calculate(p,null,null).r());
        assertNull(calculate(p,valueOf(110),null).r());
    }

    @Test void partialExitsUseFifoAndIndianRealizationDate() {
        var p = position(fill(0,10,100),fill(1,5,120),fill(2,-12,130),fill(3,-3,90));
        var r = calculate(p,null,"2025-01-02");
        assertEquals(230,r.gross().intValueExact());
        assertEquals(218,r.net().intValueExact());
        assertEquals(0,calculate(p,null,"2025-01-01").gross().signum());
        assertEquals("2025-01-02",date(p.fills().get(2)));
        var partial = calculate(position(fill(0,10,100),fill(1,-5,120)),null,null);
        assertFalse(partial.complete());
        assertEquals(95.5,partial.net().doubleValue());
        assertEquals(0,summary(List.of(partial)).get("wins"));
    }

    @Test void shortWinLossBreakevenAndDrawdown() {
        var win = calculate(position(fill(0,-2,110),fill(1,2,100)),null,null);
        var loss = calculate(position(fill(0,2,110),fill(1,-2,108)),null,null);
        var flat = calculate(position(fill(0,-2,110),fill(1,2,107)),null,null);
        var m = summary(List.of(win,loss,flat,loss));
        assertEquals(valueOf(14),win.net());
        assertEquals(1,m.get("flat"));
        assertEquals(2,m.get("losses"));
        assertEquals(25,((BigDecimal)m.get("winRate")).intValueExact());
        assertEquals(.7,((BigDecimal)m.get("profitFactor")).doubleValue());
        assertEquals(20,((BigDecimal)m.get("maxDrawdown")).intValueExact());
        assertNull(summary(List.of()).get("winRate"));
    }

    @Test void reversalSplitsCostsWithoutDoubleCounting() {
        var p = position(fill(0,5,100),fill(1,-10,120),fill(2,5,110));
        var trades = ExecutionMatcher.split(p);
        assertEquals(2,trades.size());
        var first = calculate(trades.getFirst(),null,null);
        var second = calculate(trades.getLast(),null,null);
        assertEquals(95.5,first.net().doubleValue());
        assertEquals(45.5,second.net().doubleValue());
        assertEquals(9,first.charges().add(second.charges()).intValueExact());
    }

    @Test void missingCostsAreUnknownAndDuplicateFillsRejected() {
        var f=fill(0,10,100);
        var p=position(f,new Fill("2",fill(1,1,1).time(),-10,TEN,null,ZERO,ZERO));
        assertNull(calculate(p,null,null).net());
        assertNull(summary(List.of(calculate(p,null,null))).get("net"));
        assertThrows(org.springframework.web.server.ResponseStatusException.class,
                () -> JournalController.validate(position(f,f)));
    }
}
