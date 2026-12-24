package com.markews.data_ingestion.journal;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import com.markews.data_ingestion.marketevents.MarketEventRepository;
import com.markews.data_ingestion.upstox.JournalHistory;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.dao.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;
import java.util.stream.Collectors;

import static com.markews.data_ingestion.journal.JournalMath.*;
import static com.markews.data_ingestion.journal.JournalStore.*;

@Tag(name = "Trade Journal")
@SecurityRequirement(name = "PortfolioSession")
@RestController
@RequestMapping("/api/v1/portfolio/journal")
class JournalController {
    private final PortfolioAccess access;
    private final JournalStore store;
    private final JournalHistory history;
    private final MarketEventRepository events;

    JournalController(PortfolioAccess access, JournalStore store, JournalHistory history, MarketEventRepository events) {
        this.events = events;
        this.access = access;
        this.store = store;
        this.history = history;
    }

    @ModelAttribute("scope")
    Scope scope(@Parameter(hidden = true) @RequestHeader(name=PortfolioAccess.SESSION_HEADER, required=false) String token,
                @Parameter(description = "Authorized broker account or Manual") @RequestParam(defaultValue="Manual") String account, HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        var owner = access.authenticateOwner(token);
        if (!account.equals("Manual") && !access.journalAccounts(token).contains(account))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        return new Scope(owner, account);
    }

    @Operation(summary = "List journal accounts", description = "Returns only scopes available to the current portfolio owner.")
    @ApiResponse(responseCode = "200", description = "Returns only scopes available to the current portfolio owner.")
    @GetMapping("/accounts")
    List<String> accounts(@Parameter(hidden = true) @RequestHeader(PortfolioAccess.SESSION_HEADER) String token) {
        var result = new ArrayList<>(List.of("Manual"));
        result.addAll(access.journalAccounts(token));
        return result;
    }

    record Edit(String key, Map<String,String> fields, Long version) {}
    record Trade(String key, Map<String,String> fields, Long version, Position position, Result result) {}
    record Import(Position position, Map<String,String> fields) {}

    static void check(boolean valid) {
        if (!valid) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid journal fields or execution sequence");
    }

    static void validate(Position p) { validate(p, false); }

    static void validate(Position p, boolean allowReversals) {
        check(p != null && p.symbol() != null && !p.symbol().isBlank() && p.symbol().length() <= 100
                && p.broker() != null && p.broker().matches("[A-Za-z0-9 _.-]{1,60}")
                && p.fills() != null && !p.fills().isEmpty() && p.fills().size() <= 1000);
        for (String key : new String[]{p.key(), p.underlying()})
            check(key == null || key.isEmpty() || key.matches("(NSE|BSE)_(EQ|FO|INDEX)\\|[a-zA-Z0-9 &._-]{1,80}"));
        var ids = new HashSet<String>();
        long balance = 0;
        Instant last = Instant.EPOCH;
        for (var f : p.fills()) {
            check(f != null && f.time() != null && !f.time().isBefore(last) && !f.time().isAfter(Instant.now())
                    && f.id() != null && f.id().matches(allowReversals ? "[A-Za-z0-9_.:-]{1,100}" : "[A-Za-z0-9_.:-]{1,100}(~open)?") && ids.add(f.id())
                    && f.units() != 0 && Math.abs((long) f.units()) <= 1000000 && f.price() != null && f.price().signum() > 0);
            for (var n : new BigDecimal[]{f.price(), f.brokerage(), f.taxes(), f.other()})
                check(n == null || (n.signum() >= 0 && n.scale() >= -10 && n.scale() <= 8 && n.precision() <= 18));
            check(allowReversals || ids.size() == 1 || balance != 0);
            balance += f.units();
            check(allowReversals || balance * Integer.signum(p.fills().getFirst().units()) >= 0);
            last = f.time();
        }
    }

    static BigDecimal level(Map<String,String> fields, String name) {
        var v = fields.get(name);
        if (v == null || v.isBlank()) return null;
        check(v.matches("[0-9]{1,12}(\\.[0-9]{1,8})?"));
        return new BigDecimal(v);
    }

    static void validateFields(Map<String,String> fields) {
        check(fields != null && fields.size() <= 100);
        fields.forEach((k,v) -> check(k.matches("[a-zA-Z0-9_]{1,50}") && v != null && v.length() <= 8000));
        level(fields, "stop");
        level(fields, "target");
        check(fields.getOrDefault("rating", "").matches("[1-5]?"));
    }

    @Operation(summary = "Import journal positions", description = "Validates signed executions in underlying units and skips duplicate positions.")
    @ApiResponse(responseCode = "200", description = "Validates signed executions in underlying units and skips duplicate positions.")
    @PostMapping("/import")
    Map<String,Object> add(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s, @RequestBody List<Import> batch) {
        check(batch != null && !batch.isEmpty() && batch.size() <= 500);
        for (var item : batch) {
            check(item != null);
            validate(item.position, true);
            validateFields(item.fields);
            check(s.account().equals("Manual") || s.account().startsWith(item.position.broker() + ":"));
        }
        var keys = new ArrayList<String>();
        int duplicates = 0;
        for (var item : batch) {
            for (var matched : ExecutionMatcher.split(item.position)) {
                try {
                    keys.add(store.insert(s, matched, item.fields).key());
                } catch (DuplicateKeyException conflict) {
                    duplicates++;
                }
            }
        }
        return Map.of("keys", keys, "duplicates", duplicates);
    }

    static Edit edit(Row row) { return new Edit(row.key(), row.fields(), row.version()); }

    @Operation(summary = "Save journal fields", description = "Updates one versioned reflection, review, strategy or preference record.")
    @ApiResponse(responseCode = "200", description = "Updates one versioned reflection, review, strategy or preference record.")
    @PostMapping("/{action:review|reflection|preferences|strategy}")
    Edit save(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "review, reflection, preferences or strategy") @PathVariable String action, @RequestBody Edit body) {
        validateFields(body.fields);
        check(body.key != null && body.key.matches("[a-zA-Z0-9_-]{1,64}"));
        if (action.equals("review")) check(body.key.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}") && !LocalDate.parse(body.key).isAfter(LocalDate.now(IST)));
        return edit(store.save(s, action.equals("reflection") ? "trade" : action, body.key, body.fields, body.version));
    }

    record AdditionalFill(String key, Long version, Fill fill) {}

    @Operation(summary = "Record an additional execution", description = "Appends one fill to an open position without changing earlier executions.")
    @ApiResponse(responseCode = "200", description = "Updated trade with recalculated realized results.")
    @PostMapping("/execution")
    Trade append(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
                 @RequestBody AdditionalFill input) {
        var row = store.get(s, "trade", input.key());
        if (row == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if (!Objects.equals(input.version(), row.version()))
            throw new OptimisticLockingFailureException("Stale journal version");
        var p = store.position(row);
        var fills = new ArrayList<>(p.fills());
        fills.add(input.fill());
        var next = new Position(p.symbol(), p.key(), p.underlying(), p.expiry(), p.exchange(),
                p.segment(), p.broker(), fills);
        validate(next);
        return trade(store.writePosition(s, next, row.fields(), row), null);
    }

    @ExceptionHandler({OptimisticLockingFailureException.class, DuplicateKeyException.class})
    ProblemDetail conflict() {
        return ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, "Journal changed elsewhere. Reload before saving.");
    }

    Trade trade(Row row, String day) {
        var p = store.position(row);
        return new Trade(row.key(), row.fields(), row.version(), p, calculate(p, level(row.fields(),"stop"), day));
    }

    List<Trade> trades(Scope s, String from, String to, String day) {
        try { check(!LocalDate.parse(from).isAfter(LocalDate.parse(to))); }
        catch (DateTimeException e) { check(false); }
        return store.range(s, "trade", from, to).stream().map(r -> trade(r, day))
                .sorted(Comparator.comparing(t -> t.position.fills().getFirst().time())).toList();
    }

    private Map<String,Map<String,Object>> performance(Scope scope, String from, String to, List<Trade> trades) {
        var days = new TreeMap<String,List<Result>>();
        for (var trade : trades) {
            var p = trade.position();
            p.fills().stream().map(JournalMath::date).distinct()
                    .filter(date -> date.compareTo(from) >= 0 && date.compareTo(to) <= 0)
                    .forEach(date -> days.computeIfAbsent(date, ignored -> new ArrayList<>())
                            .add(from.equals(to) ? trade.result() : calculate(p, level(trade.fields(), "stop"), date)));
        }
        if (scope.account().startsWith("GROWW:"))
            GrowwReview.include(days, store.executions(scope, to), trades, from, to);
        var result = new TreeMap<String,Map<String,Object>>();
        days.forEach((date, rows) -> result.put(date, summary(rows, scope.account().startsWith("GROWW:"))));
        return result;
    }

    @Operation(summary = "Read daily review", description = "Combines realized performance, executions, review and checklist settings for one Indian session.")
    @ApiResponse(responseCode = "200", description = "Combines realized performance, executions, review and checklist settings for one Indian session.")
    @GetMapping("/daily")
    Map<String,Object> daily(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "Indian session date") @RequestParam String date) {
        var rows = trades(s, date, date, date);
        var review = store.get(s, "review", date);
        var prefs = store.get(s, "preferences", "default");
        var day = LocalDate.parse(date);
        return Map.of("holidays",events.nseHolidays(day.minusDays(30),day.plusDays(30)),
                "trades", rows, "summary", performance(s, date, date, rows).getOrDefault(date, summary(List.of())),
                "review", review == null ? new Edit(date, Map.of(), null) : edit(review),
                "preferences", prefs == null ? new Edit("default", Map.of(), null) : edit(prefs));
    }

    @Operation(summary = "Read monthly calendar", description = "Groups realized results and review state by session date.")
    @ApiResponse(responseCode = "200", description = "Groups realized results and review state by session date.")
    @GetMapping("/calendar")
    Map<String,Map<String,Object>> calendar(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "Calendar month in YYYY-MM format") @RequestParam YearMonth month) {
        var from = month.atDay(1).toString();
        var to = month.atEndOfMonth().toString();
        var result = performance(s, from, to, trades(s, from, to, null));
        for (var row : store.range(s,"review",from,to))
            result.computeIfAbsent(row.key(), d -> summary(List.of())).put("reviewed", "true".equals(row.fields().get("reviewed")));
        BigDecimal gross = BigDecimal.ZERO;
        BigDecimal total = BigDecimal.ZERO;
        for (var day : result.values()) {
            total = total == null || day.get("net") == null ? null : total.add((BigDecimal)day.get("net"));
            gross = gross.add((BigDecimal) day.get("gross"));
            day.put("cumulativeGross", gross);
            day.put("cumulative", total);
        }
        return result;
    }

    @Operation(summary = "Search trade log", description = "Filters and pages positions with executions in the inclusive date range.")
    @ApiResponse(responseCode = "200", description = "Filters and pages positions with executions in the inclusive date range.")
    @GetMapping("/trades")
    Map<String,Object> log(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "First session date inclusive") @RequestParam String from,
            @Parameter(description = "Last session date inclusive") @RequestParam String to,
            @Parameter(description = "Zero-based page number") @RequestParam(defaultValue="0") int page,
            @Parameter(description = "Page size from 1 to 500") @RequestParam(defaultValue="50") int size,
            @Parameter(description = "Text to match across journal fields") @RequestParam(defaultValue="") String q,
            @Parameter(description = "Net sign, 1, 0 or -1") @RequestParam(defaultValue="") String outcome,
            @Parameter(description = "Filter on day review status") @RequestParam(defaultValue="") String reviewed,
            @Parameter(description = "Sort by date, net or symbol") @RequestParam(defaultValue="date") String sort,
            @Parameter(description = "Descending order") @RequestParam(defaultValue="true") boolean desc,
            @Parameter(description = "Broker name contains") @RequestParam(defaultValue="") String broker,
            @Parameter(description = "Instrument name contains") @RequestParam(defaultValue="") String symbol,
            @Parameter(description = "Strategy name contains") @RequestParam(defaultValue="") String strategy) {
        check(outcome.matches("(-1|0|1)?"));
        check(page >= 0 && size > 0 && size <= 500);
        var done = store.range(s,"review",from,to).stream().filter(r -> "true".equals(r.fields().get("reviewed")))
                .map(Row::key).collect(Collectors.toSet());
        Comparator<Trade> order = switch (sort) {
            case "symbol" -> Comparator.comparing(t -> t.position.symbol());
            case "net" -> Comparator.comparing(t -> t.result.net(), Comparator.nullsFirst(BigDecimal::compareTo));
            default -> Comparator.comparing(t -> t.position.fills().getLast().time());
        };
        var rows = trades(s,from,to,from.equals(to) ? from : null).stream()
                .filter(t -> contains(t.position.symbol(),symbol) && contains(t.position.broker(),broker)
                        && contains(t.fields.getOrDefault("strategy",""),strategy)
                        && contains(t.position.symbol()+" "+t.position.broker()+" "+t.fields.values(),q))
                .filter(t -> reviewed.isEmpty() || done.contains(t.result.date()) == Boolean.parseBoolean(reviewed))
                .filter(t -> outcome.isEmpty() || t.result.net()!=null && t.result.net().signum()==Integer.parseInt(outcome))
                .sorted((desc ? order.reversed() : order).thenComparing(Trade::key)).toList();
        return Map.of("total", rows.size(), "reviewed",done,"rows",rows.stream().skip((long)page*size).limit(size).toList());
    }

    static boolean contains(String value, String search) {
        return value.toLowerCase(Locale.ROOT).contains(search.toLowerCase(Locale.ROOT));
    }

    @Operation(summary = "Read journal entries", description = "Returns saved strategies or dated review notes.")
    @ApiResponse(responseCode = "200", description = "Returns saved strategies or dated review notes.")
    @GetMapping("/book")
    List<Edit> book(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "Review or strategy record type") @RequestParam String kind,
                    @Parameter(description = "First session date inclusive") @RequestParam String from,
            @Parameter(description = "Last session date inclusive") @RequestParam String to) {
        check(kind.equals("review") || kind.equals("strategy"));
        return store.range(s,kind,kind.equals("strategy") ? null : from,to).stream().map(JournalController::edit).toList();
    }

    @Operation(summary = "Analyze journal", description = "Computes performance and grouped realized results in INR.")
    @ApiResponse(responseCode = "200", description = "Computes performance and grouped realized results in INR.")
    @GetMapping("/analytics")
    Map<String,Object> analytics(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
                                 @Parameter(description = "First session date inclusive") @RequestParam String from,
            @Parameter(description = "Last session date inclusive") @RequestParam String to) {
        return JournalAnalytics.report(trades(s,from,to,null), from, to, store.range(s,"review",from,to));
    }

    @Operation(summary = "Read historical trade candles", description = "Loads one-minute bars for the exact instrument stored with the trade.")
    @ApiResponse(responseCode = "200", description = "Loads one-minute bars for the exact instrument stored with the trade.")
    @GetMapping("/candles")
    List<?> candles(@Parameter(hidden = true) @ModelAttribute(value="scope", binding=false) Scope s,
            @Parameter(description = "Journal trade identifier") @RequestParam String key,
            @Parameter(description = "Indian session date") @RequestParam LocalDate date) {
        var row = store.get(s,"trade",key);
        if (row == null || !row.dates().contains(date.toString())) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var p = store.position(row);
        // Never substitute the underlying or the current owner of a recycled derivative token.
        boolean derivative = p.key() != null && p.key().contains("_FO|");
        boolean option = p.symbol().toUpperCase(Locale.ROOT).matches(".*(?:[0-9 ]CE|[0-9 ]PE)$");
        if ((option && !derivative) || (derivative && (p.expiry() == null || date.isAfter(p.expiry())))) return List.of();
        return history.candles(p.key(),p.underlying(),p.expiry(),date);
    }
}
