package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.locks.ReentrantLock;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class MutualFundService {
    private static final Duration FACTS_TTL = Duration.ofDays(7);
    private static final Duration HISTORY_TTL = Duration.ofHours(2);
    private final MfNavClient client;
    private final MutualFundStore store;
    private final ReentrantLock[] locks = IntStream.range(0, 64).mapToObj(index -> new ReentrantLock())
        .toArray(ReentrantLock[]::new);

    MutualFundService(MfNavClient client, MutualFundStore store) {
        this.client = client;
        this.store = store;
    }

    Detail detail(int code) {
        var lock = locks[code % locks.length];
        lock.lock();
        try {
            return loadDetail(code);
        } finally {
            lock.unlock();
        }
    }

    private Detail loadDetail(int code) {
        var scheme = store.find(code);
        var now = Instant.now();
        if (scheme == null) {
            try {
                var metadata = client.findScheme(code);
                if (metadata == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Mutual fund not found");
                store.ensureIndexes();
                store.saveMetadata(List.of(new Listing(metadata, null, null)), false);
                scheme = store.find(code);
            } catch (MfNavClient.Failure failure) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Mutual fund data is unavailable");
            }
        }

        boolean cached = false;
        if (expired(scheme.historyFetchedAt(), now, HISTORY_TTL) || historyMissingLatest(scheme)) {
            try {
                store.ensureIndexes();
                var from = scheme.historyThrough() == null ? null
                    : LocalDate.parse(scheme.historyThrough()).minusDays(MutualFundSync.OVERLAP_DAYS);
                store.saveHistory(code, client.history(code, from), now);
                scheme = store.find(code);
            } catch (MfNavClient.Failure failure) {
                cached = true;
            }
        }
        if (expired(scheme.factsFetchedAt(), now, FACTS_TTL)) {
            try {
                store.ensureIndexes();
                store.saveFacts(code, client.detail(code), now);
                scheme = store.find(code);
            } catch (MfNavClient.Failure failure) {
                cached = true;
            }
        }
        return assemble(scheme, cached);
    }

    private Detail assemble(Scheme scheme, boolean cached) {
        var through = scheme.navDate();
        var checkedThrough = scheme.historyThrough();
        List<Observation> verified = checkedThrough == null ? List.of()
            : store.history(scheme.schemeCode(), null, checkedThrough);
        var recentFrom = checkedThrough == null && through != null
            ? LocalDate.parse(through).minusDays(MutualFundSync.OVERLAP_DAYS - 1).toString() : checkedThrough;
        var recent = through == null || through.equals(checkedThrough) ? List.<Observation>of()
            : store.history(scheme.schemeCode(), recentFrom, through).stream()
                .filter(point -> checkedThrough == null || point.navDate().compareTo(checkedThrough) > 0).toList();
        var history = Stream.concat(verified.stream(), recent.stream()).toList();
        boolean complete = checkedThrough != null && checkedThrough.equals(through) && !verified.isEmpty();
        var performance = complete ? MutualFundAnalytics.calculate(verified, scheme.option())
            : new Performance(scheme.oneYear(), null, null, null, null);
        if (complete && (!Objects.equals(scheme.oneYear(), performance.oneYear())
            || !Objects.equals(scheme.risk(), performance.risk()))) store.cacheAnalytics(verified.getLast(), performance);
        var fund = Row.from(scheme);
        if (complete && verified.size() > 1) {
            var change = MutualFundAnalytics.change(fund.nav(), verified.get(verified.size() - 2).nav());
            fund = new Row(fund.schemeCode(), fund.name(), fund.fundHouse(), fund.isin(), fund.reinvestIsin(),
                fund.category(), fund.subcategory(), fund.plan(), fund.option(), fund.active(), fund.navDate(),
                fund.nav(), change, performance.oneYear());
        }
        var peers = MutualFundAnalytics.peers(store.comparableRisks(scheme, performance.risk()));
        return new Detail(fund, scheme.facts(), history.stream().map(point -> new Point(point.navDate(), point.nav())).toList(),
            performance, peers, cached);
    }

    private static boolean expired(Instant checked, Instant now, Duration ttl) {
        return checked == null || checked.plus(ttl).isBefore(now);
    }

    private static boolean historyMissingLatest(Scheme scheme) {
        return scheme.navDate() != null && (scheme.historyThrough() == null
            || scheme.navDate().compareTo(scheme.historyThrough()) > 0);
    }
}
