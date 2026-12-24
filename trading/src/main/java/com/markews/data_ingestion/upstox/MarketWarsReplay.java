package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.MarketWarsSessions.Phase.CLOSED;
import static com.markews.data_ingestion.upstox.MarketWarsSessions.Phase.LIVE;
import static com.markews.data_ingestion.upstox.MarketWarsSessions.Phase.PRE_OPEN;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;

import com.markews.data_ingestion.service.BitcoinMarketStreamService.OrderedChannel;

final class MarketWarsReplay {
    private static final LocalDate DATE = LocalDate.of(2026, 11, 23);
    private static final long OPEN = MarketWarsSessions.at(DATE, LocalTime.of(9, 15));
    private static final int DURATION = 86;
    private static final long CLOSE = OPEN + DURATION * 1_000L;
    private static final BigDecimal PREVIOUS = new BigDecimal("24995.00");
    private static final String[] ACCEPTANCE = {
        "25000.00", "25000.65", "25002.00", "25005.50", "25003.25", "25003.25", null, "25010.00"
    };
    private static final int[] FOLLOW_UP = { 80, -120, -360, -144, 0, 72, 160, 324, -80, -170, 0, 60, 137, 240 };
    private static final MarketWarsSessions.Schedule SCHEDULE = new MarketWarsSessions.Schedule(DATE,
            List.of(new MarketWarsSessions.Window(OPEN, CLOSE)), false);

    private final long startsAt;
    private final long allowance;
    final OrderedChannel channel;
    private final MarketWarsEngine engine;
    private int played;
    private int cents = 2_501_000;
    private long revision;
    private long last = Long.MIN_VALUE;

    MarketWarsReplay(long startsAt, MarketWarsEngine.Rules rules, OrderedChannel channel) {
        this.startsAt = startsAt + 1_000;
        this.allowance = rules.lateMillis();
        this.channel = channel;
        engine = new MarketWarsEngine("replay:NSE_INDEX|Nifty 50", DATE, OPEN, rules, true, null);
    }

    void tick(long wallClock) {
        long now = Math.min(CLOSE + allowance, OPEN + wallClock - startsAt);
        while (played + 1 < DURATION && OPEN + (played + 1) * 1_000L <= now) {
            int second = ++played;
            var price = observation(second);
            if (price != null) {
                long time = OPEN + second * 1_000L;
                engine.observe(time, price, time);
            }
        }
        var changes = engine.advance(now, CLOSE);
        long tick = MarketWarsEngine.second(now - allowance);
        if (last != tick || wallClock % 15_000 < 200 && now >= CLOSE + allowance) {
            last = tick;
            channel.publish("battle", new MarketWarsStream.Update(frame(now), changes.attacks(), changes.hits(), changes.candles()));
        }
    }

    MarketWarsStream.Snapshot snapshot(long wallClock) {
        return MarketWarsStream.snapshot(frame(Math.min(CLOSE + allowance, OPEN + wallClock - startsAt)), engine);
    }

    private MarketWarsStream.Frame frame(long now) {
        var phase = now < OPEN ? PRE_OPEN : now < CLOSE + allowance ? LIVE : CLOSED;
        var bar = engine.day();
        return MarketWarsStream.frame(++revision, DATE, phase, "REPLAY", Math.max(OPEN, Math.min(now, CLOSE)),
                SCHEDULE, engine, engine.price(), PREVIOUS, bar == null ? null : bar.open(),
                bar == null ? null : bar.high(), bar == null ? null : bar.low());
    }

    private BigDecimal observation(int second) {
        if (second <= ACCEPTANCE.length) {
            var value = ACCEPTANCE[second - 1];
            return value == null ? null : new BigDecimal(value);
        }
        if (second % 17 == 0 || second % 23 == 0) return null;
        cents += FOLLOW_UP[(second - ACCEPTANCE.length - 1) % FOLLOW_UP.length];
        return BigDecimal.valueOf(cents, 2);
    }
}
