package com.markews.data_ingestion.upstox;

import static com.markews.data_ingestion.upstox.MarketWarsSessions.Phase.LOADING;
import static com.markews.data_ingestion.upstox.MarketWarsSessions.date;
import static com.markews.data_ingestion.upstox.MarketWarsEngine.money;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import com.markews.data_ingestion.marketevents.MarketEventRepository;
import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.MarketWarsSessions.Schedule;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
class MarketWarsLive {
    private static final Logger LOG = LoggerFactory.getLogger(MarketWarsLive.class);

    private final UpstoxMarkets market;
    private final UpstoxClient client;
    private final UpstoxIndices indices;
    private final MarketEventRepository calendar;
    private final MarketWarsStore store;
    private final BitcoinMarketStreamService stream;
    private final BitcoinMarketStreamService.OrderedChannel live;
    private final Instrument instrument;
    private final MarketWarsEngine.Rules rules;
    private final Map<Long, MarketWarsReplay> replays = new HashMap<>();
    private final AtomicReference<PendingSave> pendingSave = new AtomicReference<>();

    // The exchange clock must keep advancing while REST or MongoDB is slow.
    private final java.util.concurrent.ScheduledExecutorService worker = Executors.newScheduledThreadPool(3, task -> {
        var thread = new Thread(task, "market-wars");
        thread.setDaemon(true);
        return thread;
    });
    private MarketWarsEngine engine;
    private Schedule schedule;
    private MarketWarsStream.Frame current;
    private long revision;
    private long lastPublish = Long.MIN_VALUE;
    private LocalDate displayDate;
    private BigDecimal previousClose;
    private Bar settled;
    private UpstoxIndices.Summary summary;

    // Only the market reference worker reads these fields.
    private Schedule cachedSchedule;
    private boolean exchangeConfirmed;
    private LocalDate restoredDate;
    private Bar lastSettled;
    private LocalDate closeFetchDate;
    private long lastCloseFetch;

    MarketWarsLive(UpstoxMarkets market, UpstoxClient client, UpstoxIndices indices, MarketEventRepository calendar,
                   MarketWarsStore store, BitcoinMarketStreamService stream,
                   @Value("${market-wars.strike-points:1}") BigDecimal strike,
                   @Value("${market-wars.heavy-points:3}") BigDecimal heavy,
                   @Value("${market-wars.late-tick-ms:250}") long allowance) {
        this.market = market;
        this.client = client;
        this.indices = indices;
        this.calendar = calendar;
        this.store = store;
        this.stream = stream;
        instrument = market.marketWarsInstrument();
        live = stream.orderedChannel();
        rules = new MarketWarsEngine.Rules(strike, heavy, allowance);
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        market.observeMarketWars(this::observe);
        worker.scheduleAtFixedRate(() -> safely("clock", this::tick), 0, 100, TimeUnit.MILLISECONDS);
        worker.scheduleWithFixedDelay(() -> safely("session reference", this::refreshReferences), 0, 25, TimeUnit.SECONDS);
        worker.scheduleWithFixedDelay(() -> safely("checkpoint", this::save), 0, 500, TimeUnit.MILLISECONDS);
    }

    synchronized SseEmitter subscribe(Long replayStart) {
        long now = System.currentTimeMillis();
        if (replayStart != null) {
            var replay = replays.computeIfAbsent(replayStart,
                    start -> new MarketWarsReplay(start, rules, stream.orderedChannel()));
            replay.tick(now);
            return replay.channel.subscribe(replay.snapshot(now));
        }
        if (current == null) publish(now);
        return live.subscribe(MarketWarsStream.snapshot(current, engineFor(date(now))));
    }

    private synchronized void observe(UpstoxMarkets.MarketWarsTick tick) {
        long timestamp = tick.time().toEpochMilli();
        long received = tick.receivedAt().toEpochMilli();
        if (engine == null || schedule == null || !engine.date().equals(schedule.date())
                || !schedule.date().equals(date(timestamp)) || !schedule.tradesAt(timestamp)
                || !schedule.date().equals(date(received))) return;
        var status = market.niftyMarket(tick.receivedAt());
        if (schedule.tradesAt(received)
                && (status == UpstoxMarketState.Market.PRE_OPEN || status == UpstoxMarketState.Market.CLOSED)) return;
        engine.observe(timestamp, tick.price(), received);
    }

    private synchronized void tick() {
        long now = System.currentTimeMillis();
        replays.values().removeIf(replay -> !replay.channel.hasSubscribers());
        replays.values().forEach(replay -> replay.tick(now));
        publish(now);
    }

    private void publish(long now) {
        var today = date(now);
        var active = engineFor(today);
        var changes = active != null && active.date().equals(today) && schedule.close() > 0
                ? active.advance(now, schedule.close()) : null;
        if (changes != null && changes.checkpoint()) {
            pendingSave.set(new PendingSave(active.date(), active.checkpoint()));
        }

        long second = MarketWarsEngine.second(now - rules.lateMillis());
        if (second == lastPublish && (changes == null || !changes.checkpoint())) return;
        lastPublish = second;
        if (schedule == null || !schedule.date().equals(today)) {
            var pending = new Schedule(today, List.of(), false);
            current = MarketWarsStream.frame(++revision, today, LOADING, market.marketWarsConnection().name(), now,
                    pending, null, null, null, null, null, null);
        } else {
            var phase = schedule.phase(now, settled != null, market.niftyMarket(Instant.ofEpochMilli(now)));
            if (schedule.windows().isEmpty() && displayDate.isBefore(today) && settled == null) {
                phase = MarketWarsSessions.Phase.AWAITING_CLOSE;
            }
            var quote = instrument == null ? null : market.stockQuote(instrument).quotes().getFirst();
            var candles = instrument == null ? null : market.candles(instrument.id());
            boolean matching = quote != null && displayDate.equals(quote.session());
            var baseline = previousClose != null ? previousClose
                    : candles != null && displayDate.equals(candles.session()) ? candles.previousClose() : null;
            var price = settled != null ? settled.close() : active != null && active.price() != null ? active.price()
                    : matching && phase != MarketWarsSessions.Phase.PRE_OPEN ? quote.value() : null;
            var open = settled != null ? settled.open() : summary == null ? null : summary.open();
            var high = settled != null ? settled.high() : summary == null ? null : summary.high();
            var low = settled != null ? settled.low() : summary == null ? null : summary.low();
            current = MarketWarsStream.frame(++revision, displayDate, phase, market.marketWarsConnection().name(), now,
                    schedule, active, money(price), money(baseline), open, high, low);
        }
        if (live.hasSubscribers()) live.publish("battle", new MarketWarsStream.Update(current,
                changes == null ? List.of() : changes.attacks(), changes == null ? List.of() : changes.hits(), List.of()));
    }

    private MarketWarsEngine engineFor(LocalDate today) {
        return schedule == null || !schedule.date().equals(today) ? null : engine;
    }

    private void refreshReferences() {
        long now = System.currentTimeMillis();
        var today = date(now);
        if (cachedSchedule == null || !cachedSchedule.date().equals(today)) {
            cachedSchedule = MarketWarsSessions.fallback(today, reviewedHoliday(today));
            exchangeConfirmed = false;
            lastSettled = null;
            lastCloseFetch = 0;
        }
        if (!exchangeConfirmed && client.enabled() && market.requestsAllowed()) {
            try {
                cachedSchedule = MarketWarsSessions.fromExchange(today, client.exchangeTimings(today));
                exchangeConfirmed = true;
            } catch (UpstoxClient.ProviderResponse failure) {
                if (failure.status == 429) market.providerFailure(failure);
            } catch (IOException failure) {
                LOG.debug("Market Wars is using the reviewed exchange calendar");
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return;
            }
        }

        var bars = instrument == null ? List.<Bar>of() : indices.daily(instrument.id());
        var shown = today;
        if (cachedSchedule.windows().isEmpty()) {
            var recent = bars.stream().filter(bar -> date(bar.start()).isBefore(today)).reduce((first, next) -> next).orElse(null);
            if (recent != null) {
                shown = date(recent.start());
                if (lastSettled == null || date(lastSettled.start()).isBefore(shown)) lastSettled = recent;
            }
            if (instrument != null) {
                var quoteSession = market.stockQuote(instrument).quotes().getFirst().session();
                var candleSession = market.candles(instrument.id()).session();
                for (var candidate : new LocalDate[] { quoteSession, candleSession }) {
                    if (candidate != null && candidate.isBefore(today) && (shown.equals(today) || candidate.isAfter(shown))) {
                        shown = candidate;
                    }
                }
            }
        }
        if ((shown.isBefore(today) || cachedSchedule.close() > 0 && now >= cachedSchedule.close() + 60_000)
                && (lastSettled == null || !date(lastSettled.start()).equals(shown))) {
            refreshOfficial(shown, now);
        }

        var displayed = shown;
        var baseline = bars.stream().filter(bar -> date(bar.start()).isBefore(displayed)).reduce((first, next) -> next)
                .map(Bar::close).orElse(null);
        MarketWarsEngine.Checkpoint saved = null;
        boolean restore = instrument != null && !displayed.equals(restoredDate);
        if (restore) {
            try {
                saved = store.load(instrument.instrumentKey(), displayed);
            } catch (RuntimeException failure) {
                LOG.warn("Market Wars checkpoint could not be read");
            }
            restoredDate = displayed;
        }
        configure(cachedSchedule, displayed, baseline, lastSettled, restore, saved);

        if (instrument != null && (lastSettled == null || !date(lastSettled.start()).equals(displayed))
                && (displayed.isBefore(today) || now >= cachedSchedule.open() && cachedSchedule.close() > 0)) {
            var latest = indices.summary(instrument.id());
            if (latest != null && (displayed.equals(latest.session())
                    || latest.session() == null && latest.timestamp() != null && displayed.equals(date(latest.timestamp())))) {
                setSummary(displayed, latest);
            }
        }
    }

    private void refreshOfficial(LocalDate date, long now) {
        if (instrument == null || !client.enabled() || !market.requestsAllowed()
                || date.equals(closeFetchDate) && now - lastCloseFetch < 60_000) return;
        closeFetchDate = date;
        lastCloseFetch = now;
        try {
            var official = client.indexDay(instrument, date);
            if (official != null) lastSettled = official;
        } catch (UpstoxClient.ProviderResponse failure) {
            if (failure.status == 429) market.providerFailure(failure);
        } catch (IOException failure) {
            LOG.debug("Market Wars is waiting for the daily close");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private boolean reviewedHoliday(LocalDate date) {
        try {
            return calendar.nseHoliday(date);
        } catch (RuntimeException failure) {
            LOG.debug("Reviewed NSE holidays unavailable");
            return false;
        }
    }

    private synchronized void configure(Schedule next, LocalDate session, BigDecimal baseline, Bar official,
                                        boolean restore, MarketWarsEngine.Checkpoint saved) {
        if (!session.equals(displayDate)) summary = null;
        schedule = next;
        displayDate = session;
        previousClose = baseline;
        settled = official != null && date(official.start()).equals(session) ? official : null;
        if (instrument == null) return;
        long now = System.currentTimeMillis();
        boolean trading = next.close() > now;
        if ((restore || engine == null || !engine.date().equals(session)) && (trading || saved != null)) {
            engine = new MarketWarsEngine(instrument.instrumentKey(), session, Math.max(next.open(), now), rules, false, saved);
        } else if (!trading && engine != null && !engine.date().equals(session)) {
            engine = null;
        }
    }

    private synchronized void setSummary(LocalDate session, UpstoxIndices.Summary next) {
        if (session.equals(displayDate)) summary = next;
    }

    private void save() {
        var checkpoint = pendingSave.get();
        if (checkpoint == null || instrument == null) return;
        store.save(instrument.instrumentKey(), checkpoint.date(), checkpoint.state());
        pendingSave.compareAndSet(checkpoint, null);
    }

    private static void safely(String operation, Runnable task) {
        try {
            task.run();
        } catch (RuntimeException failure) {
            LOG.warn("Market Wars {} failed ({})", operation, failure.getClass().getSimpleName());
        }
    }

    @PreDestroy
    void stop() {
        market.observeMarketWars(tick -> {});
        worker.shutdownNow();
    }

    private record PendingSave(LocalDate date, MarketWarsEngine.Checkpoint state) {}
}
