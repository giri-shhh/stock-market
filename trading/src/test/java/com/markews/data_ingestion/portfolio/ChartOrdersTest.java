package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.ChartOrders.*;
import static com.markews.data_ingestion.portfolio.ChartOrders.Action.*;
import static com.markews.data_ingestion.portfolio.ChartOrders.Side.*;
import static java.math.BigDecimal.valueOf;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import com.mongodb.client.MongoClients;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

class ChartOrdersTest {
    private final JsonMapper json = JsonMapper.builder().build();
    private final Instant now = Instant.parse("2026-12-17T06:00:00Z");
    private final Instrument asset = new Instrument("NSE_FO|123", "NIFTY 25650 CE", "NSE", LocalDate.parse("2026-12-22"),
            valueOf(25650), "CE", "NIFTY", "INR", BigDecimal.ONE, valueOf(65), valueOf(.05), "UNITS", valueOf(1000));
    private final OrderMarket market = mock(OrderMarket.class);
    private final PaperOrderAdapter paper = new PaperOrderAdapter(market);
    private final Book empty = new Book("Simulator", Mode.PAPER, 0, List.of(), List.of(), List.of());

    private void quote(long amount, int seconds) {
        when(market.quotes(Set.of(asset.key()))).thenReturn(Map.of(asset.key(),
                new PortfolioData.Quote(valueOf(amount), now.plusSeconds(seconds), "fixture", false)));
    }

    private Command cmd(Action action, String subject, int qty, String type, BigDecimal limit, BigDecimal trigger) {
        return new Command(UUID.randomUUID(), 0, action, subject, action == ENTRY ? BUY : SELL, type,
                valueOf(qty), limit, trigger, asset.expiry(), true);
    }

    private Book open() {
        quote(170, 0);
        when(market.instrument(asset.key())).thenReturn(asset);
        return paper.execute(empty, cmd(ENTRY, asset.key(), 130, "MARKET", null, null), now);
    }

    @Test
    void targetsReduceStopsAndNeverCreateAnOppositePosition() {
        var state = open();
        var id = state.positions().getFirst().id();
        var stop = paper.execute(state, cmd(STOP, id, 130, "SL-M", null, valueOf(160)), now);
        var first = paper.execute(stop, cmd(TARGET, id, 65, "LIMIT", valueOf(190), null), now);
        var second = paper.execute(first, cmd(TARGET, id, 65, "LIMIT", valueOf(200), null), now);
        assertThatThrownBy(() -> paper.execute(second, cmd(TARGET, id, 65, "LIMIT", valueOf(200), null), now))
                .isInstanceOf(ResponseStatusException.class);
        quote(190, 2);
        var partial = paper.reconcile(second, now.plusSeconds(2));
        assertThat(partial.positions().getFirst().quantity()).isEqualByComparingTo("65");
        assertThat(partial.orders()).hasSize(2);
        assertThat(partial.orders().getFirst().remaining()).isEqualByComparingTo("65");
        quote(155, 5);
        var closed = paper.reconcile(partial, now.plusSeconds(5));
        assertThat(closed.orders()).isEmpty();
        assertThat(closed.positions()).isEmpty();
        assertThat(closed.executions().getLast().realised()).isEqualByComparingTo("-975");
        assertThat(paper.reconcile(closed, now.plusSeconds(10))).isSameAs(closed);
    }

    @Test
    void partialFillsUseDistinctTicksAndSupportModifyCancelAndReverse() {
        var state = open();
        var id = state.positions().getFirst().id();
        var target = paper.execute(state, cmd(TARGET, id, 130, "LIMIT", valueOf(190), null), now);
        quote(195, 1);
        var partial = paper.reconcile(target, now.plusSeconds(1));
        var order = partial.orders().getFirst();
        assertThat(order.status()).isEqualTo("PARTIAL");
        assertThat(paper.reconcile(partial, now.plusSeconds(1))).isSameAs(partial);
        var changed = paper.execute(partial, cmd(MODIFY, order.id(), 65, "LIMIT", valueOf(205), null), now.plusSeconds(1));
        assertThat(changed.orders().getFirst().filled()).isEqualByComparingTo("65");
        var cancelled = paper.execute(changed, cmd(CANCEL, order.id(), 65, "LIMIT", null, null), now.plusSeconds(1));
        assertThat(cancelled.orders()).isEmpty();
        var reversed = paper.execute(cancelled, cmd(REVERSE, id, 130, "MARKET", null, null), now.plusSeconds(1));
        assertThat(reversed.executions().getLast().quantity()).isEqualByComparingTo("195");
        assertThat(reversed.positions().getFirst().side()).isEqualTo(SELL);
        assertThat(reversed.positions().getFirst().quantity()).isEqualByComparingTo("130");
    }

    @Test
    void rejectsBadTicksExpiredContractsStaleMarksAndInvalidTriggers() {
        var state = open();
        var id = state.positions().getFirst().id();
        assertThatThrownBy(() -> asset.validate("LIMIT", valueOf(65), valueOf(10.02), null, BUY))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> asset.validate("SL", valueOf(65), valueOf(12), valueOf(10), SELL))
                .isInstanceOf(ResponseStatusException.class);
        assertThat(asset.eligible(Instant.parse("2026-12-22T10:00:00Z"))).isFalse();
        assertThatThrownBy(() -> paper.execute(state, cmd(EXIT, id, 65, "MARKET", null, null), now.plusSeconds(100)))
                .isInstanceOf(ResponseStatusException.class);
        quote(185, 1);
        var protectedGain = paper.execute(state, cmd(STOP, id, 130, "SL", valueOf(174), valueOf(175)), now.plusSeconds(1));
        quote(150, 2);
        var triggered = paper.reconcile(protectedGain, now.plusSeconds(2));
        assertThat(triggered.orders().getFirst().status()).isEqualTo("TRIGGERED");
        quote(176, 3);
        assertThat(paper.reconcile(triggered, now.plusSeconds(3)).executions().getLast().realised()).isEqualByComparingTo("390");
    }

    @Test
    void mapsUpstoxPositionsAndDayTradesWithoutInferringProtectiveIntent() {
        when(market.instrument(asset.key())).thenReturn(asset);
        var adapter = new UpstoxOrderAdapter("", market, mock(UpstoxPortfolioFeed.class));
        var positions = json.readTree("""
                [{"quantity":-65,"product":"I","instrument_token":"NSE_FO|123","average_price":170,"multiplier":1}]
                """);
        var orders = json.readTree("""
                [{"order_id":"111","instrument_token":"NSE_FO|123","order_type":"LIMIT","price":190,
                "quantity":130,"transaction_type":"SELL","product":"I","status":"open","validity":"DAY",
                "filled_quantity":65,"pending_quantity":65,"order_timestamp":"2026-12-17 11:30:00"}]
                """);
        var trades = json.readTree("""
                [{"order_id":"111","trade_id":"22","transaction_type":"SELL","exchange_timestamp":"17-Dec-2026 11:30:00",
                "quantity":65,"product":"I","average_price":170}]
                """);
        var result = adapter.map(empty, positions, orders, trades, now);
        assertThat(result.orders().getFirst().intent()).isEqualTo(ENTRY);
        assertThat(result.orders().getFirst().editable()).isFalse();
        assertThat(result.positions().getFirst().side()).isEqualTo(SELL);
        assertThat(result.executions().getFirst().time()).isEqualTo(now);
        assertThat(adapter.map(result, positions, orders, trades, now)).isSameAs(result);
        assertThat(ChartOrderController.delta(result, result.next(List.of(), result.orders(), result.executions())))
                .containsKey("positions").doesNotContainKeys("orders", "executions");
    }

    @Test
    void onlyUnfilledStandaloneLiveLimitsAreEligibleAndPriceMustChange() {
        when(market.instrument(asset.key())).thenReturn(asset);
        var adapter = new UpstoxOrderAdapter("", market, mock(UpstoxPortfolioFeed.class));
        var orders = json.readTree("""
                [{"order_id":"111","instrument_token":"NSE_FO|123","order_type":"LIMIT","price":190,
                "quantity":65,"transaction_type":"SELL","product":"I","status":"open","validity":"DAY",
                "filled_quantity":0,"pending_quantity":65,"variety":"SIMPLE","parent_order_id":null,
                "is_amo":false,"disclosed_quantity":0,"order_timestamp":"2026-12-17 11:30:00"}]
                """);
        var live = new Book("UPSTOX:first", Mode.LIVE, 0, List.of(), List.of(), List.of());
        var none = json.readTree("[]");
        var state = adapter.map(live, none, orders, none, now);
        var change = cmd(MODIFY, "111", 65, "LIMIT", valueOf(185), null);
        assertThat(UpstoxOrderAdapter.validate(state, change, now).editable()).isTrue();
        assertThatThrownBy(() -> UpstoxOrderAdapter.validate(state, cmd(MODIFY, "111", 65, "LIMIT", valueOf(190), null), now))
                .isInstanceOf(ResponseStatusException.class);
        var readOnly = new Book(live.account(), Mode.READ_ONLY, 0, List.of(), List.of(), List.of());
        assertThatThrownBy(() -> UpstoxOrderAdapter.validate(adapter.map(readOnly, none, orders, none, now), change, now))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> UpstoxOrderAdapter.validate(state, cmd(REVERSE, "111", 65, "MARKET", null, null), now))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> asset.validate("MARKET", valueOf(1300), null, null, BUY))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "PORTFOLIO_TEST_MONGODB_URI", matches = ".+")
    void durableReceiptsAndOptimisticVersionsAreOwnerScoped() {
        try (var client = MongoClients.create(System.getenv("PORTFOLIO_TEST_MONGODB_URI"))) {
            var mongo = new MongoTemplate(client, "chart_order_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var access = new PortfolioAccess(json, new MockEnvironment(), "{}", false, "");
                var adapter = mock(PaperOrderAdapter.class);
                var service = new ChartOrderService(access, mongo, json, adapter, null, market, Set.of());
                var owner = new PortfolioAccess.Owner("alice", false, List.of());
                var other = new PortfolioAccess.Owner("bob", false, List.of());
                var paperAccount = new Account("Simulator", Mode.PAPER);
                var command = cmd(ENTRY, asset.key(), 130, "MARKET", null, null);
                var opened = open();
                when(adapter.execute(eq(empty), eq(command), any())).thenReturn(opened);
                var result = service.read(owner, paperAccount, command);
                assertThat(service.read(owner, paperAccount, command)).isEqualTo(result);
                verify(adapter, times(1)).execute(any(), any(), any());
                assertThat(service.read(other, paperAccount, null).positions()).isEmpty();
                assertThatThrownBy(() -> service.read(owner, paperAccount, cmd(ENTRY, asset.key(), 65, "MARKET", null, null)))
                        .isInstanceOf(ResponseStatusException.class);
                assertThatThrownBy(() -> service.read(owner, new Account("UPSTOX:other", Mode.LIVE), command))
                        .isInstanceOf(ResponseStatusException.class);
            } finally {
                mongo.getDb().drop();
            }
        }
    }
}
