package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.TraceTasks;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static com.markews.data_ingestion.portfolio.PortfolioReadModel.*;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.stream.Collectors;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed.Mark;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class PortfolioService {
    record ScopeStatus(Scope scope, String method, String status, Instant lastSuccess, Instant lastAttempt,
            SyncFailure failure, Instant retryAt) {}
    record ConnectionView(Broker provider, String label, String accountId, String custody, boolean refreshable,
            IndmoneyOAuth.Status indmoneyUs, List<ScopeStatus> scopes) {}
    record Dashboard(Summary summary, Allocation allocation, List<HoldingView> holdings,
            List<PositionView> positions, List<ConnectionView> connections) {}
    record HistoryPoint(String date, String equity, boolean partial) {}
    record Preview(String id, boolean confirmable, boolean duplicate, String account, List<PortfolioCsv.Row> rows) {}
    record Receipt(String status, int rows, Instant confirmedAt) {}
    record RefreshResult(int succeeded, int failed, boolean inProgress, int deferred) {}
    private record CurrentValuation(BigDecimal equity, boolean partial) {}
    private record State(List<StoredScope> scopes, List<Statement> statements, List<ConnectionView> connections,
            Coverage coverage) {}
    private record Job(PortfolioAccess.Connection connection, Scope scope, GrowwCredentials growwCredentials) {}

    private static final org.slf4j.Logger LOG = LoggerFactory.getLogger(PortfolioService.class);
    private final PortfolioAccess access;
    private final PortfolioStore store;
    private final PortfolioProviders providers;
    private final IndmoneyOAuth indmoneyOAuth;
    private final IndmoneyUsHoldings indmoneyUsHoldings;
    private final Set<String> refreshing = ConcurrentHashMap.newKeySet();
    private final Set<String> initialized = ConcurrentHashMap.newKeySet();

    PortfolioService(PortfolioAccess access, PortfolioStore store, PortfolioProviders providers,
            IndmoneyOAuth indmoneyOAuth, IndmoneyUsHoldings indmoneyUsHoldings) {
        this.access = access;
        this.store = store;
        this.providers = providers;
        this.indmoneyOAuth = indmoneyOAuth;
        this.indmoneyUsHoldings = indmoneyUsHoldings;
    }

    private void ready(PortfolioAccess.Owner owner) {
        store.ensureIndexes();
        if (initialized.contains(owner.id())) return;
        synchronized (initialized) {
            if (!initialized.contains(owner.id())) {
                var now = Instant.now();
                for (var connection : owner.accounts()) store.register(owner.id(), connection.account(), now);
                if (owner.demo()) PortfolioDemo.seed(store, owner.id(), now);
                initialized.add(owner.id());
            }
        }
    }

    Dashboard dashboard(PortfolioAccess.Owner owner) {
        var now = Instant.now();
        var state = state(owner, now);
        var sources = reconcile(state.scopes, state.statements);
        if (!owner.demo()) {
            var isins = sources.stream().map(Source::row).filter(row -> scope(row.asset()) == Scope.EQUITIES)
                    .map(Holding::instrumentId).collect(Collectors.toSet());
            var marks = providers.equityMarks(isins);
            sources = sources.stream().map(source -> withMarketData(source, marks, now)).toList();
        }
        var view = calculate(sources, state.scopes, state.coverage, Instant.now(), owner.demo(), this::marketQuote);
        return new Dashboard(view.summary(), view.allocation(), view.holdings(), view.positions(), state.connections);
    }

    private Source withMarketData(Source source, Map<String, Mark> equityMarks, Instant now) {
        var row = source.row();
        boolean liveGroww = source.account().broker() == Broker.GROWW && !source.imported();
        Quote price = liveGroww ? null : row.price();
        Quote fx = row.fx();
        var pnl = liveGroww ? null : row.dayPnl();
        if (row.asset() == Asset.CRYPTO_SPOT && "INR".equals(row.currency()) && row.instrumentId().startsWith("CRYPTO:")) {
            price = latest(price, providers.cryptoMark(row.instrumentId().substring(7)));
            if (price != row.price()) pnl = null;
        } else if (row.asset() == Asset.US_STOCK && "USD".equals(row.currency())) {
            price = latest(price, providers.usMark(row.instrumentId()));
            if (price != row.price()) pnl = null;
        } else if (row.asset() == Asset.INDIAN_STOCK || row.asset() == Asset.COMMODITY_ETF) {
            var cached = source.account().broker() == Broker.UPSTOX && !source.imported()
                    ? providers.marketMark(row.providerId()) : null;
            if (cached == null || Boolean.TRUE.equals(cached.quote().stale())
                    || cached.quote().at().isBefore(now.minus(Duration.ofDays(4)))) {
                var byIsin = equityMarks.get(row.instrumentId());
                if (byIsin != null && (cached == null || !byIsin.quote().at().isBefore(cached.quote().at()))) cached = byIsin;
            }
            if (cached != null && latest(price, cached.quote()) == cached.quote()) {
                price = cached.quote();
                pnl = cached.previousClose() == null ? null : price.value().subtract(cached.previousClose()).multiply(row.quantity());
            }
        }
        if ("USD".equals(row.currency())) {
            var cached = providers.marketMark("usd-inr");
            if (cached != null) fx = latest(fx, cached.quote());
        } else if ("USDT".equals(row.currency())) {
            fx = latest(fx, providers.cryptoMark("USDT"));
        }
        if (price == row.price() && fx == row.fx()) return source;
        // A changed FX rate cannot establish foreign day P&L.
        if (fx != row.fx()) pnl = null;
        return new Source(source.account(), source.asOf(), new Holding(row.providerId(), row.instrumentId(), row.name(),
                row.asset(), row.folio(), row.currency(), row.quantity(), price, fx, row.cost(), row.pledged(), pnl, row.mtf(),
                row.groww()),
                source.imported());
    }

    private Quote marketQuote(String key) {
        if (key == null) return null;
        var cached = providers.marketMark(key);
        return cached == null ? null : cached.quote();
    }

    private State state(PortfolioAccess.Owner owner, Instant now) {
        ready(owner);
        var scopes = store.scopes(owner.id());
        var statements = store.statements(owner.id());
        var configured = new HashMap<Account, PortfolioAccess.Connection>();
        var imported = new HashMap<ScopeKey, Statement>();
        var live = new HashMap<ScopeKey, StoredScope>();
        var accounts = new LinkedHashSet<>(store.accounts(owner.id()));
        for (var connection : owner.accounts()) {
            accounts.add(connection.account());
            configured.put(connection.account(), connection);
        }
        for (var scope : scopes) {
            accounts.add(scope.account());
            live.put(new ScopeKey(scope.account(), scope.scope()), scope);
        }
        for (var statement : statements) {
            accounts.add(statement.account());
            for (var scope : statement.coveredScopes()) {
                imported.putIfAbsent(new ScopeKey(statement.account(), scope), statement);
            }
        }
        var connections = new ArrayList<ConnectionView>();
        boolean fundsPartial = accounts.isEmpty();
        boolean holdingsPartial = accounts.isEmpty();
        boolean positionsPartial = accounts.isEmpty();
        boolean failed = false;
        boolean stale = false;
        for (var broker : Broker.values()) {
            var brokerAccounts = accounts.stream().filter(account -> account.broker() == broker)
                    .sorted(Comparator.comparing(Account::code)).toList();
            if (brokerAccounts.isEmpty()) brokerAccounts = List.of(new Account(broker, "default"));
            for (var account : brokerAccounts) {
                boolean exists = accounts.contains(account);
                var connection = configured.get(account);
                boolean enabled = connection != null && providers.enabled(connection);
                var blocked = enabled && broker == Broker.GROWW
                        ? growwBlock(scopes, account, access.growwCredentials(connection).manualFingerprint(), now) : null;
                var usStatus = indmoneyOAuth.status(owner, account);
                var status = new ArrayList<ScopeStatus>();
                var relevant = new LinkedHashSet<>(relevant(broker));
                imported.keySet().stream().filter(key -> key.account().equals(account)).map(ScopeKey::scope).sorted().forEach(relevant::add);
                for (var scope : relevant) {
                    var key = new ScopeKey(account, scope);
                    var found = live.get(key);
                    var statement = imported.get(key);
                    boolean indmoney = scope == Scope.US_EQUITIES && usStatus != IndmoneyOAuth.Status.UNAVAILABLE;
                    boolean supported = indmoney || PortfolioProviders.supported(broker).contains(scope);
                    boolean scopeEnabled = indmoney ? usStatus == IndmoneyOAuth.Status.CONNECTED : enabled && supported;
                    boolean synced = found != null && found.snapshot() != null;
                    boolean error = found != null && found.failed();
                    boolean aged = synced && old(found.lastSuccess(), now);
                    String method = owner.demo() && synced ? "Demo" : indmoney ? "INDmoney consent" : supported ? "Broker API"
                            : importable(scope) ? "CSV statement" : "Unavailable";
                    var issue = found == null ? null : found.issue();
                    String flag = indmoney && !scopeEnabled ? "Authorization required"
                            : broker == Broker.GROWW && supported && !scopeEnabled && !owner.demo() ? "Credentials required"
                            : issue != null ? growwStatus(issue, blocked)
                            : error ? "Failed" : aged ? "Stale" : synced
                            ? empty(found.snapshot()) ? "Synced · empty" : "Synced"
                            : scopeEnabled ? "Ready to sync" : supported && "Broker API".equals(method)
                                    ? "Credentials required" : importable(scope) ? "Awaiting statement" : "Unsupported";
                    if (statement == null || !"CSV statement".equals(method)) {
                        status.add(new ScopeStatus(scope, method, flag, found == null ? null : found.lastSuccess(),
                                found == null ? null : found.lastAttempt(), issue == null ? null : issue.kind(),
                                issue != null && issue.kind() == SyncFailure.RATE_LIMIT && issue.retryAt().isAfter(now)
                                        ? issue.retryAt() : null));
                    }
                    if (statement != null) {
                        boolean statementOld = statement.snapshot().asOf().isBefore(now.minus(Duration.ofDays(35)));
                        boolean emptyStatement = statement.snapshot().holdings().stream().noneMatch(row -> scope(row.asset()) == scope);
                        status.add(new ScopeStatus(scope, "CSV statement", statementOld ? "Statement is stale"
                                : emptyStatement ? "Statement imported · empty" : "Statement imported",
                                statement.confirmedAt(), null, null, null));
                        aged |= statementOld && !synced;
                    }
                    if (exists) {
                        failed |= error;
                        stale |= aged || synced && error;
                        if (scope == Scope.FUNDS && !synced) fundsPartial = true;
                        if (scope == Scope.POSITIONS && !synced) positionsPartial = true;
                        if (importable(scope) && connection != null && supported && !synced
                                && (!indmoney || scopeEnabled)) holdingsPartial = true;
                    }
                }
                connections.add(new ConnectionView(broker, broker.label, exists ? account.key() : null,
                        exists ? account.code() : null, enabled && (blocked == null || blocked.kind() != SyncFailure.RECONNECT)
                                || usStatus == IndmoneyOAuth.Status.CONNECTED
                                || status.stream().anyMatch(item -> "Demo".equals(item.method())), usStatus, status));
            }
        }
        return new State(scopes, statements, connections,
                new Coverage(holdingsPartial, fundsPartial, positionsPartial, stale, failed, !imported.isEmpty()));
    }

    private static String growwStatus(SyncIssue issue, SyncIssue blocked) {
        return switch (issue.kind()) {
            case RECONNECT -> blocked != null && blocked.kind() == SyncFailure.RECONNECT
                    ? "Reconnect required" : "Sync failed";
            case AUTHORIZATION -> "Groww authorization required";
            case ACCESS -> "Access or subscription required";
            default -> "Sync failed";
        };
    }

    private static SyncIssue growwBlock(List<StoredScope> scopes, Account account, String manualFingerprint, Instant now) {
        SyncIssue rateLimit = null;
        for (var scope : scopes) {
            var issue = scope.issue();
            if (!scope.account().equals(account) || issue == null) continue;
            if (issue.kind() == SyncFailure.RECONNECT && manualFingerprint != null
                    && manualFingerprint.equals(issue.credentialFingerprint())) return issue;
            if (issue.kind() == SyncFailure.RATE_LIMIT && issue.retryAt().isAfter(now)
                    && (rateLimit == null || issue.retryAt().isAfter(rateLimit.retryAt()))) rateLimit = issue;
        }
        return rateLimit;
    }

    private static boolean empty(Snapshot snapshot) {
        return snapshot.funds() == null && snapshot.holdings().isEmpty() && snapshot.positions().isEmpty();
    }

    private static boolean old(Instant instant, Instant now) {
        return instant != null && instant.isBefore(now.minus(Duration.ofDays(2)));
    }

    private static List<Scope> relevant(Broker broker) {
        return switch (broker) {
            case GROWW -> List.of(Scope.EQUITIES, Scope.MUTUAL_FUNDS, Scope.US_EQUITIES, Scope.POSITIONS, Scope.FUNDS);
            case INDMONEY -> List.of(Scope.EQUITIES, Scope.MUTUAL_FUNDS, Scope.US_EQUITIES, Scope.POSITIONS, Scope.FUNDS);
            case COINDCX -> List.of(Scope.CRYPTO_SPOT, Scope.POSITIONS, Scope.FUNDS);
            case UPSTOX -> List.of(Scope.EQUITIES, Scope.MUTUAL_FUNDS, Scope.US_EQUITIES, Scope.POSITIONS, Scope.FUNDS);
        };
    }

    private static boolean importable(Scope scope) { return scope != Scope.POSITIONS && scope != Scope.FUNDS; }

    List<HistoryPoint> history(PortfolioAccess.Owner owner, String range) {
        ready(owner);
        var day = LocalDate.now(IST);
        LocalDate start = switch (range) {
            case "1W" -> day.minusDays(6);
            case "1M" -> day.minusMonths(1);
            case "3M" -> day.minusMonths(3);
            case "1Y" -> day.minusYears(1);
            default -> throw new IllegalArgumentException("Use 1W, 1M, 3M, or 1Y.");
        };
        var stored = store.history(owner.id(), start);
        var current = owner.demo() ? null : valuation(owner);
        var points = new ArrayList<HistoryPoint>();
        for (var point : stored) {
            if (current == null || !day.toString().equals(point.day())) {
                points.add(new HistoryPoint(point.day(), decimal(point.equity()), point.partial()));
            }
        }
        if (current != null) points.add(new HistoryPoint(day.toString(), decimal(current.equity()), current.partial()));
        return points;
    }

    Preview preview(PortfolioAccess.Owner owner, String csv) {
        ready(owner);
        require(csv.length() <= 512_000, "CSV exceeds the 512 KB limit.");
        Instant now = Instant.now();
        var parsed = PortfolioCsv.parse(csv, now);
        if (!parsed.valid()) return new Preview(null, false, false, null, parsed.rows());
        String content = csv.replaceFirst("^\uFEFF", "").replace("\r\n", "\n").stripTrailing();
        String id = HexFormat.of().formatHex(PortfolioAccess.digest(content));
        var stage = store.stage(new Statement(owner.id() + "|" + id, owner.id(), parsed.account(),
                parsed.snapshot(), parsed.coverage(), parsed.lines(), now, null, now.plus(Duration.ofHours(1))));
        if (stage == null) throw new ResponseStatusException(HttpStatus.CONFLICT, "Preview expired. Upload the CSV again.");
        boolean duplicate = stage.confirmedAt() != null;
        var rows = duplicate ? parsed.rows().stream().map(row -> new PortfolioCsv.Row(row.line(), row.instrument(),
                row.quantity(), "DUPLICATE", "Already imported")).toList() : parsed.rows();
        return new Preview(id, !duplicate, duplicate, parsed.account().key(), rows);
    }

    Receipt confirm(PortfolioAccess.Owner owner, String id) {
        ready(owner);
        require(id != null && id.matches("[a-f0-9]{64}"), "Invalid import ID.");
        Instant now = Instant.now();
        var statement = store.confirm(owner.id(), id, now);
        if (statement != null) {
            store.register(owner.id(), statement.account(), now);
            recordValuation(owner);
            return new Receipt("IMPORTED", statement.lines().size(), statement.confirmedAt());
        }
        var previous = store.statement(owner.id(), id);
        if (previous == null || previous.confirmedAt() == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Preview expired or does not exist.");
        }
        store.register(owner.id(), previous.account(), previous.confirmedAt());
        return new Receipt("DUPLICATE", previous.lines().size(), previous.confirmedAt());
    }

    RefreshResult refresh(PortfolioAccess.Owner owner, String accountId) {
        ready(owner);
        var claimed = new ArrayList<String>();
        boolean inProgress = false;
        try {
            if (owner.demo()) {
                if (!refreshing.add(owner.id())) return new RefreshResult(0, 0, true, 0);
                claimed.add(owner.id());
                int count = PortfolioDemo.refresh(store, owner.id(), accountId, Instant.now());
                return new RefreshResult(count, 0, false, 0);
            }
            var jobs = new ArrayList<Job>();
            if (accountId != null && owner.accounts().stream().noneMatch(item -> item.account().key().equals(accountId))) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Account does not exist.");
            }
            int deferred = 0;
            for (var item : owner.accounts()) {
                if (accountId != null && !item.account().key().equals(accountId)) continue;
                String lock = owner.id() + "|" + item.account().key();
                if (!refreshing.add(lock)) {
                    inProgress = true;
                    continue;
                }
                claimed.add(lock);
                if (providers.enabled(item)) {
                    GrowwCredentials credentials = null;
                    if (item.provider() == Broker.GROWW) {
                        credentials = access.growwCredentials(item);
                        if (!credentials.configured() || growwBlock(store.scopes(owner.id(), item.account()),
                                item.account(), credentials.manualFingerprint(), Instant.now()) != null) {
                            deferred++;
                            continue;
                        }
                    }
                    for (var scope : PortfolioProviders.supported(item.provider())) jobs.add(new Job(item, scope, credentials));
                }
                if (indmoneyOAuth.status(owner, item.account()) == IndmoneyOAuth.Status.CONNECTED) {
                    jobs.add(new Job(item, Scope.US_EQUITIES, null));
                }
            }
            if (jobs.isEmpty()) return new RefreshResult(0, 0, inProgress, deferred);
            Instant started = Instant.now();
            int successes;
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var tasks = jobs.stream().map(job -> CompletableFuture.supplyAsync(() -> refresh(job, owner, started), TraceTasks.propagating(executor))).toList();
                successes = (int) tasks.stream().map(CompletableFuture::join).filter(Boolean::booleanValue).count();
            }
            if (successes > 0) recordValuation(owner);
            return new RefreshResult(successes, jobs.size() - successes, inProgress, deferred);
        } finally {
            refreshing.removeAll(claimed);
        }
    }

    private boolean refresh(Job job, PortfolioAccess.Owner owner, Instant time) {
        Snapshot snapshot = null;
        SyncIssue issue = null;
        try {
            if (job.growwCredentials != null) {
                snapshot = providers.fetchGroww(job.connection, job.growwCredentials, job.scope, time);
            } else if (job.scope == Scope.US_EQUITIES) {
                snapshot = indmoneyUsHoldings.fetch(owner, job.connection.account(), time);
            } else {
                snapshot = providers.fetch(job.connection, job.scope, time);
            }
            snapshot.validate(job.scope);
        } catch (GrowwPortfolio.Failure failure) {
            issue = new SyncIssue(failure.kind, failure.retryAt, failure.kind == SyncFailure.RECONNECT
                    ? job.growwCredentials.manualFingerprint() : null);
            LOG.warn("Portfolio Groww {} sync failed ({})", job.scope, failure.kind);
        } catch (Exception error) {
            if (error instanceof InterruptedException) Thread.currentThread().interrupt();
            LOG.warn("Portfolio {} {} sync rejected ({})", job.connection.provider(), job.scope, error.getClass().getSimpleName());
            snapshot = null;
            if (job.growwCredentials != null) issue = new SyncIssue(SyncFailure.INVALID_RESPONSE, null, null);
        }
        store.publish(owner.id(), job.connection.account(), job.scope, time, snapshot, issue);
        return snapshot != null;
    }

    @Scheduled(cron = "${portfolio.groww.sync-cron:-}", zone = "Asia/Kolkata")
    void scheduledGrowwSync() {
        for (var owner : access.owners()) {
            for (var connection : owner.accounts()) {
                if (connection.provider() != Broker.GROWW || !providers.enabled(connection)) continue;
                try {
                    refresh(owner, connection.account().key());
                } catch (RuntimeException failure) {
                    LOG.warn("Portfolio Groww scheduled sync unavailable ({})", failure.getClass().getSimpleName());
                }
            }
        }
    }

    @Scheduled(cron = "0 30 18 * * *", zone = "Asia/Kolkata")
    void dailyValuations() {
        for (var owner : access.owners()) {
            if (owner.demo()) continue;
            try {
                recordValuation(owner);
            } catch (RuntimeException failure) {
                LOG.warn("Portfolio valuation unavailable ({})", failure.getClass().getSimpleName());
            }
        }
    }

    private void recordValuation(PortfolioAccess.Owner owner) {
        Instant started = Instant.now();
        var valuation = valuation(owner);
        if (valuation != null) {
            store.record(owner.id(), started.atZone(IST).toLocalDate(), started, valuation.equity(), valuation.partial());
        }
    }

    private CurrentValuation valuation(PortfolioAccess.Owner owner) {
        var summary = dashboard(owner).summary();
        if (summary.equity() == null) return null;
        var equity = new BigDecimal(summary.equity()).round(java.math.MathContext.DECIMAL128);
        return new CurrentValuation(equity, summary.equityPartial() || summary.stale());
    }
}
