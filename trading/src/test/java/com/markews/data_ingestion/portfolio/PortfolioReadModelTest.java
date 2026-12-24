package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static com.markews.data_ingestion.portfolio.PortfolioReadModel.*;
import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;

class PortfolioReadModelTest {
    static final Instant NOW = Instant.parse("2026-11-27T08:00:00Z");
    static final Account GROWW = new Account(Broker.GROWW, "g");
    static final Account UPSTOX = new Account(Broker.UPSTOX, "u");
    static final Account IND = new Account(Broker.INDMONEY, "i");
    static final Coverage COVERED = new Coverage(false, false, false, false, false, false);

    @Test
    void mirrorsAcrossAccountsPreserveEachCustodyQuantity() {
        var live = List.of(holdingScope(GROWW, Scope.EQUITIES, holding(Asset.INDIAN_STOCK, "10", null)),
                holdingScope(UPSTOX, Scope.EQUITIES, holding(Asset.INDIAN_STOCK, "5", null)));
        var statements = List.of(statement(GROWW, holding(Asset.INDIAN_STOCK, "10", null)),
                statement(UPSTOX, holding(Asset.INDIAN_STOCK, "5", null)));
        var view = calculate(reconcile(live, statements), live, COVERED, NOW, false);
        assertThat(view.holdings()).extracting(HoldingView::quantity).containsExactlyInAnyOrder("10", "5");
        assertThat(view.holdings()).extracting(HoldingView::accountId).containsExactlyInAnyOrder("GROWW:g", "UPSTOX:u");
        assertThat(view.summary().equity()).isEqualTo("1500");
    }

    @Test
    void theSameMutualFundFolioIsCountedOnceAndLatestNavAppliesToSeparateFolios() {
        var live = List.of(holdingScope(UPSTOX, Scope.MUTUAL_FUNDS, holding(Asset.MUTUAL_FUND, "20", "F01")));
        var distinct = holding(Asset.MUTUAL_FUND, "12", "F02");
        var mirror = holding(Asset.MUTUAL_FUND, "20", "F01");
        var priced = new Holding(distinct.providerId(), distinct.instrumentId(), distinct.name(), distinct.asset(),
                distinct.folio(), "INR", distinct.quantity(), quote("102", NOW.minusSeconds(65)), null, null, BigDecimal.ZERO, null, false);
        var view = calculate(reconcile(live, List.of(statement(IND, mirror, priced))), live, COVERED, NOW, false);
        assertThat(view.holdings()).extracting(HoldingView::folio, HoldingView::value, HoldingView::accountId)
                .containsExactlyInAnyOrder(org.assertj.core.groups.Tuple.tuple("F01", "2040", "UPSTOX:u"),
                        org.assertj.core.groups.Tuple.tuple("F02", "1224", "INDMONEY:i"));
    }

    @Test
    void mcxNotionalAndOptionsPremiumDoNotIncreaseEquity() {
        var holding = holdingScope(UPSTOX, Scope.EQUITIES, holding(Asset.INDIAN_STOCK, "10", null));
        var futures = new Position("F", "MCX_FO|1", "GOLD FUT", Segment.MCX, Contract.FUTURE,
                "2026-12-11", "INR", Unit.LOTS, BigDecimal.ONE, amount("100"), amount("9500"),
                quote("10000", NOW), null, null, amount("15000"), amount("5000"));
        var option = new Position("O", "NSE_FO|1", "NIFTY CE", Segment.INDEX, Contract.OPTION,
                "2026-12-11", "INR", Unit.UNITS, amount("-10"), BigDecimal.ONE, amount("950"),
                quote("1000", NOW), quote("30000", NOW), null, amount("15000"), amount("5000"));
        var positions = scopeDoc(UPSTOX, Scope.POSITIONS, Snapshot.positions(NOW, List.of(futures, option)));
        var funds = scopeDoc(UPSTOX, Scope.FUNDS, Snapshot.funds(NOW,
                new Funds(amount("50000"), amount("8000"), amount("65000"), amount("2000"))));
        var snapshots = List.of(holding, positions, funds);
        var view = calculate(reconcile(snapshots, List.of()), snapshots, COVERED, NOW, false);
        assertThat(view.summary().equity()).isEqualTo("49000");
        assertThat(view.summary().exposure()).isEqualTo("1300000");
        assertThat(view.summary().optionPremium()).isEqualTo("10000");
        assertThat(view.positions().getFirst().exposure()).isEqualTo("1000000");
    }

    @Test
    void dayPnlUsesTheLatestAvailableSessionWithoutMixingDates() {
        var friday = holding(Asset.INDIAN_STOCK, "10", null);
        var thursday = new Holding("other", "INE155A01022", "Other", Asset.INDIAN_STOCK, null, "INR",
                amount("5"), quote("50", NOW.minusSeconds(86_400)), null, amount("40"), null, amount("9"), false);
        var scopes = List.of(holdingScope(GROWW, Scope.EQUITIES, friday, thursday));
        var view = calculate(reconcile(scopes, List.of()), scopes, COVERED, NOW.plusSeconds(2 * 86_400), false);
        assertThat(view.summary().equity()).isEqualTo("1250");
        assertThat(view.summary().dayPnl()).isEqualTo("10");
        assertThat(view.summary().dayPnlDate()).isEqualTo("2026-11-27");
        assertThat(view.summary().dayPartial()).isTrue();
    }

    @Test
    void missingInputsProduceUnknownValuesAndPartialTotals() {
        var indian = holding(Asset.INDIAN_STOCK, "10", null);
        var unpriced = new Holding("other", "OTHER", "Other", Asset.INDIAN_STOCK, null, "INR", BigDecimal.ONE,
                null, null, null, null, null, false);
        var usd = new Holding("US", "NASDAQ:NVDA", "NVDA", Asset.US_STOCK, null, "USD", amount("0.125"),
                quote("101.50", NOW), null, null, null, null, false);
        var scopes = List.of(holdingScope(GROWW, Scope.EQUITIES, indian, unpriced), holdingScope(IND, Scope.US_EQUITIES, usd));
        var view = calculate(reconcile(scopes, List.of()), scopes, COVERED, NOW, false);
        assertThat(view.summary().equity()).isEqualTo("1000");
        assertThat(view.summary().equityPartial()).isTrue();
        assertThat(view.summary().dayPartial()).isTrue();
        assertThat(view.allocation().partial()).isTrue();
        assertThat(view.holdings()).filteredOn(row -> row.value() == null).extracting(HoldingView::freshness)
                .containsExactlyInAnyOrder("MISSING_PRICE", "MISSING_FX");
        assertThat(view.holdings()).filteredOn(row -> row.currency().equals("USD")).extracting(HoldingView::quantity)
                .containsExactly("0.125");
    }

    @Test
    void aSuccessfulEmptyBrokerSnapshotSuppressesAnOlderMirror() {
        var live = List.of(holdingScope(GROWW, Scope.EQUITIES));
        var holdings = reconcile(live, List.of(statement(GROWW, holding(Asset.INDIAN_STOCK, "10", null))));
        assertThat(holdings).isEmpty();
        var view = calculate(holdings, live, COVERED, NOW, false);
        assertThat(view.summary().equity()).isEqualTo("0");
        assertThat(view.summary().equityPartial()).isFalse();
    }

    @Test
    void aNewerCompleteEmptyStatementClearsTheCorrespondingAccountScope() {
        var live = List.of(holdingScope(GROWW, Scope.EQUITIES, holding(Asset.INDIAN_STOCK, "10", null)),
                holdingScope(UPSTOX, Scope.EQUITIES, holding(Asset.INDIAN_STOCK, "5", null)));
        var csv = PortfolioCsv.HEADER + "\nGROWW,g,2026-11-27T08:00:01Z,,,INDIAN_STOCK,,,0,,,,,,,,";
        var parsed = PortfolioCsv.parse(csv, NOW.plusSeconds(2));
        assertThat(parsed.valid()).isTrue();
        var empty = new Statement("empty", "owner", GROWW, parsed.snapshot(), parsed.coverage(), parsed.lines(), NOW, NOW, null);
        assertThat(reconcile(live, List.of(empty))).singleElement().satisfies(row -> {
            assertThat(row.account()).isEqualTo(UPSTOX);
            assertThat(row.row().quantity()).isEqualByComparingTo("5");
        });
    }

    static StoredScope scopeDoc(Account account, Scope scope, Snapshot snapshot) {
        return new StoredScope("test", "owner", account, scope, snapshot, NOW, NOW, false);
    }

    static StoredScope holdingScope(Account account, Scope scope, Holding... rows) {
        return scopeDoc(account, scope, Snapshot.holdings(NOW, List.of(rows)));
    }

    static Statement statement(Account account, Holding... rows) {
        return new Statement("test", "owner", account, Snapshot.holdings(NOW.minusSeconds(60), List.of(rows)),
                null, List.of(2), NOW, NOW, null);
    }

    static Holding holding(Asset asset, String quantity, String folio) {
        String id = asset == Asset.MUTUAL_FUND ? "INF179K01WM1" : "INE002A01018";
        return new Holding(id, id, "Holding", asset, folio, "INR", amount(quantity),
                quote("100", NOW.minusSeconds(180)), null, amount("80"), BigDecimal.ZERO, amount("10"), false);
    }

    static BigDecimal amount(String amount) { return new BigDecimal(amount); }
    static Quote quote(String amount, Instant at) { return new Quote(amount(amount), at, "Fixture"); }
}
