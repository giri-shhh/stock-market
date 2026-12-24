package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

final class PortfolioReadModel {
    record Source(Account account, Instant asOf, Holding row, boolean imported) {}
    record Coverage(boolean holdings, boolean funds, boolean positions, boolean stale, boolean failed,
            boolean statementHoldingsKnown) {}
    record QuoteView(String value, Instant at, String source) {}
    record GrowwHoldingView(String pledge, String dematLocked, String growwLocked, String repledge, String t1,
            String dematFree, String corporateActionAdditional, String activeDematTransfer) {}
    record GrowwPositionView(String exchange, String segment, String product, String isin, String creditPrice,
            String debitPrice, String carryForwardCreditPrice, String carryForwardDebitPrice, String netCarryForwardPrice,
            String realizedPnl) {}
    record HoldingView(String id, String instrumentId, String name, Asset asset, String accountId, String account,
            String folio, String currency, String quantity, QuoteView price, QuoteView fx, String cost,
            String pledgedQuantity, String value, String dayPnl, String freshness, Instant asOf, String source,
            String investedValue, String unrealizedPnl, GrowwHoldingView groww) {}
    record PositionView(String id, String instrumentId, String contract, String account, Segment segment, Contract type,
            String expiry, String side, Unit unit, String quantity, String multiplier, String currency, String entry,
            QuoteView mark, QuoteView fx, String margin, String exposure, String premium, String marketValue, String pnl,
            String freshness, Instant asOf, GrowwPositionView groww) {}
    record Summary(String currency, boolean demo, String equity, String dayPnl, String dayPercent, String cash,
            String collateral, String buyingPower, String mtfLiability, String exposure, String optionPremium,
            String positionMarketValue, boolean equityPartial, boolean dayPartial, boolean fundsPartial,
            boolean exposurePartial, boolean stale, boolean failed, Instant asOf, LocalDate dayPnlDate) {}
    record Slice(Asset asset, String value, String percent) {}
    record Allocation(String value, boolean partial, List<Slice> slices) {}
    record View(Summary summary, Allocation allocation, List<HoldingView> holdings, List<PositionView> positions) {}
    record ScopeKey(Account account, Scope scope) {}

    private PortfolioReadModel() {}

    static List<Source> reconcile(List<StoredScope> scopes, List<Statement> statements) {
        var live = new HashMap<ScopeKey, Instant>();
        var newestStatement = new HashMap<ScopeKey, Statement>();
        var custody = new LinkedHashMap<String, Source>();
        var navs = new HashMap<String, Quote>();
        for (var statement : statements) {
            for (var scope : statement.coveredScopes()) newestStatement.putIfAbsent(new ScopeKey(statement.account(), scope), statement);
        }
        for (var scope : scopes) {
            if (scope.snapshot() == null) continue;
            var key = new ScopeKey(scope.account(), scope.scope());
            live.put(key, scope.snapshot().asOf());
            var statement = newestStatement.get(key);
            for (var row : scope.snapshot().holdings()) {
                if (row.asset() == Asset.MUTUAL_FUND && row.price() != null) latestNav(navs, row);
                if (statement != null && statement.snapshot().asOf().isAfter(scope.snapshot().asOf())) continue;
                accept(custody, navs, new Source(scope.account(), scope.snapshot().asOf(), row, false));
            }
        }
        for (var statement : statements) {
            for (var row : statement.snapshot().holdings()) {
                var key = new ScopeKey(statement.account(), scope(row.asset()));
                if (row.asset() == Asset.MUTUAL_FUND && row.price() != null) latestNav(navs, row);
                var liveAt = live.get(key);
                // Equity snapshots cover the demat account. MF snapshots can cover only broker-originated folios.
                if (newestStatement.get(key) != statement || key.scope() != Scope.MUTUAL_FUNDS && liveAt != null
                        && !liveAt.isBefore(statement.snapshot().asOf())) continue;
                accept(custody, navs, new Source(statement.account(), statement.snapshot().asOf(), row, true));
            }
        }
        return custody.values().stream().map(source -> {
            var row = source.row;
            if (row.asset() != Asset.MUTUAL_FUND) return source;
            var nav = navs.get(row.instrumentId());
            return new Source(source.account, source.asOf, new Holding(row.providerId(), row.instrumentId(), row.name(),
                    row.asset(), row.folio(), row.currency(), row.quantity(), nav, row.fx(), row.cost(), row.pledged(),
                    nav == row.price() ? row.dayPnl() : null, row.mtf()), source.imported);
        }).toList();
    }

    private static void accept(Map<String, Source> custody, Map<String, Quote> navs, Source source) {
        var row = source.row;
        boolean globalFolio = row.asset() == Asset.MUTUAL_FUND && !row.folio().startsWith("DEMAT-");
        String key = (globalFolio ? "FOLIO" : source.account.key()) + "|" + row.custodyKey();
        custody.merge(key, source, (former, candidate) -> candidate.asOf.isAfter(former.asOf) ? candidate : former);
        if (row.asset() == Asset.MUTUAL_FUND && row.price() != null) latestNav(navs, row);
    }

    private static void latestNav(Map<String, Quote> navs, Holding row) {
        navs.merge(row.instrumentId(), row.price(), PortfolioReadModel::latest);
    }

    static Quote latest(Quote old, Quote next) {
        if (old == null) return next;
        if (next == null || next.at() == null) return old;
        return old.at() == null || next.at().isAfter(old.at()) ? next : old;
    }

    static View calculate(List<Source> sources, List<StoredScope> scopes, Coverage coverage, Instant now, boolean demo) {
        return calculate(sources, scopes, coverage, now, demo, ignored -> null);
    }

    static View calculate(List<Source> sources, List<StoredScope> scopes, Coverage coverage, Instant now, boolean demo,
            Function<String, Quote> marketQuote) {
        var holdings = new ArrayList<HoldingView>();
        var positions = new ArrayList<PositionView>();
        var allocation = new EnumMap<Asset, BigDecimal>(Asset.class);
        var holdingValue = new Total(coverage.holdings);
        var day = new Total(coverage.holdings);
        var dayBase = new Total(coverage.holdings);
        var dayPnlDate = demo ? null : sources.stream().map(Source::row)
                .filter(row -> row.dayPnl() != null && "CURRENT".equals(holdingFreshness(row, fx(row.currency(), row.fx()), now)))
                .map(row -> row.price().at().atZone(IST).toLocalDate()).max(Comparator.naturalOrder()).orElse(null);
        var cash = new Total(coverage.funds);
        var collateral = new Total(coverage.funds);
        var buyingPower = new Total(false);
        var liability = new Total(false);
        var exposure = new Total(coverage.positions);
        var premium = new Total(coverage.positions);
        var positionMarketValue = new Total(coverage.positions);
        var liabilitiesKnown = new HashSet<Account>();
        var collateralKnown = new HashSet<Account>();
        boolean stale = coverage.stale;
        boolean positionsKnown = false;
        boolean derivatives = false;
        boolean options = false;
        boolean cashPositions = false;
        boolean holdingsKnown = coverage.statementHoldingsKnown;
        Instant asOf = null;
        for (var scope : scopes) {
            if (scope.snapshot() == null) continue;
            var snapshot = scope.snapshot();
            asOf = max(asOf, snapshot.asOf());
            var funds = snapshot.funds();
            if (funds != null) {
                cash.add(funds.cash());
                if (funds.collateral() != null) {
                    collateralKnown.add(scope.account());
                    collateral.add(funds.collateral());
                } else collateral.partial = true;
                buyingPower.add(funds.buyingPower());
                if (funds.mtfLiability() != null) {
                    liabilitiesKnown.add(scope.account());
                    liability.add(funds.mtfLiability());
                }
            }
            if (scope.scope() == Scope.POSITIONS) {
                positionsKnown = true;
            } else if (scope.scope() != Scope.FUNDS) holdingsKnown = true;
            for (var row : snapshot.positions()) {
                var groww = row.groww();
                var mark = groww == null ? row.mark() : marketQuote.apply(row.instrumentId());
                var underlying = groww == null ? row.underlying() : marketQuote.apply(groww.underlyingKey());
                var rate = fx(row.currency(), row.fx());
                int sign = row.quantity().signum();
                var units = sign == 0 ? null : multiply(row.quantity().abs(), row.multiplier());
                var marketValue = multiply(units, value(mark), rate);
                var gross = switch (row.contract()) {
                    case OPTION -> multiply(units, value(underlying), rate);
                    case FUTURE, PERPETUAL -> marketValue;
                    default -> null;
                };
                if (sign != 0) switch (row.contract()) {
                    case CASH -> {
                        cashPositions = true;
                        positionMarketValue.add(marketValue);
                    }
                    case OPTION -> {
                        options = true;
                        derivatives = true;
                        premium.add(marketValue);
                        exposure.add(gross);
                    }
                    default -> {
                        derivatives = true;
                        exposure.add(gross);
                    }
                }
                String freshness = freshness(mark, row.fx(), rate, now, row.segment() == Segment.CRYPTO ? 1 : 4);
                stale |= "STALE".equals(freshness) || "UNTIMED".equals(freshness);
                positions.add(new PositionView(scope.account().key() + "|" + row.providerId(), row.instrumentId(),
                        row.name(), scope.account().broker().label, row.segment(), row.contract(), row.expiry(),
                        sign > 0 ? "Long" : sign < 0 ? "Short" : "Flat", row.unit(),
                        decimal(groww == null ? row.quantity().abs() : row.quantity()),
                        decimal(row.multiplier()), row.currency(), decimal(row.entry()), dto(mark), dto(row.fx()),
                        decimal(row.margin()), decimal(gross), decimal(row.contract() == Contract.OPTION ? marketValue : null),
                        decimal(row.contract() == Contract.CASH ? marketValue : null), decimal(row.pnl()),
                        freshness, snapshot.asOf(), growwPosition(groww)));
            }
        }
        if (holdingsKnown && sources.isEmpty()) {
            holdingValue.add(BigDecimal.ZERO);
            day.add(BigDecimal.ZERO);
        }
        if (positionsKnown && !coverage.positions) {
            if (!derivatives) exposure.add(BigDecimal.ZERO);
            if (!options) premium.add(BigDecimal.ZERO);
            if (!cashPositions) positionMarketValue.add(BigDecimal.ZERO);
        }
        if (!demo && (coverage.positions || !positions.isEmpty())) day.partial = true;
        for (var source : sources) {
            var row = source.row;
            asOf = max(asOf, source.asOf);
            var rate = fx(row.currency(), row.fx());
            var inr = multiply(row.quantity(), value(row.price()), rate);
            var invested = multiply(row.quantity(), row.cost(), rate);
            var unrealized = inr == null || invested == null ? null : inr.subtract(invested);
            String freshness = holdingFreshness(row, rate, now);
            boolean staleRow = "STALE".equals(freshness) || "UNTIMED".equals(freshness);
            stale |= staleRow;
            var pnl = "CURRENT".equals(freshness) ? multiply(row.dayPnl(), rate) : null;
            if (pnl != null && !demo && !row.price().at().atZone(IST).toLocalDate().equals(dayPnlDate)) pnl = null;
            day.add(pnl);
            if (pnl != null && inr != null) dayBase.add(inr.subtract(pnl));
            holdingValue.add(inr);
            if (inr != null && inr.signum() > 0) allocation.merge(row.asset(), inr, BigDecimal::add);
            if (!collateralKnown.contains(source.account)) {
                collateral.add(row.pledged() != null && row.pledged().signum() == 0 ? BigDecimal.ZERO
                        : multiply(row.pledged(), value(row.price()), rate));
            }
            if (row.mtf() && !liabilitiesKnown.contains(source.account)) liability.add(null);
            holdings.add(new HoldingView(source.account.key() + "|" + row.custodyKey(), row.instrumentId(), row.name(),
                    row.asset(), source.account.key(), source.account.broker().label, row.folio(), row.currency(),
                    decimal(row.quantity()), dto(row.price()), dto(row.fx()), decimal(row.cost()), decimal(row.pledged()),
                    decimal(inr), decimal(pnl), freshness, source.asOf, source.imported ? "Statement" : demo ? "Demo" : "Broker",
                    decimal(invested), decimal(unrealized), growwHolding(row.groww())));
        }
        BigDecimal equity = holdingValue.value == null && cash.value == null ? null
                : zero(holdingValue.value).add(zero(cash.value)).subtract(zero(liability.value));
        var dayPercent = day.partial || day.value == null || dayBase.value == null || dayBase.value.signum() <= 0 ? null
                : percent(day.value, dayBase.value);
        var slices = allocation.entrySet().stream().map(entry -> new Slice(entry.getKey(), decimal(entry.getValue()),
                decimal(percent(entry.getValue(), holdingValue.value)))).toList();
        var summary = new Summary("INR", demo, decimal(equity), decimal(day.value), decimal(dayPercent), decimal(cash.value),
                decimal(collateral.value), decimal(buyingPower.value), decimal(liability.value), decimal(exposure.value),
                decimal(premium.value), decimal(positionMarketValue.value), holdingValue.partial || cash.partial || liability.partial,
                day.partial, cash.partial || collateral.partial, exposure.partial || premium.partial || positionMarketValue.partial,
                stale, coverage.failed, asOf, dayPnlDate);
        holdings.sort(Comparator.comparing(HoldingView::name).thenComparing(HoldingView::id));
        positions.sort(Comparator.comparing(PositionView::contract).thenComparing(PositionView::id));
        return new View(summary, new Allocation(decimal(holdingValue.value), holdingValue.partial, slices), holdings, positions);
    }

    private static BigDecimal percent(BigDecimal value, BigDecimal base) {
        return value.multiply(BigDecimal.valueOf(100)).divide(base, MathContext.DECIMAL64);
    }

    private static String holdingFreshness(Holding row, BigDecimal rate, Instant now) {
        return freshness(row.price(), row.fx(), rate, now,
                row.asset() == Asset.CRYPTO_SPOT ? 1 : row.asset() == Asset.MUTUAL_FUND ? 5 : 4);
    }

    private static String freshness(Quote quote, Quote fx, BigDecimal rate, Instant now, int days) {
        if (quote == null) return "MISSING_PRICE";
        if (rate == null) return "MISSING_FX";
        if (quote.at() == null || fx != null && fx.at() == null) return "UNTIMED";
        if (Boolean.TRUE.equals(quote.stale()) || quote.at().isBefore(now.minus(Duration.ofDays(days)))
                || fx != null && fx.at().isBefore(now.minus(Duration.ofDays(4)))) return "STALE";
        return "CURRENT";
    }

    private static QuoteView dto(Quote quote) {
        return quote == null ? null : new QuoteView(decimal(quote.value()), quote.at(), quote.source());
    }

    private static GrowwHoldingView growwHolding(GrowwHolding row) {
        return row == null ? null : new GrowwHoldingView(decimal(row.pledge()), decimal(row.dematLocked()),
                decimal(row.growwLocked()), decimal(row.repledge()), decimal(row.t1()), decimal(row.dematFree()),
                decimal(row.corporateActionAdditional()), decimal(row.activeDematTransfer()));
    }

    private static GrowwPositionView growwPosition(GrowwPosition row) {
        return row == null ? null : new GrowwPositionView(row.exchange(), row.segment(), row.product(), row.isin(),
                decimal(row.creditPrice()), decimal(row.debitPrice()), decimal(row.carryForwardCreditPrice()),
                decimal(row.carryForwardDebitPrice()), decimal(row.netCarryForwardPrice()), decimal(row.realizedPnl()));
    }

    private static Instant max(Instant a, Instant b) { return a == null || b.isAfter(a) ? b : a; }
    private static BigDecimal fx(String currency, Quote quote) { return "INR".equals(currency) ? BigDecimal.ONE : value(quote); }
    private static BigDecimal value(Quote quote) { return quote == null ? null : quote.value(); }
    private static BigDecimal zero(BigDecimal value) { return value == null ? BigDecimal.ZERO : value; }

    private static BigDecimal multiply(BigDecimal... values) {
        var total = BigDecimal.ONE;
        for (var value : values) {
            if (value == null) return null;
            total = total.multiply(value);
        }
        return total;
    }

    private static final class Total {
        BigDecimal value;
        boolean partial;
        Total(boolean partial) { this.partial = partial; }
        void add(BigDecimal amount) {
            if (amount == null) partial = true;
            else value = zero(value).add(amount);
        }
    }
}
