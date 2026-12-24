package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;

final class PortfolioCsv {
    static final String HEADER = "provider,account_id,as_of,instrument_id,name,asset_class,folio,currency,quantity,"
            + "price,price_at,fx_rate,fx_at,cost,pledged_quantity,day_pnl,mtf";

    record Row(int line, String instrument, String quantity, String status, String message) {}
    record Parsed(Account account, Snapshot snapshot, List<Scope> coverage, List<Integer> lines, List<Row> rows) {
        boolean valid() { return snapshot != null && rows.stream().noneMatch(row -> "INVALID".equals(row.status)); }
    }

    private PortfolioCsv() {}

    static Parsed parse(String text, Instant now) {
        String[] lines = text.replaceFirst("^\uFEFF", "").split("\\R", -1);
        require(lines.length <= 2002 && HEADER.equals(lines[0]), "Use the normalized holdings CSV header and at most 2,000 rows.");
        var rows = new ArrayList<Row>();
        var holdings = new ArrayList<Holding>();
        var validLines = new ArrayList<Integer>();
        var seen = new HashSet<String>();
        var coverage = EnumSet.noneOf(Scope.class);
        var explicitlyEmpty = EnumSet.noneOf(Scope.class);
        Account account = null;
        Instant asOf = null;
        for (int i = 1; i < lines.length; i++) {
            if (lines[i].isBlank()) continue;
            List<String> cells = List.of();
            try {
                cells = cells(lines[i]);
                require(cells.size() == 17, "Expected 17 columns.");
                var rowAccount = new Account(Broker.valueOf(cells.get(0).toUpperCase(Locale.ROOT)), cells.get(1));
                var rowTime = Instant.parse(cells.get(2));
                require(!rowTime.isAfter(now), "Statement date cannot be in the future.");
                require(account == null || account.equals(rowAccount) && asOf.equals(rowTime),
                        "Use one custody account and one statement timestamp per file.");
                var asset = Asset.valueOf(cells.get(5).toUpperCase(Locale.ROOT));
                String instrument = cells.get(3).toUpperCase(Locale.ROOT);
                var scope = scope(asset);
                if (instrument.isEmpty() && "0".equals(cells.get(8))) {
                    require(cells.get(4).isBlank() && cells.get(6).isBlank() && cells.get(7).isBlank()
                            && cells.subList(9, 17).stream().allMatch(String::isBlank), "An empty scope accepts only its asset class and quantity 0.");
                    require(coverage.add(scope), "An empty scope cannot include other rows for that scope.");
                    explicitlyEmpty.add(scope);
                    account = rowAccount;
                    asOf = rowTime;
                    validLines.add(i + 1);
                    rows.add(new Row(i + 1, scope.name(), "0", "READY", "Complete empty scope"));
                    continue;
                }
                require(!explicitlyEmpty.contains(scope), "An empty scope cannot include other rows for that scope.");
                require(instrument.matches("[A-Z0-9][A-Z0-9._:/-]{0,79}"), "Invalid canonical instrument ID.");
                require(asset != Asset.INDIAN_STOCK && asset != Asset.MUTUAL_FUND && asset != Asset.COMMODITY_ETF
                        || instrument.matches("IN[A-Z0-9]{10}"), "Indian securities require their 12-character ISIN.");
                var currency = cells.get(7).toUpperCase(Locale.ROOT);
                require(asset == Asset.US_STOCK || asset == Asset.CRYPTO_SPOT || "INR".equals(currency),
                        "Indian securities must be quoted in INR.");
                var mtf = cells.get(16);
                require(mtf.isEmpty() || "true".equals(mtf) || "false".equals(mtf), "MTF must be true, false, or blank.");
                var holding = new Holding("statement:" + instrument, instrument, cells.get(4), asset,
                        cells.get(6).isEmpty() ? null : cells.get(6).toUpperCase(Locale.ROOT), currency, number(cells.get(8)),
                        quote(cells, 9, "Statement"), quote(cells, 11, "Statement FX"), number(cells.get(13)),
                        number(cells.get(14)), number(cells.get(15)), "true".equals(mtf));
                validateHolding(holding, rowTime);
                require(seen.add(holding.custodyKey()), "Duplicate instrument and custody in this file.");
                coverage.add(scope);
                account = rowAccount;
                asOf = rowTime;
                holdings.add(holding);
                validLines.add(i + 1);
                rows.add(new Row(i + 1, instrument, decimal(holding.quantity()), "READY", "Ready to import"));
            } catch (java.time.DateTimeException invalidDate) {
                rows.add(new Row(i + 1, cell(cells, 3), cell(cells, 8), "INVALID", "Use an ISO 8601 timestamp, including the time zone."));
            } catch (NumberFormatException | ArithmeticException invalidNumber) {
                rows.add(new Row(i + 1, cell(cells, 3), cell(cells, 8), "INVALID", "Use a decimal that fits Decimal128."));
            } catch (IllegalArgumentException invalid) {
                String message = invalid.getMessage();
                if (message == null || message.startsWith("No enum constant")) message = "Unsupported provider or asset class.";
                rows.add(new Row(i + 1, cell(cells, 3), cell(cells, 8), "INVALID", message));
            }
        }
        require(!rows.isEmpty(), "Include at least one holdings row.");
        return new Parsed(account, asOf == null ? null : Snapshot.holdings(asOf, holdings), List.copyOf(coverage), validLines, rows);
    }

    private static String cell(List<String> cells, int index) {
        if (cells.size() <= index) return "";
        String value = cells.get(index);
        return value.substring(0, Math.min(value.length(), 100));
    }

    private static BigDecimal number(String value) {
        if (value.isEmpty()) return null;
        if (value.length() > 70 || !value.matches("-?[0-9]+(?:\\.[0-9]+)?")) throw new NumberFormatException();
        return new BigDecimal(value);
    }

    private static Quote quote(List<String> cells, int column, String source) {
        String time = cells.get(column + 1);
        var value = number(cells.get(column));
        require((value == null) == time.isBlank(), "Provide both the value and its timestamp, or leave both blank.");
        return value == null ? null : new Quote(value, Instant.parse(time), source);
    }

    private static List<String> cells(String line) {
        var result = new ArrayList<String>();
        var cell = new StringBuilder();
        boolean quoted = false;
        boolean closed = false;
        for (int i = 0; i < line.length(); i++) {
            char ch = line.charAt(i);
            if (quoted && ch == '"' && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                cell.append(ch);
                i++;
            } else if (ch == '"' && quoted) {
                quoted = false;
                closed = true;
            } else if (ch == ',' && !quoted) {
                result.add(cell.toString().trim());
                cell.setLength(0);
                closed = false;
            } else if (ch == '"' && cell.isEmpty() && !closed) {
                quoted = true;
            } else {
                require(!closed && (quoted || ch != '"'), "Invalid CSV quoting.");
                cell.append(ch);
            }
        }
        require(!quoted, "Close the quoted field on the same line.");
        result.add(cell.toString().trim());
        return result;
    }
}
