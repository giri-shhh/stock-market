package com.markews.data_ingestion.upstox;

import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Pattern;

import com.markews.data_ingestion.portfolio.PortfolioData;
import com.markews.data_ingestion.portfolio.PortfolioData.Quote;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.MissingNode;

@Component
public class UpstoxPortfolioFeed {
    private static final DateTimeFormatter MONTHLY = DateTimeFormatter.ofPattern("yyMMM", Locale.ENGLISH);
    private static final Pattern ISIN = Pattern.compile("IN[A-Z0-9]{10}");
    private static final Duration EQUITY_FRESHNESS = Duration.ofSeconds(90);
    private static final int QUOTE_BATCH_SIZE = 200;
    private final UpstoxClient client;
    private final UpstoxMarkets market;
    private final Map<String, CachedEquity> equityCache = new ConcurrentHashMap<>();
    private final ReentrantLock equityRefresh = new ReentrantLock();

    UpstoxPortfolioFeed(UpstoxClient client, UpstoxMarkets market) {
        this.client = client;
        this.market = market;
    }

    public JsonNode holdings(String token) throws IOException, InterruptedException {
        return client.accountData("/v2/portfolio/long-term-holdings", token, true);
    }

    public JsonNode mutualFunds(String token) throws IOException, InterruptedException {
        return client.accountData("/v2/mf/holdings", token, true);
    }

    public JsonNode positions(String token) throws IOException, InterruptedException {
        return client.accountData("/v2/portfolio/short-term-positions", token, true);
    }

    public JsonNode orders(String token) throws IOException, InterruptedException {
        return client.accountData("/v2/order/retrieve-all", token, true);
    }

    public JsonNode executions(String token) throws IOException, InterruptedException {
        return client.accountData("/v2/order/trades/get-trades-for-day", token, true);
    }

    public Map<String, Quote> orderQuotes(Set<String> keys) throws IOException, InterruptedException {
        var result = new HashMap<String, Quote>();
        var missing = new java.util.ArrayList<Instrument>();
        var now = Instant.now();
        for (String key : keys) {
            var option = market.optionQuote(key);
            if (option != null && option.ltp() != null && option.timestamp() != null
                    && option.timestamp() > now.minusSeconds(30).toEpochMilli()) {
                result.put(key, new Quote(java.math.BigDecimal.valueOf(option.ltp()), Instant.ofEpochMilli(option.timestamp()), "Upstox", false));
                continue;
            }
            var current = mark(key);
            if (current != null && current.quote().at() != null && current.quote().at().isAfter(now.minusSeconds(5)))
                result.put(key, current.quote());
            else missing.add(new Instrument(key, key, "INR", false, false, EQUITY_FRESHNESS));
        }
        if (!missing.isEmpty() && client.enabled()) {
            var data = client.quotes(missing);
            for (var item : missing) {
                var price = UpstoxClient.quote(data, item, now);
                if (price != null) result.put(item.instrumentKey(), new Quote(price.last(), price.time(), "Upstox", false));
            }
        }
        return result;
    }

    public JsonNode funds(String token) throws IOException, InterruptedException {
        return client.accountData("/v3/user/get-funds-and-margin", token, false);
    }

    public JsonNode instrument(String key) {
        String exchange = key.split("[_|]", 2)[0];
        if (!java.util.Set.of("NSE", "BSE", "MCX").contains(exchange)) return MissingNode.getInstance();
        try {
            for (var row : client.cashMaster(exchange)) {
                if (key.equals(row.path("instrument_key").asText())) return row;
            }
        } catch (IOException unavailable) {
            // Instrument metadata is optional enrichment. Keep the provider's row visible.
        }
        return MissingNode.getInstance();
    }

    public JsonNode derivative(String exchange, String tradingSymbol) {
        JsonNode match = null;
        try {
            for (var row : client.cashMaster(exchange)) {
                if (!row.path("instrument_key").asText().startsWith(exchange + "_FO|")
                        || !derivativeSymbolMatches(row, tradingSymbol)) continue;
                if (match != null) return null;
                match = row;
            }
        } catch (IOException unavailable) {
            // The position can still be shown with its broker-reported data.
        }
        return match;
    }

    static boolean derivativeSymbolMatches(JsonNode row, String symbol) {
        if (symbol.equalsIgnoreCase(row.path("trading_symbol").asText())) return true;
        String underlying = row.path("underlying_symbol").asText().toUpperCase(Locale.ROOT);
        String type = row.path("instrument_type").asText();
        String compact = symbol.toUpperCase(Locale.ROOT);
        long expiry = row.path("expiry").asLong(0);
        if (underlying.isEmpty() || !compact.startsWith(underlying) || expiry <= 0) return false;
        var date = Instant.ofEpochMilli(expiry).atZone(PortfolioData.IST).toLocalDate();
        var strike = row.path("strike_price");
        if ("FUT".equals(type)) return compact.equals(underlying + MONTHLY.format(date).toUpperCase(Locale.ROOT) + type);
        if (!java.util.Set.of("CE", "PE").contains(type) || !strike.isNumber()) return false;
        String series = row.path("weekly").asBoolean(false)
                ? String.format(Locale.ROOT, "%02d%c%02d", date.getYear() % 100,
                        "123456789OND".charAt(date.getMonthValue() - 1), date.getDayOfMonth())
                : MONTHLY.format(date).toUpperCase(Locale.ROOT);
        return compact.equals(underlying + series + strike.decimalValue().stripTrailingZeros().toPlainString() + type);
    }

    public record Mark(Quote quote, java.math.BigDecimal previousClose) {}

    private record CachedEquity(Mark mark, Instant retryAt) {}

    public Mark mark(String key) {
        return market.quotes().quotes().stream().filter(quote -> key.equals(quote.instrumentKey()) || key.equals(quote.id()))
                .map(UpstoxPortfolioFeed::watchlistMark).filter(java.util.Objects::nonNull).findFirst().orElse(null);
    }

    public Map<String, Mark> equityMarks(Set<String> isins) {
        if (isins.isEmpty()) return Map.of();
        var now = Instant.now();
        var marks = new HashMap<String, Mark>();
        for (var quote : market.quotes().quotes()) {
            var key = quote.instrumentKey();
            if (key == null || !(key.startsWith("NSE_EQ|") || key.startsWith("BSE_EQ|"))) continue;
            String isin = key.substring(7);
            var mark = watchlistMark(quote);
            if (isins.contains(isin) && mark != null) marks.merge(isin, mark, UpstoxPortfolioFeed::newer);
        }
        var missing = isins.stream().filter(ISIN.asMatchPredicate()).filter(isin -> needsQuote(marks.get(isin), now)).toList();
        if (client.enabled() && missing.stream().anyMatch(isin -> due(isin, now))) refreshEquities(missing);
        for (var isin : isins) {
            var cached = equityCache.get(isin);
            if (cached != null && cached.mark() != null) marks.merge(isin, cached.mark(), UpstoxPortfolioFeed::newer);
        }
        return Map.copyOf(marks);
    }

    private void refreshEquities(List<String> isins) {
        equityRefresh.lock();
        try {
            var now = Instant.now();
            var due = isins.stream().filter(isin -> due(isin, now)).sorted().toList();
            equityCache.entrySet().removeIf(entry -> entry.getValue().retryAt().isBefore(now.minus(Duration.ofDays(7))));
            for (int start = 0; start < due.size() && market.requestsAllowed(); start += QUOTE_BATCH_SIZE) {
                var batch = due.subList(start, Math.min(start + QUOTE_BATCH_SIZE, due.size()));
                var nse = fetchEquities(batch, "NSE", now);
                var bse = fetchEquities(batch.stream().filter(isin -> needsQuote(nse.get(isin), now)).toList(), "BSE", now);
                var completed = Instant.now();
                for (var isin : batch) {
                    var former = equityCache.get(isin);
                    var mark = newer(nse.get(isin), bse.get(isin));
                    var best = newer(former == null ? null : former.mark(), mark);
                    equityCache.put(isin, new CachedEquity(best, completed.plusSeconds(mark == null ? 120 : 60)));
                }
            }
        } finally {
            equityRefresh.unlock();
        }
    }

    private Map<String, Mark> fetchEquities(List<String> isins, String exchange, Instant now) {
        if (isins.isEmpty() || !market.requestsAllowed()) return Map.of();
        var instruments = isins.stream()
                .map(isin -> new Instrument(isin, exchange + "_EQ|" + isin, "INR", false, false, EQUITY_FRESHNESS))
                .toList();
        var result = new HashMap<String, Mark>();
        try {
            var rows = client.quotes(instruments);
            for (var instrument : instruments) {
                var price = UpstoxClient.quote(rows, instrument, now);
                if (price == null || price.time().isAfter(now.plusSeconds(60))) continue;
                boolean stale = market.sessionActive(instrument, now) && price.time().isBefore(now.minus(EQUITY_FRESHNESS));
                result.put(instrument.id(), new Mark(
                        new Quote(price.last(), price.time(), "Upstox " + exchange + " quote", stale), price.previousClose()));
            }
        } catch (UpstoxClient.ProviderResponse failure) {
            if (failure.status == 429) market.providerFailure(failure);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
            // Keep the last priced mark when quote service is temporarily unavailable.
        }
        return result;
    }

    private boolean due(String isin, Instant now) {
        var cached = equityCache.get(isin);
        return cached == null || !now.isBefore(cached.retryAt());
    }

    private static boolean needsQuote(Mark mark, Instant now) {
        return mark == null || Boolean.TRUE.equals(mark.quote().stale())
                || mark.quote().at().isBefore(now.minus(Duration.ofDays(4)));
    }

    private static Mark newer(Mark first, Mark second) {
        if (first == null) return second;
        if (second == null) return first;
        int time = second.quote().at().compareTo(first.quote().at());
        return time > 0 || time == 0 && Boolean.TRUE.equals(first.quote().stale()) ? second : first;
    }

    private static Mark watchlistMark(UpstoxMarketState.Quote quote) {
        if (quote.value() == null || quote.value().signum() <= 0 || quote.timestamp() == null) return null;
        return new Mark(new Quote(quote.value(), Instant.ofEpochMilli(quote.timestamp()), "Upstox market feed",
                quote.freshness() == UpstoxMarketState.Freshness.STALE), quote.previousClose());
    }
}
