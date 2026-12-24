package com.markews.data_ingestion.portfolio;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.List;

import org.bson.types.Decimal128;
import org.springframework.data.annotation.Id;
import org.springframework.data.annotation.PersistenceCreator;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.data.mongodb.core.mapping.Field;
import org.springframework.data.mongodb.core.mapping.FieldType;

public final class PortfolioData {
    public static final ZoneId IST = ZoneId.of("Asia/Kolkata");

    private PortfolioData() {}

    public enum Broker {
        GROWW("Groww"), INDMONEY("INDmoney / INDstocks"), COINDCX("CoinDCX"), UPSTOX("Upstox");
        public final String label;
        Broker(String label) { this.label = label; }
    }

    public enum Scope { EQUITIES, MUTUAL_FUNDS, US_EQUITIES, CRYPTO_SPOT, POSITIONS, FUNDS }
    public enum Asset { INDIAN_STOCK, MUTUAL_FUND, US_STOCK, CRYPTO_SPOT, COMMODITY_ETF }
    public enum Segment { EQUITY, INDEX, MCX, CRYPTO, OTHER }
    public enum Contract { CASH, FUTURE, OPTION, PERPETUAL, UNKNOWN }
    public enum Unit { UNITS, LOTS }
    public record Account(Broker broker, String code) {
        public Account {
            if (broker == null || code == null || !code.matches("[a-zA-Z0-9_-]{1,48}"))
                throw new IllegalArgumentException("Invalid custody account.");
        }
        public String key() { return broker.name() + ":" + code; }
    }

    public record Quote(
            @Field(targetType = FieldType.DECIMAL128) BigDecimal value, Instant at, String source, Boolean stale) {
        @PersistenceCreator
        public Quote {}

        public Quote(BigDecimal value, Instant at, String source) {
            this(value, at, source, null);
        }
    }

    record GrowwHolding(
            @Field(targetType = FieldType.DECIMAL128) BigDecimal pledge,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal dematLocked,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal growwLocked,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal repledge,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal t1,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal dematFree,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal corporateActionAdditional,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal activeDematTransfer) {}

    public record Holding(String providerId, String instrumentId, String name, Asset asset, String folio,
            String currency, @Field(targetType = FieldType.DECIMAL128) BigDecimal quantity,
            Quote price, Quote fx, @Field(targetType = FieldType.DECIMAL128) BigDecimal cost,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal pledged,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal dayPnl, boolean mtf, GrowwHolding groww) {
        @PersistenceCreator
        public Holding {}

        public Holding(String providerId, String instrumentId, String name, Asset asset, String folio,
                String currency, BigDecimal quantity, Quote price, Quote fx, BigDecimal cost, BigDecimal pledged,
                BigDecimal dayPnl, boolean mtf) {
            this(providerId, instrumentId, name, asset, folio, currency, quantity, price, fx, cost, pledged, dayPnl, mtf, null);
        }

        String custodyKey() {
            return asset == Asset.MUTUAL_FUND ? instrumentId + ":" + folio : instrumentId;
        }
    }

    record GrowwPosition(String exchange, String segment, String product, String isin, String underlyingKey,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal creditPrice,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal debitPrice,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal carryForwardCreditPrice,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal carryForwardDebitPrice,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal netCarryForwardPrice,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal realizedPnl) {}

    public record Position(String providerId, String instrumentId, String name, Segment segment,
            Contract contract, String expiry, String currency, Unit unit,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal quantity,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal multiplier,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal entry, Quote mark, Quote underlying, Quote fx,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal margin,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal pnl, GrowwPosition groww) {
        @PersistenceCreator
        public Position {}

        public Position(String providerId, String instrumentId, String name, Segment segment, Contract contract,
                String expiry, String currency, Unit unit, BigDecimal quantity, BigDecimal multiplier, BigDecimal entry,
                Quote mark, Quote underlying, Quote fx, BigDecimal margin, BigDecimal pnl) {
            this(providerId, instrumentId, name, segment, contract, expiry, currency, unit, quantity, multiplier,
                    entry, mark, underlying, fx, margin, pnl, null);
        }
    }

    public record Funds(@Field(targetType = FieldType.DECIMAL128) BigDecimal cash,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal collateral,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal buyingPower,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal mtfLiability) {}

    public record Snapshot(Instant asOf, List<Holding> holdings, List<Position> positions, Funds funds) {
        public Snapshot {
            holdings = List.copyOf(holdings);
            positions = List.copyOf(positions);
        }

        public static Snapshot holdings(Instant at, List<Holding> rows) {
            return new Snapshot(at, rows, List.of(), null);
        }

        public static Snapshot positions(Instant at, List<Position> rows) {
            return new Snapshot(at, List.of(), rows, null);
        }

        public static Snapshot funds(Instant at, Funds funds) {
            return new Snapshot(at, List.of(), List.of(), funds);
        }

        void validate(Scope scope) {
            require(asOf != null && holdings.size() <= 2000 && positions.size() <= 2000, "Invalid snapshot.");
            require((scope == Scope.FUNDS) == (funds != null)
                    && (scope == Scope.POSITIONS || positions.isEmpty())
                    && (scope != Scope.POSITIONS && scope != Scope.FUNDS || holdings.isEmpty()), "Invalid snapshot scope.");
            var seen = new HashSet<String>();
            for (var row : holdings) {
                validateHolding(row, asOf);
                require(scope == scope(row.asset) && seen.add(row.custodyKey()), "Duplicate or out-of-scope holding.");
            }
            for (var row : positions) {
                require(label(row.providerId) && label(row.instrumentId) && label(row.name)
                        && row.unit != null && row.contract != null && row.segment != null && currency(row.currency)
                        && row.quantity != null && (row.groww != null || row.quantity.signum() != 0) && seen.add(row.providerId),
                        "Invalid or duplicate position.");
                if (row.expiry != null) LocalDate.parse(row.expiry);
                decimals(row.quantity, row.multiplier, row.entry, row.margin, row.pnl);
                require(row.multiplier == null || row.multiplier.signum() > 0, "Invalid contract multiplier.");
                validateQuote(row.mark, asOf);
                validateQuote(row.underlying, asOf);
                validateQuote(row.fx, asOf);
            }
            if (funds != null) {
                require(funds.cash != null || funds.collateral != null || funds.buyingPower != null
                        || funds.mtfLiability != null, "Missing account balances.");
                decimals(funds.cash, funds.collateral, funds.buyingPower, funds.mtfLiability);
                require(funds.mtfLiability == null || funds.mtfLiability.signum() >= 0, "Invalid MTF liability.");
            }
        }
    }

    static Scope scope(Asset asset) {
        return switch (asset) {
            case INDIAN_STOCK, COMMODITY_ETF -> Scope.EQUITIES;
            case MUTUAL_FUND -> Scope.MUTUAL_FUNDS;
            case US_STOCK -> Scope.US_EQUITIES;
            case CRYPTO_SPOT -> Scope.CRYPTO_SPOT;
        };
    }

    static void validateHolding(Holding row, Instant asOf) {
        require(label(row.providerId) && label(row.instrumentId) && label(row.name) && row.asset != null
                && currency(row.currency) && row.quantity != null
                && (row.groww == null ? row.quantity.signum() > 0 : row.quantity.signum() >= 0), "Invalid holding.");
        require(row.asset != Asset.MUTUAL_FUND || label(row.folio), "A fund requires a folio or demat account.");
        require(row.folio == null || row.folio.matches("[A-Z0-9/_-]{1,80}"), "Invalid folio or demat identifier.");
        require(row.pledged == null || row.pledged.signum() >= 0 && row.pledged.compareTo(row.quantity) <= 0,
                "Pledged units must be within owned units.");
        require(row.cost == null || row.cost.signum() >= 0, "Cost cannot be negative.");
        decimals(row.quantity, row.cost, row.pledged, row.dayPnl);
        validateQuote(row.price, asOf);
        validateQuote(row.fx, asOf);
    }

    private static void validateQuote(Quote quote, Instant asOf) {
        if (quote == null) return;
        require(quote.value != null && quote.value.signum() > 0 && label(quote.source)
                && (quote.at == null || !quote.at.isAfter(asOf.plusSeconds(60))), "Invalid price, FX, or timestamp.");
        decimals(quote.value);
    }

    static void decimals(BigDecimal... values) {
        for (var value : values) {
            if (value != null) new Decimal128(value);
        }
    }

    static boolean currency(String value) {
        if ("USDT".equals(value)) return true;
        if (value == null || !value.matches("[A-Z]{3}")) return false;
        try {
            java.util.Currency.getInstance(value);
            return true;
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    static boolean label(String value) { return value != null && !value.isBlank() && value.length() <= 180; }
    static String decimal(BigDecimal value) { return value == null ? null : value.stripTrailingZeros().toPlainString(); }
    static void require(boolean condition, String message) {
        if (!condition) throw new IllegalArgumentException(message);
    }

    enum SyncFailure { RECONNECT, AUTHORIZATION, ACCESS, NETWORK, RATE_LIMIT, INVALID_RESPONSE }
    record SyncIssue(SyncFailure kind, Instant retryAt, String credentialFingerprint) {}

    @Document("portfolio_scopes")
    record StoredScope(@Id String id, String owner, Account account, Scope scope, Snapshot snapshot,
            Instant lastSuccess, Instant lastAttempt, boolean failed, SyncIssue issue) {
        @PersistenceCreator
        StoredScope {}

        StoredScope(String id, String owner, Account account, Scope scope, Snapshot snapshot,
                Instant lastSuccess, Instant lastAttempt, boolean failed) {
            this(id, owner, account, scope, snapshot, lastSuccess, lastAttempt, failed, null);
        }
    }

    @Document("portfolio_accounts")
    record StoredAccount(@Id String id, String owner, Account account, Instant addedAt) {}

    @Document("portfolio_imports")
    record Statement(@Id String id, String owner, Account account, Snapshot snapshot, List<Scope> coverage,
            List<Integer> lines, Instant createdAt, Instant confirmedAt, Instant expiresAt) {
        List<Scope> coveredScopes() {
            return coverage == null ? snapshot.holdings().stream().map(row -> scope(row.asset())).distinct().toList()
                    : coverage;
        }
    }

    @Document("portfolio_valuations")
    record Valuation(@Id String id, String owner, String day, Instant recordedAt,
            @Field(targetType = FieldType.DECIMAL128) BigDecimal equity, boolean partial) {}
}
