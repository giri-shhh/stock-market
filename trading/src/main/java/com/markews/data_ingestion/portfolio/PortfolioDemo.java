package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

final class PortfolioDemo {
    private static final String RELIANCE = "INE002A01018";
    private static final String HDFC = "INF179K01WM1";
    private static final String GOLD = "INF204KB17I5";
    private record Example(Account account, Scope scope, Snapshot snapshot) {}

    private PortfolioDemo() {}

    static void seed(PortfolioStore store, String owner, Instant now) {
        var existing = store.scopes(owner);
        var examples = examples(now);
        for (var account : examples.stream().map(Example::account).distinct().toList()) store.register(owner, account, now);
        for (var example : examples) {
            if (existing.stream().noneMatch(row -> row.account().equals(example.account) && row.scope() == example.scope)) {
                store.publish(owner, example.account, example.scope, now, example.snapshot);
            }
        }
        var today = now.atZone(IST).toLocalDate();
        if (!store.history(owner, today.minusYears(1)).isEmpty()) return;
        // The synthetic path converges on the seeded INR equity on the last date.
        for (int days = 364; days >= 0; days--) {
            var date = today.minusDays(days);
            long variation = Math.round((Math.sin(days * .24) * 28000 + Math.sin(days * 1.49) * 7300)
                    * Math.min(1, days / 5.0));
            long value = 1842650L - Math.min(90, days) * 2260L - Math.max(0, days - 90) * 2150L
                    + variation;
            store.record(owner, date, days == 0 ? now : date.atTime(18, 0).atZone(IST).toInstant(), BigDecimal.valueOf(value), false);
        }
    }

    static int refresh(PortfolioStore store, String owner, String accountId, Instant now) {
        int count = 0;
        for (var example : examples(now)) {
            if (accountId == null || accountId.equals(example.account.key())) {
                store.publish(owner, example.account, example.scope, now, example.snapshot);
                count++;
            }
        }
        if (count == 0) throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.NOT_FOUND, "Account does not exist.");
        return count;
    }

    private static List<Example> examples(Instant now) {
        var groww = new Account(Broker.GROWW, "demo");
        var ind = new Account(Broker.INDMONEY, "demo");
        var coin = new Account(Broker.COINDCX, "demo");
        var upstox = new Account(Broker.UPSTOX, "demo");
        return List.of(
                example(groww, Scope.EQUITIES, now, holding(RELIANCE, "RELIANCE", Asset.INDIAN_STOCK, null,
                        "INR", "160", "3015", null, "6240", now)),
                example(ind, Scope.EQUITIES, now, holding("INE009A01021", "INFOSYS", Asset.INDIAN_STOCK, null,
                        "INR", "130", "1850", null, "2100", now)),
                example(ind, Scope.MUTUAL_FUNDS, now, holding(HDFC, "HDFC Nifty 50 Index Fund", Asset.MUTUAL_FUND,
                        "DEMO-FOLIO", "INR", "1250", "301", null, "2160", now)),
                example(ind, Scope.US_EQUITIES, now, holding("NASDAQ:NVDA", "NVDA", Asset.US_STOCK, null,
                        "USD", "20", "134", "82.5", "-24", now)),
                example(coin, Scope.CRYPTO_SPOT, now, holding("CRYPTO:BTC", "Bitcoin", Asset.CRYPTO_SPOT, null,
                        "INR", "0.025", "7424000", null, "4320", now)),
                example(upstox, Scope.EQUITIES, now, holding(GOLD, "Gold ETF", Asset.COMMODITY_ETF, null,
                        "INR", "1600", "75.5", null, "1440", now)),
                example(upstox, Scope.MUTUAL_FUNDS, now, holding("INF204K01K15", "Nippon India Small Cap Fund", Asset.MUTUAL_FUND,
                        "DEMO-2", "INR", "400", "224", null, "0", now)),
                new Example(groww, Scope.FUNDS, Snapshot.funds(now, new Funds(amount("24000"), amount("0"), amount("27000"), amount("0")))),
                new Example(ind, Scope.FUNDS, Snapshot.funds(now, new Funds(amount("28000"), amount("0"), amount("28000"), amount("0")))),
                new Example(coin, Scope.FUNDS, Snapshot.funds(now, new Funds(amount("10000"), amount("0"), amount("10000"), amount("0")))),
                new Example(upstox, Scope.FUNDS, Snapshot.funds(now, new Funds(amount("64400"), amount("90000"), amount("175000"), amount("0")))),
                new Example(upstox, Scope.POSITIONS, Snapshot.positions(now, List.of(
                        position("NIFTY FUT", Segment.INDEX, "2", "15", "24170", "24420", "44000", "7500", now),
                        position("MCX GOLD MINI", Segment.MCX, "-1", "3", "76220", "75600", "26300", "-1860", now)))),
                new Example(groww, Scope.POSITIONS, Snapshot.positions(now, List.of())),
                new Example(ind, Scope.POSITIONS, Snapshot.positions(now, List.of())),
                new Example(coin, Scope.POSITIONS, Snapshot.positions(now, List.of())));
    }

    private static Example example(Account account, Scope scope, Instant now, Holding... rows) {
        return new Example(account, scope, Snapshot.holdings(now, List.of(rows)));
    }

    private static Holding holding(String id, String name, Asset asset, String folio, String currency, String size,
            String value, String fx, String pnl, Instant now) {
        return new Holding(id, id, name, asset, folio, currency, amount(size),
                new Quote(amount(value), now, "Demo " + (asset == Asset.MUTUAL_FUND ? "NAV" : "quote")),
                fx == null ? null : new Quote(amount(fx), now, "Demo USD/INR"), null, BigDecimal.ZERO, amount(pnl), false);
    }

    private static Position position(String name, Segment segment, String quantity, String multiplier,
            String entry, String mark, String margin, String pnl, Instant now) {
        return new Position(name, name, name, segment, Contract.FUTURE,
                now.atZone(IST).toLocalDate().plusDays(24).toString(), "INR", Unit.LOTS, amount(quantity),
                amount(multiplier), amount(entry), new Quote(amount(mark), now, "Demo futures quote"), null, null,
                amount(margin), amount(pnl));
    }

    private static BigDecimal amount(String input) { return new BigDecimal(input); }
}
