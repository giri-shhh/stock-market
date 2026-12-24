package com.markews.data_ingestion.upstox;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.List;

final class MarketWarsStream {
    enum Leader { BULLS, BEARS, TIED }

    record Frame(long revision, LocalDate session, MarketWarsSessions.Phase phase, String connection, long clock,
                 long opensAt, long closesAt, Long since, Long asOf, BigDecimal price, BigDecimal previousClose,
                 BigDecimal change, BigDecimal changePercent, BigDecimal open, BigDecimal high, BigDecimal low,
                 Leader leader, MarketWarsEngine.Power power, Integer bulls, Integer bears, MarketWarsEngine.Event action) {}
    record Snapshot(Frame frame, List<MarketWarsEngine.Event> events, List<MarketWarsEngine.Hit> hits,
                    List<MarketWarsEngine.Candle> candles) {}
    record Update(Frame frame, List<MarketWarsEngine.Event> events, List<MarketWarsEngine.Hit> hits,
                  List<MarketWarsEngine.Candle> candles) {}

    static Frame frame(long revision, LocalDate date, MarketWarsSessions.Phase phase, String connection, long now,
                       MarketWarsSessions.Schedule schedule, MarketWarsEngine engine, BigDecimal price,
                       BigDecimal previous, BigDecimal open, BigDecimal high, BigDecimal low) {
        var change = price == null || previous == null ? null : price.subtract(previous);
        var percent = change == null ? null : change.movePointRight(2).divide(previous, 6, RoundingMode.HALF_UP);
        var leader = change == null ? null : change.signum() > 0 ? Leader.BULLS : change.signum() < 0 ? Leader.BEARS : Leader.TIED;
        Long since = engine == null || engine.since() <= schedule.open() && schedule.open() > 0 ? null : engine.since();
        var last = engine == null || engine.lastFresh() == Long.MIN_VALUE ? null : engine.lastFresh() * 1_000;
        return new Frame(revision, date, phase, connection, now, schedule.open(), schedule.close(), since, last, price,
                previous, change, percent, open, high, low, leader,
                engine == null || phase != MarketWarsSessions.Phase.LIVE ? null : engine.power(),
                engine == null ? null : engine.bulls(), engine == null ? null : engine.bears(),
                engine == null || phase != MarketWarsSessions.Phase.LIVE ? null : engine.action());
    }

    static Snapshot snapshot(Frame frame, MarketWarsEngine engine) {
        return engine == null ? new Snapshot(frame, List.of(), List.of(), List.of())
                : new Snapshot(frame, engine.events(), engine.hits(), engine.candles());
    }
}
