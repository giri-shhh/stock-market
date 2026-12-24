package com.markews.data_ingestion.upstox;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.TreeMap;

final class MarketWarsEngine {
    static final int EVENT_LIMIT = 60;
    private static final int POWER_SECONDS = 60;

    enum Side { BULL, BEAR, NONE }
    enum Move { JAB, STRIKE, HEAVY, GUARD, IDLE }

    record Rules(BigDecimal strike, BigDecimal heavy, long lateMillis) {
        Rules {
            if (strike.signum() <= 0 || heavy.compareTo(strike) <= 0 || lateMillis < 0 || lateMillis > 2_000) {
                throw new IllegalArgumentException("Invalid Market Wars thresholds or tick allowance");
            }
        }
    }

    record Event(String id, long timestamp, BigDecimal price, BigDecimal delta, Side side, Move move,
                 boolean combo, int bulls, int bears) {}
    record Power(int bull, int bear) {}
    record Hit(long minute, Side side, int count, boolean combo) {}
    record Candle(long start, BigDecimal open, BigDecimal high, BigDecimal low, BigDecimal close) {
        Candle with(BigDecimal price) {
            return new Candle(start, open, high.max(price), low.min(price), price);
        }
    }
    record Delta(long second, BigDecimal value) {}
    record Advance(List<Event> attacks, List<Hit> hits, List<Candle> candles, boolean checkpoint) {}
    record Checkpoint(long since, long through, long lastFresh, BigDecimal price, int bulls, int bears,
                      Side streakSide, int streak, List<Delta> deltas, List<Event> events, List<Hit> hits,
                      Candle minute, Candle day) {}
    private record Tick(long timestamp, BigDecimal price) {}
    private record HitKey(long minute, Side side) {}

    private final String instrument;
    private final LocalDate date;
    private final long since;
    private final Rules rules;
    private final boolean keepCandles;
    private final TreeMap<Long, Tick> pending = new TreeMap<>();
    private final ArrayDeque<Delta> deltas = new ArrayDeque<>();
    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private final LinkedHashMap<HitKey, Hit> hits = new LinkedHashMap<>();
    private final TreeMap<Long, Candle> candles = new TreeMap<>();
    private long through;
    private long lastFresh = Long.MIN_VALUE;
    private BigDecimal price;
    private int bulls;
    private int bears;
    private Side streakSide = Side.NONE;
    private int streak;
    private Event action;
    private Candle minute;
    private Candle day;

    MarketWarsEngine(String instrument, LocalDate date, long since, Rules rules, boolean keepCandles,
                     Checkpoint saved) {
        this.instrument = instrument;
        this.date = date;
        this.since = saved == null ? since : saved.since();
        this.rules = rules;
        this.keepCandles = keepCandles;
        through = saved == null ? second(since) - 1 : saved.through();
        if (saved != null) {
            lastFresh = saved.lastFresh();
            price = saved.price();
            bulls = saved.bulls();
            bears = saved.bears();
            streakSide = saved.streakSide();
            streak = saved.streak();
            deltas.addAll(saved.deltas());
            events.addAll(saved.events());
            saved.hits().forEach(hit -> hits.put(new HitKey(hit.minute(), hit.side()), hit));
            minute = saved.minute();
            day = saved.day();
        }
    }

    boolean observe(long timestamp, BigDecimal value, long received) {
        long second = second(timestamp);
        if (value == null || value.signum() <= 0 || second <= through || second < second(since)
                || second <= watermark(received) || timestamp > received + 500) return false;
        var tick = pending.get(second);
        // A repeated exchange timestamp identifies the same observation.
        if (tick != null && tick.timestamp() >= timestamp) return false;
        pending.put(second, new Tick(timestamp, money(value)));
        return true;
    }

    Advance advance(long now, long endExclusive) {
        long cutoff = Math.min(watermark(now), second(endExclusive - 1));
        var attacks = new ArrayList<Event>();
        var changedHits = new LinkedHashMap<HitKey, Hit>();
        var changedCandles = new TreeMap<Long, Candle>();
        boolean fresh = false;
        while (!pending.isEmpty() && pending.firstKey() <= cutoff) {
            var next = pending.pollFirstEntry();
            var bucket = next.getKey();
            var value = next.getValue().price();
            var delta = bucket == lastFresh + 1 ? value.subtract(price) : null;
            var side = delta == null || delta.signum() == 0 ? Side.NONE : delta.signum() > 0 ? Side.BULL : Side.BEAR;
            if (side == Side.NONE) {
                streak = 0;
            } else {
                streak = side == streakSide ? streak + 1 : 1;
                if (side == Side.BULL) bulls++;
                else bears++;
            }
            streakSide = side;
            price = value;
            lastFresh = bucket;
            fresh = true;
            boolean combo = streak > 0 && streak % 3 == 0;
            var move = side == Side.NONE ? Move.GUARD : magnitude(delta.abs());
            action = event(bucket, delta, side, move, combo);
            if (side != Side.NONE) {
                events.addLast(action);
                if (events.size() > EVENT_LIMIT) events.removeFirst();
                attacks.add(action);
                if (move == Move.HEAVY || combo) {
                    var key = new HitKey(bucket / 60 * 60_000, side);
                    var prior = hits.get(key);
                    var hit = new Hit(key.minute(), side, prior == null ? 1 : prior.count() + 1,
                            combo || prior != null && prior.combo());
                    hits.put(key, hit);
                    changedHits.put(key, hit);
                }
            }
            if (delta != null) deltas.addLast(new Delta(bucket, delta));
            long start = bucket / 60 * 60_000;
            minute = minute == null || minute.start() != start ? candle(start, value) : minute.with(value);
            day = day == null ? candle(start, value) : day.with(value);
            if (keepCandles) {
                candles.put(start, minute);
                changedCandles.put(start, minute);
            }
        }
        if (cutoff > through && cutoff != lastFresh) {
            streak = 0;
            streakSide = Side.NONE;
            action = event(cutoff, null, Side.NONE, Move.IDLE, false);
        }
        through = Math.max(through, cutoff);
        while (!deltas.isEmpty() && deltas.getFirst().second() <= through - POWER_SECONDS) deltas.removeFirst();
        return new Advance(List.copyOf(attacks), List.copyOf(changedHits.values()), List.copyOf(changedCandles.values()), fresh);
    }

    Power power() {
        if (deltas.isEmpty()) return null;
        BigDecimal positive = BigDecimal.ZERO;
        BigDecimal total = BigDecimal.ZERO;
        for (var delta : deltas) {
            total = total.add(delta.value().abs());
            if (delta.value().signum() > 0) positive = positive.add(delta.value());
        }
        int bull = total.signum() == 0 ? 50 : positive.movePointRight(2).divide(total, 0, RoundingMode.HALF_UP).intValueExact();
        return new Power(bull, 100 - bull);
    }

    Checkpoint checkpoint() {
        return new Checkpoint(since, through, lastFresh, price, bulls, bears, streakSide, streak,
                List.copyOf(deltas), events(), hits(), minute, day);
    }

    private Event event(long second, BigDecimal delta, Side side, Move move, boolean combo) {
        return new Event(instrument + "/" + date + "/" + second, second * 1_000,
                move == Move.IDLE ? null : price, delta, side, move, combo, bulls, bears);
    }

    private Move magnitude(BigDecimal delta) {
        if (delta.compareTo(rules.strike()) < 0) return Move.JAB;
        return delta.compareTo(rules.heavy()) < 0 ? Move.STRIKE : Move.HEAVY;
    }

    private long watermark(long now) {
        return second(now - rules.lateMillis()) - 1;
    }

    static long second(long millis) { return Math.floorDiv(millis, 1_000); }
    static BigDecimal money(BigDecimal value) { return value == null ? null : value.setScale(2, RoundingMode.HALF_UP); }
    private static Candle candle(long start, BigDecimal value) { return new Candle(start, value, value, value, value); }

    List<Event> events() { return List.copyOf(events); }
    List<Hit> hits() { return List.copyOf(hits.values()); }
    List<Candle> candles() { return List.copyOf(candles.values()); }
    Event action() { return action; }
    int bulls() { return bulls; }
    int bears() { return bears; }
    long since() { return since; }
    long lastFresh() { return lastFresh; }
    BigDecimal price() { return price; }
    Candle day() { return day; }
    LocalDate date() { return date; }
}
