package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.annotation.Version;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

@Service
class ChartOrderService {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final Logger LOG = LoggerFactory.getLogger(ChartOrderService.class);
    private static final Account PAPER = new Account("Simulator", Mode.PAPER);
    private final PortfolioAccess access;
    private final MongoTemplate mongo;
    private final JsonMapper json;
    private final PaperOrderAdapter paper;
    private final UpstoxPortfolioFeed feed;
    private final OrderMarket market;
    private final Set<String> live;
    private final Map<String, Gate> gates = new ConcurrentHashMap<>();
    private final AtomicBoolean matching = new AtomicBoolean();

    private static class Gate {
        Instant refresh = Instant.MIN;
        Instant loaded = Instant.MIN;
        Book snapshot;
    }

    record Receipt(String id, String action, Instant at, long version) {}
    @Document("chart_order_books")
    record Stored(@Id String id, String payload, List<Receipt> audit, String unresolved, boolean resting, @Version Long revision) {}

    ChartOrderService(PortfolioAccess access, MongoTemplate mongo, JsonMapper json, PaperOrderAdapter paper,
                      UpstoxPortfolioFeed feed, OrderMarket market, @Value("${chart-orders.live-connections:}") Set<String> live) {
        this.access = access;
        this.mongo = mongo;
        this.json = json;
        this.paper = paper;
        this.feed = feed;
        this.market = market;
        this.live = live;
    }

    List<Account> accounts(PortfolioAccess.Owner owner) {
        var options = new ArrayList<Account>();
        options.add(PAPER);
        for (var connection : owner.accounts()) {
            if (connection.provider() != PortfolioData.Broker.UPSTOX) continue;
            var account = connection.account().key();
            options.add(new Account(account, Mode.READ_ONLY));
            if (live.contains(owner.id() + "/" + account)) options.add(new Account(account, Mode.LIVE));
        }
        return options;
    }

    private Adapter adapter(PortfolioAccess.Owner owner, Account account) {
        if (!accounts(owner).contains(account)) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Account unavailable.");
        if (account.equals(PAPER)) return paper;
        var connection = owner.accounts().stream().filter(c -> c.account().key().equals(account.account())).findFirst().orElseThrow();
        var token = access.credential(connection.tokenEnv());
        if (token.isBlank() || access.owners().stream().flatMap(other -> other.accounts().stream())
                .anyMatch(c -> c != connection && c.provider() == PortfolioData.Broker.UPSTOX && token.equals(access.credential(c.tokenEnv()))))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "A unique Upstox account token is required.");
        return new UpstoxOrderAdapter(token, market, feed, telemetry);
    }

    Book read(PortfolioAccess.Owner owner, Account account, Command command) {
        var broker = adapter(owner, account);
        if (command != null) {
            command.validate();
            check(account.mode() != Mode.READ_ONLY, "Read-only account.");
        }
        var id = PortfolioAccess.ownerKey(owner) + "/" + account.mode() + "/" + account.account();
        var gate = gates.computeIfAbsent(id, ignored -> new Gate());
        synchronized (gate) {
            if (command == null && gate.snapshot != null && Instant.now().isBefore(gate.loaded.plusSeconds(3))
                    && (account.mode() == Mode.PAPER || Instant.now().isBefore(gate.refresh))) return gate.snapshot;
            var row = mongo.findById(id, Stored.class);
            Book book = row == null ? new Book(account.account(), account.mode(), 0, List.of(), List.of(), List.of())
                    : json.readValue(row.payload(), Book.class);
            var audit = row == null ? List.<Receipt>of() : row.audit();
            var unresolved = row == null ? null : row.unresolved();
            var now = Instant.now();
            if (account.mode() != Mode.PAPER && (command != null || !now.isBefore(gate.refresh))) {
                var latest = broker.reconcile(book, now);
                gate.refresh = now.plusSeconds(10);
                if (latest != book) {
                    if (unresolved != null && changed(unresolved, book, latest)) unresolved = null;
                    row = save(id, row, latest, audit, unresolved);
                    book = latest;
                }
            }
            gate.snapshot = book;
            gate.loaded = now;
            if (command == null) return book;
            for (var receipt : audit) {
                if (receipt.id().equals(command.id().toString())) {
                    check(unresolved == null && account.mode() != Mode.LIVE, "Already submitted. Review the broker order book.");
                    return book;
                }
            }
            check(unresolved == null, "Unconfirmed submission. Verify the outstanding order in Upstox.");
            check(command.version() == book.version(), "Order state changed. Review the latest snapshot.");
            var receipts = new ArrayList<>(audit);
            receipts.add(new Receipt(command.id().toString(), command.action().name(), now, book.version()));
            if (receipts.size() > 2048) receipts.removeFirst();
            LOG.info("Chart order account={} request={} action={} version={}", id, command.id(), command.action(), book.version());
            boolean real = account.mode() == Mode.LIVE;
            if (real) {
                UpstoxOrderAdapter.validate(book, command, now);
                // Claim before any non-transactional call. Never replay an unresolved submission.
                row = save(id, row, book, receipts, command.subject());
                gate.refresh = Instant.MIN;
            }
            Book result;
            try {
                result = broker.execute(book, command, now);
            } catch (UpstoxOrderAdapter.Rejection rejection) {
                // A definitive broker rejection permits a new instruction, never a replay of this one.
                save(id, row, book.next(book.positions(), book.orders(), book.executions()), receipts, null);
                throw rejection;
            }
            if (real) check(changed(command.subject(), book, result), "Acknowledgement pending. Check Upstox.");
            save(id, row, result, receipts, null);
            if (real && command.action() == Action.MODIFY)
                check(result.orders().stream().anyMatch(o -> o.id().equals(command.subject()) && o.limit() != null
                        && o.limit().compareTo(command.limit()) == 0), "Order changed before modification was confirmed.");
            if (real && command.action() == Action.CANCEL)
                check(result.orders().stream().noneMatch(o -> o.id().equals(command.subject())), "Cancellation not yet confirmed.");
            LOG.info("Chart order reconciled request={} version={}", command.id(), result.version());
            return result;
        }
    }

    private static boolean changed(String id, Book before, Book after) {
        return before.orders().stream().filter(o -> o.id().equals(id)).noneMatch(after.orders()::contains);
    }

    private Stored save(String id, Stored row, Book book, List<Receipt> receipts, String unresolved) {
        var stored = mongo.save(new Stored(id, json.writeValueAsString(book), receipts, unresolved,
                book.mode() == Mode.PAPER && !book.orders().isEmpty(), row == null ? null : row.revision()));
        gates.get(id).snapshot = book;
        return stored;
    }

    // Resting paper orders must keep matching when the user changes charts or closes the browser.
    @Scheduled(fixedDelay = 3000)
    void match() {
        if (!matching.compareAndSet(false, true)) return;
        TraceTasks.startVirtual(() -> {
            try {
                var ids = access.owners().stream().map(owner -> PortfolioAccess.ownerKey(owner) + "/PAPER/Simulator").toList();
                if (ids.isEmpty()) return;
                var resting = Query.query(Criteria.where("_id").in(ids).and("resting").is(true));
                for (var row : mongo.find(resting, Stored.class)) {
                    var id = row.id();
                    try {
                        var book = json.readValue(row.payload(), Book.class);
                        var next = paper.reconcile(book, Instant.now());
                        if (next == book) continue;
                        synchronized (gates.computeIfAbsent(id, ignored -> new Gate())) {
                            save(id, row, next, row.audit(), null);
                        }
                    } catch (RuntimeException failed) {
                        LOG.warn("Paper book not updated ({})", failed.getClass().getSimpleName());
                    }
                }
            } catch (RuntimeException error) {
                LOG.warn("Paper order matching paused ({})", error.getClass().getSimpleName());
            } finally {
                matching.set(false);
            }
        });
    }
}
