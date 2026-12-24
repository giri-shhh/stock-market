package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.upstox.UpstoxClient.positive;
import static com.markews.data_ingestion.upstox.UpstoxClient.time;
import static com.markews.data_ingestion.upstox.UpstoxMarketState.sessionDate;

import java.io.IOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import com.markews.data_ingestion.upstox.UpstoxMarketState.Bar;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Market;
import com.markews.data_ingestion.upstox.UpstoxMarketState.Quote;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.JsonNode;

@Service
class UpstoxIndices {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) { options.telemetry = metrics; }

    private static final Logger LOG = LoggerFactory.getLogger(UpstoxIndices.class);
    private static final Pattern CSV_FIELD = Pattern.compile("(?:\"((?:[^\"]|\"\")*)\"|([^,\"]*))(?:,|$)");
    private static final Duration CONTRACT_TTL = Duration.ofHours(1);
    private final UpstoxClient client;
    private final UpstoxMarkets market;
    private final List<Instrument> indices;
    private final Map<String, String> stockIds;
    private final UpstoxScreenerHistory equityHistory;
    private final Cache<String, List<Bar>> daily = new Cache<>();
    private final Cache<String, List<Bar>> minute = new Cache<>();
    private record HistoryPage(String id, LocalDate before, boolean daily) {}
    private final Cache<HistoryPage, List<Bar>> history = new Cache<>();
    private final Cache<String, Summary> summaries = new Cache<>();
    private final Cache<String, List<Member>> rosters = new Cache<>();
    private final Cache<String, Map<String, MemberPrice>> memberPrices = new Cache<>();
    private final UpstoxOptionChains options;
    private final Cache<String, List<Contract>> futures = new Cache<>();
    private final Cache<String, List<FutureQuote>> futureQuotes = new Cache<>();
    private final Cache<Contract, Depth> depths = new Cache<>();

    UpstoxIndices(UpstoxClient client, UpstoxMarkets market, UpstoxWatchlist config, UpstoxScreenerHistory equityHistory) {
        this.client = client;
        this.market = market;
        this.equityHistory = equityHistory;
        options = new UpstoxOptionChains(client, market, Clock.systemUTC());
        indices = config.watchlist().stream().filter(Instrument::index).toList();
        stockIds = config.watchlist().stream().filter(UpstoxStocks::isEquity)
                .collect(Collectors.toUnmodifiableMap(Instrument::instrumentKey, UpstoxStocks::stockId));
    }

    List<Index> directory() {
        return indices.stream().map(instrument -> {
            boolean nifty = instrument.id().equals("nifty-50");
            var group = instrument.global() ? "global" : "indian";
            var label = instrument.instrumentKey().split("\\|", 2)[1];
            var exchange = instrument.global() ? null : instrument.segment().replace("_INDEX", "");
            return new Index(instrument.id(), label, group, exchange, instrument.minuteCandles(), insights(instrument),
                    nifty ? List.of("terminal", "overview", "technicals", "constituents", "options", "futures", "orders")
                            : optionUnderlying(instrument) ? List.of("terminal", "overview", "technicals", "options")
                            : List.of("terminal", "overview", "technicals"));
        }).toList();
    }

    List<Bar> daily(String id) {
        var instrument = index(id);
        return provider(daily, id, Duration.ofMinutes(5), List.of(),
                () -> uniqueBars(client.indexDaily(instrument, today())));
    }

    List<Bar> minute(String id) {
        var instrument = index(id);
        if (instrument.minuteCandles()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return provider(minute, id, Duration.ofSeconds(30), List.of(), () -> {
            var started = Instant.now();
            var date = sessionDate(started);
            var closed = "sensex".equals(id) ? market.completedIndexSession(instrument) : null;
            // After IST midnight the intraday response may still contain the last trading day.
            var target = closed != null && closed.isBefore(date) ? closed : date;
            var bars = uniqueBars(client.intraday(instrument, target));
            if (bars.isEmpty() || closed != null && bars.size() < 2) {
                bars = uniqueBars(client.historical(instrument, date));
            }
            if ("sensex".equals(id)) market.rememberIndexMinutes(instrument, bars, started);
            return bars;
        });
    }

    List<Bar> historyBefore(String id, LocalDate before, boolean daily) {
        var instrument = index(id);
        if (before.isAfter(today()) || before.getYear() < 1900) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        var page = new HistoryPage(id, before, daily);
        List<Bar> result = provider(history, page, Duration.ofMinutes(5), null, () -> {
            var bars = daily ? client.indexDaily(instrument, before.minusDays(1))
                    : client.previousMinutes(instrument, before);
            return uniqueBars(bars.stream()
                    .filter(bar -> sessionDate(Instant.ofEpochMilli(bar.start())).isBefore(before)).toList());
        });
        if (result == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        return result;
    }

    private static List<Bar> uniqueBars(List<Bar> bars) {
        var byStart = new TreeMap<Long, Bar>();
        bars.forEach(bar -> byStart.put(bar.start(), new Bar(bar.start(), bar.open(), bar.high(), bar.low(), bar.close(), null)));
        return List.copyOf(byStart.values());
    }

    Summary summary(String id) {
        var instrument = index(id);
        return provider(summaries, id, Duration.ofSeconds(30), null,
                () -> parseSummary(UpstoxClient.quoteRow(client.quotes(List.of(instrument)), instrument)));
    }

    static Summary parseSummary(JsonNode row) {
        var ohlc = row.path("ohlc");
        var start = time(ohlc.path("ts"));
        var asOf = time(row.path("last_trade_time"));
        return new Summary(start == null ? null : sessionDate(start), millis(asOf), positive(ohlc.path("open")),
                positive(ohlc.path("low")), positive(ohlc.path("high")),
                positive(row.path("year_low")), positive(row.path("year_high")));
    }

    record Insights(boolean constituents, boolean history, boolean futuresDepth, boolean depthStream) {}
    private record Roster(String file, int size) {}
    private static final Map<String, Roster> NSE_ROSTERS = Map.ofEntries(
            Map.entry("bank-nifty", new Roster("ind_niftybanklist.csv", 14)),
            Map.entry("nifty-midcap-100", new Roster("ind_niftymidcap100list.csv", 100)),
            Map.entry("nifty-smallcap-100", new Roster("ind_niftysmallcap100list.csv", 100)),
            Map.entry("nifty-next-50", new Roster("ind_niftynext50list.csv", 50)),
            Map.entry("nifty-500-value-50", new Roster("ind_nifty500Value50_list.csv", 50)),
            Map.entry("nifty-it", new Roster("ind_niftyitlist.csv", 10)),
            Map.entry("nifty-fmcg", new Roster("ind_niftyfmcglist.csv", 15)),
            Map.entry("nifty-pharma", new Roster("ind_niftypharmalist.csv", 20)),
            Map.entry("nifty-metal", new Roster("ind_niftymetallist.csv", 15)),
            Map.entry("nifty-oil-and-gas", new Roster("ind_niftyoilgaslist.csv", 15)),
            Map.entry("nifty-auto", new Roster("ind_niftyautolist.csv", 15)),
            Map.entry("fin-nifty", new Roster("ind_niftyfinancelist.csv", 20)));

    private static Insights insights(Instrument index) {
        boolean sensex = index.id().equals("sensex") && index.instrumentKey().equals("BSE_INDEX|SENSEX");
        boolean nse = index.segment().equals("NSE_INDEX")
                && (index.id().equals("nifty-50") || NSE_ROSTERS.containsKey(index.id()));
        boolean futures = sensex || nse && switch (index.id()) {
            case "nifty-50", "bank-nifty", "fin-nifty", "nifty-next-50" -> true;
            default -> false;
        };
        return new Insights(nse || sensex, nse, futures, futures);
    }

    private List<Member> roster(String id, boolean history) {
        var support = insights(index(id));
        if (!support.constituents() || history && !support.history()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if (id.equals("nifty-50")) return stockRoster(false);
        return rosters.read(id, Duration.ofHours(4), Duration.ofDays(1), List.of(), () -> {
            if (id.equals("sensex")) return sensexMembers(client.sensexRoster(), client.cashMaster("BSE"));
            var source = NSE_ROSTERS.get(id);
            return parseRoster(client.niftyRoster(source.file()), source.size());
        });
    }

    Map<String, String> screeningIndices() {
        var names = new java.util.TreeMap<String, String>();
        directory().stream().filter(index -> NSE_ROSTERS.containsKey(index.id()))
                .forEach(index -> names.put(index.id(), index.label()));
        names.put("nifty-100", "NIFTY 100");
        names.put("nifty-200", "NIFTY 200");
        names.put("nifty-50", "NIFTY 50");
        names.put("nifty-500", "NIFTY 500");
        return names;
    }

    List<Member> screeningMembers(String id) {
        return switch (id) {
            case "nifty-50", "nifty-500" -> stockRoster(id.equals("nifty-500"));
            case "nifty-100", "nifty-200" -> rosters.read(id, Duration.ofHours(4), Duration.ofDays(1), List.of(),
                    () -> parseRoster(client.niftyRoster("ind_nifty" + id.substring(6) + "list.csv"),
                            Integer.parseInt(id.substring(6))));
            default -> roster(id, false);
        };
    }

    static List<Member> sensexMembers(JsonNode rows, JsonNode master) throws IOException {
        var listings = new HashMap<String, JsonNode>();
        for (var listing : master) {
            if ("BSE_EQ".equals(listing.path("segment").asText()))
                listings.put(listing.path("exchange_token").asText(), listing);
        }
        var members = new HashMap<String, Member>();
        for (var row : rows) {
            var listing = listings.get(row.path("SCRIP_CODE").asText());
            if (row.path("index_Code").asInt() != 16 || listing == null) throw new IOException("Unknown Sensex listing");
            var key = listing.path("instrument_key").asText("");
            var symbol = listing.path("trading_symbol").asText("");
            if (!key.matches("BSE_EQ[|]IN[A-Z0-9]{10}") || symbol.isBlank()) throw new IOException("Invalid BSE listing");
            members.put(key, new Member(key, symbol, row.path("SCRIPNAME").asText(symbol), row.path("Industry_name").asText("")));
        }
        if (members.size() < 30 || members.size() > 35) throw new IOException("Invalid Sensex roster");
        return members.values().stream().sorted(Comparator.comparing(Member::symbol)).toList();
    }

    List<Constituent> constituents(String id) {
        var roster = roster(id, false);
        if (roster.isEmpty()) return List.of();
        var snapshot = market.quotes();
        var cached = snapshot.quotes().stream().filter(quote -> quote.instrumentKey().matches("(NSE|BSE)_EQ[|].+"))
                .collect(Collectors.toMap(Quote::instrumentKey, quote -> quote));
        var missing = roster.stream().filter(member -> {
            var quote = cached.get(member.key());
            return quote == null || quote.value() == null;
        }).toList();
        var rest = missing.isEmpty() ? Map.<String, MemberPrice>of() : provider(memberPrices, id + missing.stream().map(Member::key).toList(),
                Duration.ofSeconds(30), Map.of(), () -> fetchMemberPrices(id, missing));
        return roster.stream().map(member -> {
            var quote = cached.get(member.key());
            var price = quote == null || quote.value() == null ? rest.get(member.key()) : new MemberPrice(quote.value(), quote.sessionChangePercent(),
                    quote.timestamp(), quote.session(), quote.marketState(), quote.freshnessMs(), quote.delivery() != null
                    && quote.delivery() == UpstoxMarketState.Delivery.STREAM);
            return new Constituent(member.symbol(), member.name(), member.sector(), price, stockIds.get(member.key()), member.key());
        }).toList();
    }

    ConstituentHistory constituentHistory(String id) {
        var roster = roster(id, true);
        var archive = equityHistory.read(Instant.now());
        var sessions = archive.sessions().stream().map(session -> {
            var closes = new HashMap<String, BigDecimal>();
            for (var member : roster) {
                var close = session.equities().get(member.key());
                if (close != null) closes.put(member.key(), close.price());
            }
            return new ConstituentCloses(session.date(), closes);
        }).toList();
        return new ConstituentHistory(archive.loading(), sessions);
    }

    ConstituentMovement constituentMovement(String id, LocalDate start, LocalDate end) {
        var roster = roster(id, true);
        if (start.isAfter(end)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Reversed session range");
        var archive = equityHistory.read(Instant.now());
        return new ConstituentMovement(archive.loading(), rangeReturns(archive.sessions(), start, end,
                roster));
    }

    static Map<String, BigDecimal> rangeReturns(List<UpstoxScreenerHistory.Session> sessions,
            LocalDate start, LocalDate end, List<Member> roster) {
        if (sessions.stream().noneMatch(session -> session.date().equals(start))) return Map.of();
        var baseline = sessions.stream().filter(session -> session.date().isBefore(start))
                .max(Comparator.comparing(UpstoxScreenerHistory.Session::date)).orElse(null);
        var last = sessions.stream().filter(session -> session.date().equals(end)).findFirst().orElse(null);
        if (baseline == null || last == null) return Map.of();
        var returns = new HashMap<String, BigDecimal>();
        for (var member : roster) {
            var before = baseline.equities().get(member.key());
            var after = last.equities().get(member.key());
            if (before != null && after != null) returns.put(member.key(), percent(after.price(), before.price()));
        }
        return returns;
    }

    static List<Member> parseRoster(String csv) throws IOException {
        return parseRoster(csv, 50);
    }

    List<Member> stockRoster(boolean broad) {
        return rosters.read(broad ? "nifty-500" : "nifty-50", Duration.ofHours(4), Duration.ofDays(1), List.of(),
                () -> broad ? parseRoster(client.nifty500Constituents(), 500) : parseRoster(client.niftyConstituents()));
    }

    private static List<Member> parseRoster(String csv, int size) throws IOException {
        var lines = csv.strip().replace("\uFEFF", "").lines().toList();
        if (lines.isEmpty() || !lines.getFirst().equals("Company Name,Industry,Symbol,Series,ISIN Code")) {
            throw new IOException("Invalid Nifty roster header");
        }
        var members = new HashMap<String, Member>();
        for (var line : lines.subList(1, lines.size())) {
            var fields = new ArrayList<String>();
            var matcher = CSV_FIELD.matcher(line);
            int end = 0;
            while (matcher.find() && matcher.start() == end && fields.size() < 5) {
                end = matcher.end();
                fields.add(matcher.group(1) == null ? matcher.group(2) : matcher.group(1).replace("\"\"", "\""));
            }
            if (end != line.length() || fields.size() != 5 || !fields.get(4).matches("IN[A-Z0-9]{10}")
                    || fields.get(0).isBlank() || fields.get(1).isBlank() || fields.get(2).isBlank()) {
                throw new IOException("Invalid Nifty constituent");
            }
            var key = "NSE_EQ|" + fields.get(4);
            members.put(key, new Member(key, fields.get(2), fields.get(0), fields.get(1)));
        }
        if (members.size() < size) throw new IOException("Incomplete Nifty " + size + " roster");
        // Demergers can temporarily put an additional listing in the official roster.
        if (members.size() > size + 5) throw new IOException("Oversized Nifty " + size + " roster");
        return members.values().stream().sorted(Comparator.comparing(Member::symbol)).toList();
    }

    private Map<String, MemberPrice> fetchMemberPrices(String id, List<Member> members) throws IOException, InterruptedException {
        var instruments = members.stream().map(member -> instrument(member.symbol(), member.key())).toList();
        var data = client.quotes(instruments);
        var now = Instant.now();
        var snapshot = market.quotes();
        var state = snapshot.quotes().stream().filter(quote -> quote.id().equals(id))
                .map(Quote::marketState).findFirst().orElse(Market.UNKNOWN);
        var prices = new HashMap<String, MemberPrice>();
        for (var instrument : instruments) {
            var quote = UpstoxClient.quote(data, instrument, now);
            if (quote == null || quote.time().isAfter(now.plusSeconds(60))) continue;
            prices.put(instrument.instrumentKey(), new MemberPrice(quote.last(), percent(quote.last(), quote.previousClose()),
                    millis(quote.time()), sessionDate(quote.time()), state, snapshot.freshnessMs(), false));
        }
        return Map.copyOf(prices);
    }

    List<LocalDate> expiries(String id) {
        return options.expiries(optionIndex(id));
    }

    UpstoxOptionChains.Chain chain(String id, LocalDate expiry) {
        return options.chain(optionIndex(id), expiry);
    }

    SseEmitter subscribeOptions(String id, LocalDate expiry) {
        return market.subscribeOptions(options.streamSelection(optionIndex(id), expiry));
    }

    OptionHistory optionHistory(String id, String key, LocalDate expiry, LocalDate from, LocalDate through) {
        var underlying = nifty(id);
        var now = Instant.now();
        var today = sessionDate(now);
        if (!key.matches("NSE_FO\\|[0-9]{1,15}") || from.isAfter(through)
                || from.isBefore(through.minusDays(7)) || through.isAfter(today) || through.isAfter(expiry)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        boolean expired = !UpstoxOptionChains.active(expiry, now, null);
        if (!client.enabled() || !market.requestsAllowed()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        }
        if (!expired && options.contracts(underlying).stream().noneMatch(contract ->
                contract.key().equals(key) && contract.expiry().equals(expiry))) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        try {
            var bars = client.optionMinutes(underlying, instrument(key, key), expiry, from, through, expired);
            var byStart = new TreeMap<Long, Bar>();
            if (bars == null) return new OptionHistory("EXPIRED_UNAVAILABLE", List.of());
            for (var bar : bars) {
                var date = sessionDate(Instant.ofEpochMilli(bar.start()));
                if (!date.isBefore(from) && !date.isAfter(through)) byStart.put(bar.start(), bar);
            }
            return new OptionHistory("AVAILABLE", List.copyOf(byStart.values()));
        } catch (UpstoxClient.ProviderResponse failure) {
            if (expired && "UDAPI1149".equals(failure.code)) return new OptionHistory("PLUS_REQUIRED", List.of());
            if (failure.status == 429) market.providerFailure(failure);
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        } catch (IOException failure) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        }
    }

    record OptionHistory(String status, List<Bar> candles) {}

    List<LocalDate> expiries(Instrument underlying) {
        return options.expiries(underlying);
    }

    UpstoxOptionChains.Chain chain(Instrument underlying, LocalDate expiry) {
        return options.chain(underlying, expiry);
    }

    private Instrument futuresIndex(String id) {
        var underlying = index(id);
        if (!insights(underlying).futuresDepth()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return underlying;
    }

    List<FutureQuote> futures(String id) {
        return futures(futuresIndex(id));
    }

    List<FutureQuote> futures(Instrument underlying) {
        var id = underlying.id();
        var contracts = futureContracts(underlying);
        if (contracts.isEmpty()) return List.of();
        var quotes = provider(futureQuotes, id, Duration.ofSeconds(15), List.of(), () -> {
            var data = client.quotes(contracts.stream().map(contract -> instrument(contract.key(), contract.key())).toList());
            var now = Instant.now();
            return contracts.stream().map(contract -> parseFuture(contract, data, now)).toList();
        });
        var byKey = quotes.stream().collect(Collectors.toMap(FutureQuote::key, quote -> quote));
        return contracts.stream().map(contract -> byKey.getOrDefault(contract.key(),
                new FutureQuote(contract.key(), contract.label(), contract.expiry(), null, null, null, null, null, null))).toList();
    }

    static FutureQuote parseFuture(Contract contract, JsonNode data, Instant now) {
        var instrument = instrument(contract.key(), contract.key());
        var row = UpstoxClient.quoteRow(data, instrument);
        var price = UpstoxClient.quote(data, instrument, now);
        var timestamp = price == null ? null : validTime(price.time(), now);
        var last = price == null ? null : price.last();
        var close = price == null ? null : price.previousClose();
        return new FutureQuote(contract.key(), contract.label(), contract.expiry(), last,
                close == null ? null : last.subtract(close), percent(last, close), nonnegative(row.path("oi")),
                millis(timestamp), timestamp == null ? null : sessionDate(timestamp));
    }

    Depth depth(String id, String key, LocalDate expiry) {
        return depth(depthContract(id, key, expiry));
    }

    Depth depth(Instrument underlying, String key, LocalDate expiry) {
        var contract = depthContract(underlying, key, expiry);
        return depth(contract);
    }

    Contract depthContract(String id, String key, LocalDate expiry) {
        return depthContract(expiry == null ? futuresIndex(id) : nifty(id), key, expiry);
    }

    Contract depthContract(Instrument underlying, String key, LocalDate expiry) {
        return expiry == null ? futureContract(underlying, key) : options.contracts(underlying).stream()
                .filter(candidate -> candidate.key().equals(key) && candidate.expiry().equals(expiry)
                        && !candidate.expiry().isBefore(today())).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    private Depth depth(Contract contract) {
        var instrument = instrument(contract.key(), contract.key());
        return provider(depths, contract, Duration.ofSeconds(10), null, () -> {
            var quote = UpstoxClient.quoteRow(client.quotes(List.of(instrument)), instrument);
            var depth = quote.path("depth");
            var timestamp = validTime(time(quote.path("timestamp")), Instant.now());
            return new Depth(contract.key(), contract.label(), contract.expiry(), millis(timestamp),
                    levels(depth.path("buy")), levels(depth.path("sell")));
        });
    }

    SseEmitter subscribeFuturesDepth(String id, String key) {
        return market.subscribeDepth(futureContract(futuresIndex(id), key));
    }

    private Contract futureContract(Instrument underlying, String key) {
        return futureContracts(underlying).stream().filter(contract -> contract.key().equals(key)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    static List<Level> levels(JsonNode rows) {
        var levels = new ArrayList<Level>();
        for (var row : rows) {
            var price = positive(row.path("price"));
            var quantity = positive(row.path("quantity"));
            if (price != null && quantity != null) levels.add(new Level(price, quantity));
        }
        return List.copyOf(levels);
    }

    private List<Contract> futureContracts(Instrument instrument) {
        var now = Instant.now();
        return futures.read(instrument.id(), CONTRACT_TTL, Duration.ofDays(1), List.of(),
                () -> parseContracts(instrument.segment().equals("BSE_INDEX") ? client.cashMaster("BSE") : client.nseInstruments(),
                        instrument.instrumentKey(), true, today()))
                .stream().filter(contract -> UpstoxOptionChains.active(contract.expiry(), now, null)).toList();
    }

    static List<Contract> parseContracts(JsonNode rows, String underlying, boolean futures, LocalDate today) {
        var contracts = new HashMap<String, Contract>();
        for (var row : rows) {
            if (!underlying.equals(row.path("underlying_key").asText())) continue;
            var key = row.path("instrument_key").asText();
            var label = row.path("trading_symbol").asText();
            var type = row.path("instrument_type").asText();
            var expiry = expiry(row.path("expiry"));
            var strike = positive(row.path("strike_price"));
            var segment = futures && underlying.startsWith("BSE_INDEX|") ? "BSE_FO" : "NSE_FO";
            if (!key.matches(segment + "[|][0-9]+") || label.isBlank() || expiry == null || expiry.isBefore(today)
                    || (futures ? !"FUT".equals(type) : !("CE".equals(type) || "PE".equals(type)) || strike == null)) continue;
            contracts.put(key, new Contract(key, label, type, expiry, strike));
        }
        return contracts.values().stream().sorted(Comparator.comparing(Contract::expiry).thenComparing(Contract::key)).toList();
    }

    private static LocalDate expiry(JsonNode value) {
        if (value.isIntegralNumber()) {
            var timestamp = time(value);
            return timestamp == null ? null : sessionDate(timestamp);
        }
        try {
            return LocalDate.parse(value.asText());
        } catch (java.time.format.DateTimeParseException ignored) {
            return null;
        }
    }

    private Instrument index(String id) {
        return indices.stream().filter(instrument -> instrument.id().equals(id)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    private Instrument nifty(String id) {
        if (!id.equals("nifty-50")) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return index(id);
    }

    private Instrument optionIndex(String id) {
        var instrument = index(id);
        if (!optionUnderlying(instrument)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return instrument;
    }

    private static boolean optionUnderlying(Instrument instrument) {
        return switch (instrument.id()) {
            case "nifty-50" -> instrument.instrumentKey().equals("NSE_INDEX|Nifty 50");
            case "bank-nifty" -> instrument.instrumentKey().equals("NSE_INDEX|Nifty Bank");
            default -> false;
        };
    }

    private static Instrument instrument(String id, String key) {
        return new Instrument(id, key, "INR", false, false, Duration.ofSeconds(90));
    }

    private static BigDecimal percent(BigDecimal last, BigDecimal previous) {
        return last == null || previous == null ? null : last.subtract(previous).movePointRight(2)
                .divide(previous, MathContext.DECIMAL64);
    }

    private static BigDecimal decimal(JsonNode node) {
        return node.isNumber() ? node.decimalValue() : null;
    }

    private static BigDecimal nonnegative(JsonNode node) {
        var number = decimal(node);
        return number != null && number.signum() >= 0 ? number : null;
    }

    private static Instant validTime(Instant time, Instant now) {
        return time != null && !time.isAfter(now.plusSeconds(60)) ? time : null;
    }

    private static Long millis(Instant time) {
        return time == null ? null : time.toEpochMilli();
    }

    private static LocalDate today() {
        return sessionDate(Instant.now());
    }

    <K, V> V provider(Cache<K, V> cache, K key, Duration ttl, V empty, Load<V> load) {
        return cache.read(key, ttl, ttl.multipliedBy(4), empty, () -> {
            if (!client.enabled() || !market.requestsAllowed()) throw new IOException("Upstox unavailable");
            try {
                return load.read();
            } catch (UpstoxClient.ProviderResponse response) {
                if (response.status == 429) market.providerFailure(response);
                throw response;
            }
        });
    }

    static final class Cache<K, V> {
        private final Map<K, Cached<V>> values = new ConcurrentHashMap<>();

        V read(K key, Duration ttl, Duration retention, V empty, Load<V> load) {
            var now = Instant.now();
            values.entrySet().removeIf(entry -> entry.getValue().retryAt().plus(retention).isBefore(now));
            var cached = values.compute(key, (ignored, previous) -> {
                if (previous != null && now.isBefore(previous.retryAt())) return previous;
                try {
                    var value = load.read();
                    var completed = Instant.now();
                    return new Cached<>(value, completed, completed.plus(ttl));
                } catch (IOException failure) {
                    LOG.debug("Index data request unavailable: {}", failure.getClass().getSimpleName());
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                var value = previous != null && previous.fetchedAt().plus(retention).isAfter(now)
                        ? previous : new Cached<>(empty, Instant.EPOCH, now);
                return new Cached<>(value.value(), value.fetchedAt(), now.plusSeconds(20));
            });
            return cached.value();
        }
    }

    private record Cached<V>(V value, Instant fetchedAt, Instant retryAt) {}

    @FunctionalInterface
    interface Load<V> {
        V read() throws IOException, InterruptedException;
    }

    record Index(String id, String label, String group, String exchange, boolean sharedCandles, Insights insights, List<String> tabs) {}
    record Summary(LocalDate session, Long timestamp, BigDecimal open, BigDecimal low, BigDecimal high,
                   BigDecimal yearLow, BigDecimal yearHigh) {}
    record Member(String key, String symbol, String name, String sector) {}
    record MemberPrice(BigDecimal value, BigDecimal changePercent, Long timestamp, LocalDate session, Market marketState,
                       long freshnessMs, boolean streaming) {}
    record Constituent(String symbol, String name, String sector, MemberPrice quote, String stockId, String instrumentKey) {}
    record ConstituentCloses(LocalDate date, Map<String, BigDecimal> closes) {}
    record ConstituentHistory(boolean loading, List<ConstituentCloses> sessions) {}
    record ConstituentMovement(boolean loading, Map<String, BigDecimal> returns) {}
    record Contract(String key, String label, String type, LocalDate expiry, BigDecimal strike) {}
    record FutureQuote(String key, String label, LocalDate expiry, BigDecimal ltp, BigDecimal change,
                       BigDecimal changePercent, BigDecimal oi, Long timestamp, LocalDate session) {}
    record Depth(String key, String label, LocalDate expiry, Long timestamp, List<Level> bids, List<Level> asks) {}
    record Level(BigDecimal price, BigDecimal quantity) {}
}
