package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.MarketWarsEngine.Move.*;
import static com.markews.data_ingestion.upstox.MarketWarsEngine.Side.*;
import static org.junit.jupiter.api.Assertions.*;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class MarketWarsEngineTest {
    private static final LocalDate DATE = LocalDate.of(2026, 11, 23);
    private static final long OPEN = MarketWarsSessions.at(DATE, LocalTime.of(9, 15));
    private static final long CLOSE = OPEN + 360_000;
    private static final String KEY = "NSE_INDEX|Nifty 50";
    private static final MarketWarsEngine.Rules RULES = new MarketWarsEngine.Rules(BigDecimal.ONE, new BigDecimal("3"), 250);

    @Test
    void scoresTheAcceptanceSequenceAndResetsAfterTheGap() {
        var engine = engine(null);
        var sequence = new String[] { "25000.00", "25000.65", "25002.00", "25005.50", "25003.25",
            "25003.250", null, "25010.00" };
        var moves = List.of(GUARD, JAB, STRIKE, HEAVY, STRIKE, GUARD, IDLE, GUARD);
        var sides = List.of(NONE, BULL, BULL, BULL, BEAR, NONE, NONE, NONE);
        for (int i = 0; i < sequence.length; i++) {
            long time = OPEN + (i + 1) * 1_000L;
            if (sequence[i] != null) assertTrue(engine.observe(time, decimal(sequence[i]), time));
            var update = engine.advance(time + 1_250, CLOSE);
            var result = engine.action();
            assertEquals(KEY + "/" + DATE + "/" + (time / 1_000), result.id());
            assertEquals(time, result.timestamp());
            assertEquals(moves.get(i), result.move());
            assertEquals(sides.get(i), result.side());
            assertEquals(i == 3, result.combo());
            assertEquals(Math.min(i, 3), result.bulls());
            assertEquals(i >= 4 ? 1 : 0, result.bears());
            assertEquals(i >= 1 && i <= 4 ? 1 : 0, update.attacks().size());
        }
        assertNull(engine.action().delta());
        assertEquals(decimal("-2.25"), engine.events().getLast().delta());
        assertEquals(decimal("3.50"), engine.events().get(2).delta());
        assertEquals(new MarketWarsEngine.Power(71, 29), engine.power());
        assertEquals(1, engine.hits().size());
        assertTrue(engine.hits().getFirst().combo());
    }

    @Test
    void picksTheLastUniqueTickWithinTheAllowanceAndRejectsAnyReplay() {
        var engine = engine(null);
        assertTrue(engine.observe(OPEN + 1_700, decimal("25000.00"), OPEN + 1_800));
        assertFalse(engine.observe(OPEN + 1_700, decimal("25000.01"), OPEN + 1_900));
        assertFalse(engine.observe(OPEN + 1_500, decimal("24998.00"), OPEN + 1_900));
        assertTrue(engine.observe(OPEN + 1_999, decimal("25000.25"), OPEN + 2_249));
        engine.advance(OPEN + 2_249, CLOSE);
        assertEquals(IDLE, engine.action().move());
        engine.advance(OPEN + 2_250, CLOSE);
        assertEquals(decimal("25000.25"), engine.action().price());
        assertFalse(engine.observe(OPEN + 1_999, decimal("25002"), OPEN + 2_250));

        assertTrue(engine.observe(OPEN + 2_099, decimal("25000.95"), OPEN + 2_200));
        assertTrue(engine.observe(OPEN + 2_768, decimal("25001.25"), OPEN + 2_900));
        var update = engine.advance(OPEN + 3_250, CLOSE);
        assertEquals(1, update.attacks().size());
        assertEquals(STRIKE, update.attacks().getFirst().move());
        assertTrue(engine.advance(OPEN + 3_250, CLOSE).attacks().isEmpty());
        assertFalse(engine.observe(OPEN + 3_100, decimal("25002"), OPEN + 4_250));
        assertEquals(1, engine.bulls());
    }

    @Test
    void recoversTotalsAndEventIdsWithAFreshBaselineAfterRestart() {
        var original = engine(null);
        observe(original, 1, "25000");
        observe(original, 2, "25001");
        var saved = original.checkpoint();
        var recovered = engine(saved);
        assertNull(recovered.action());
        assertEquals(original.events(), recovered.events());
        assertEquals(1, recovered.bulls());
        assertFalse(recovered.observe(OPEN + 2_000, decimal("25001"), OPEN + 3_300));
        observe(recovered, 9, "25500");
        assertEquals(GUARD, recovered.action().move());
        observe(recovered, 10, "25496");
        assertEquals(1, recovered.bulls());
        assertEquals(1, recovered.bears());
        assertEquals(HEAVY, recovered.action().move());
        assertFalse(recovered.action().combo());
    }

    @Test
    void powerExpiresAndTheLeaderUsesTheOfficialBaseline() {
        var engine = engine(null);
        observe(engine, 1, "25000");
        assertNull(engine.power());
        observe(engine, 2, "25000");
        assertEquals(new MarketWarsEngine.Power(50, 50), engine.power());
        observe(engine, 3, "25004");
        observe(engine, 4, "25003");
        observe(engine, 5, "25002");
        assertEquals(new MarketWarsEngine.Power(67, 33), engine.power());
        var schedule = MarketWarsSessions.fallback(DATE, false);
        var frame = MarketWarsStream.frame(1, DATE, MarketWarsSessions.Phase.LIVE, "CONNECTED", OPEN + 6_250,
                schedule, engine, engine.price(), decimal("25000"), null, null, null);
        assertEquals(2, frame.bears());
        assertEquals(MarketWarsStream.Leader.BULLS, frame.leader());
        engine.advance(OPEN + 66_250, CLOSE);
        assertNull(engine.power());
        assertEquals(2, engine.bears());
    }

    @Test
    void honorsSpecialSessionsAndNeverFinalizesPastSessionEnd() throws Exception {
        var saturday = LocalDate.of(2026, 12, 5);
        long start = MarketWarsSessions.at(saturday, LocalTime.of(18, 0));
        long end = start + 60_000;
        var data = JsonMapper.builder().build().readTree(
            "[{\"exchange\":\"NSE\",\"start_time\":" + start + ",\"end_time\":" + end + "}]");
        var special = MarketWarsSessions.fromExchange(saturday, data);
        assertEquals(MarketWarsSessions.Phase.PRE_OPEN, special.phase(start - 1, false, UpstoxMarketState.Market.UNKNOWN));
        assertEquals(MarketWarsSessions.Phase.LIVE, special.phase(start, false, UpstoxMarketState.Market.OPEN));
        assertEquals(MarketWarsSessions.Phase.AWAITING_CLOSE, special.phase(end, false, UpstoxMarketState.Market.CLOSED));
        assertEquals(MarketWarsSessions.Phase.CLOSED, special.phase(end, true, UpstoxMarketState.Market.CLOSED));
        assertEquals(MarketWarsSessions.Phase.HOLIDAY, MarketWarsSessions.fallback(DATE, true)
                .phase(OPEN, false, UpstoxMarketState.Market.UNKNOWN));

        var engine = engine(null);
        observe(engine, 1, "25000");
        assertTrue(engine.observe(OPEN + 2_000, decimal("25200"), OPEN + 2_000));
        assertTrue(engine.advance(OPEN + 4_250, OPEN + 2_000).attacks().isEmpty());
        assertEquals(0, engine.bulls());
    }

    private static MarketWarsEngine engine(MarketWarsEngine.Checkpoint saved) {
        return new MarketWarsEngine(KEY, DATE, OPEN, RULES, false, saved);
    }

    private static void observe(MarketWarsEngine engine, int second, String price) {
        long time = OPEN + second * 1_000L;
        assertTrue(engine.observe(time, decimal(price), time));
        engine.advance(time + 1_250, CLOSE);
    }

    private static BigDecimal decimal(String value) { return new BigDecimal(value); }
}
