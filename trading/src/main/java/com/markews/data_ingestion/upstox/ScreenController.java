package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.portfolio.PortfolioAccess;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.data.annotation.Id;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@Tag(name = "Stock screener", description = "NSE equity screening and owner-specific configurations.")
@RequestMapping("/api/v1/screener")
class ScreenController {
    private final ScreenSnapshots snapshots;
    private final UpstoxIndices indices;
    private final PortfolioAccess access;
    private final MongoTemplate db;

    ScreenController(ScreenSnapshots snapshots, UpstoxIndices indices, PortfolioAccess access, MongoTemplate db) {
        this.snapshots = snapshots;
        this.indices = indices;
        this.access = access;
        this.db = db;
    }

    @ExceptionHandler(org.springframework.dao.DuplicateKeyException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    Map<String, String> duplicateName() {
        return Map.of("error", "That screen name already exists");
    }

    @Operation(summary = "List stock universes", description = "Discover NSE rosters and client supplied watchlist and holdings scopes.")
    @ApiResponse(responseCode = "200", description = "Universe identifiers and labels")
    @GetMapping("/universes")
    Map<String, String> universes() {
        var result = new LinkedHashMap<String, String>();
        result.put("NSE", "NSE All Stocks");
        result.put("ALL", "All exchanges");
        result.putAll(indices.screeningIndices());
        result.put("WATCHLIST", "My watchlist");
        result.put("PORTFOLIO", "Portfolio holdings");
        return result;
    }

    @Operation(summary = "List screening metrics", description = "Read the filter whitelist and numeric types. Availability depends on current coverage.")
    @ApiResponse(responseCode = "200", description = "Metric definitions")
    @GetMapping("/metrics")
    Collection<ScreenMetrics.Metric> metrics() { return ScreenMetrics.ALL.values(); }

    @io.swagger.v3.oas.annotations.media.Schema(name = "StockMetricRange")
    record Range(Double min, Double max, Set<String> options) {}
    @io.swagger.v3.oas.annotations.media.Schema(name = "StockScreenPage")
    record Page(List<Map<String, Object>> rows, int total, boolean loading, Map<String, Range> ranges) {}

    private List<Map<String, Object>> lastRows;
    private Map<String, Range> lastRanges;
    private synchronized Map<String, Range> ranges(List<Map<String, Object>> rows) {
        if (lastRows == rows) return lastRanges;
        var numbers = new HashMap<String, DoubleSummaryStatistics>();
        var choices = new HashMap<String, Set<String>>();
        rows.forEach(row -> row.forEach((key, value) -> {
            if (!ScreenMetrics.ALL.containsKey(key)) return;
            if (value instanceof Number n) numbers.computeIfAbsent(key, ignored -> new DoubleSummaryStatistics()).accept(n.doubleValue());
            else if (!key.equals("symbol") && !key.equals("company"))
                choices.computeIfAbsent(key, ignored -> new TreeSet<>()).add(value.toString());
        }));
        var result = new HashMap<String, Range>();
        numbers.forEach((k, v) -> result.put(k, new Range(v.getMin(), v.getMax(), null)));
        choices.forEach((k, v) -> result.put(k, new Range(null, null, v)));
        lastRows = rows;
        return lastRanges = result;
    }

    @Operation(summary = "Search equities", description = "Combine whitelisted filters with AND, apply ordered sorts with missing values last and return a zero-based page.")
    @ApiResponse(responseCode = "200", description = "Rows with full match count and available bounds")
    @PostMapping("/search")
    Page search(@RequestBody ScreenQuery query) {
        var all = snapshots.snapshot();
        var rows = query.apply(all, indices);
        int from = Math.min(rows.size(), query.page() * query.size());
        return new Page(rows.subList(from, Math.min(rows.size(), from + query.size())), rows.size(), all.isEmpty(), ranges(all));
    }

    @Operation(summary = "Plot equities", description = "Project the entire matching universe onto up to five screening metrics.")
    @ApiResponse(responseCode = "200", description = "Unpaginated stock coordinates and tooltip fields")
    @PostMapping("/visualization")
    List<Map<String, Object>> plot(@RequestBody ScreenQuery query) {
        var keys = new HashSet<>(List.of("id", "symbol", "company", "price", "marketCap", "changePct"));
        keys.addAll(query.dimensions().isEmpty() ? List.of("pe", "roce", "revenue") : query.dimensions());
        return query.apply(snapshots.snapshot(), indices).stream().map(row -> row.entrySet().stream()
                .filter(e -> keys.contains(e.getKey())).collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue))).toList();
    }

    @Operation(summary = "Get stock insight", description = "Read the latest snapshot by listing identifier.")
    @ApiResponse(responseCode = "200", description = "Stock metrics and available sector percentiles")
    @GetMapping("/stocks/{id}")
    Map<String, Object> stock(@Parameter(description = "Resource identifier") @PathVariable String id) {
        return snapshots.snapshot().stream().filter(row -> id.equals(row.get("id"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    @Operation(summary = "Export equities", description = "Download all matching listings in the requested sort order. Market cap is in crore INR.")
    @ApiResponse(responseCode = "200", description = "UTF-8 CSV with a header row")
    @PostMapping(value = "/export", produces = "text/csv;charset=UTF-8")
    String export(@RequestBody ScreenQuery query) {
        var fields = new LinkedHashSet<>(List.of("symbol", "company", "sector", "exchange"));
        fields.addAll(ScreenMetrics.ALL.keySet());
        var csv = new StringBuilder("\uFEFF").append(String.join(",", fields)).append("\r\n");
        for (var row : query.apply(snapshots.snapshot(), indices)) {
            csv.append(fields.stream().map(k -> cell(row.get(k))).collect(Collectors.joining(","))).append("\r\n");
        }
        return csv.toString();
    }

    private static String cell(Object value) {
        if (value == null) return "";
        if (value instanceof Number) return value.toString();
        var text = value.toString().replace("\"", "\"\"");
        return "\"" + (text.stripLeading().matches("(?s)^[=+@-].*") ? "'" : "") + text + "\"";
    }

    private static final String SAVED = "stock_screener_saved";
    record Saved(@Id String id, String owner, String name, String configuration) {}
    record Screen(String id, String name, String configuration) {}
    private volatile boolean indexed;

    private String owner(String token) {
        var owner = access.authenticateOwner(token);
        if (!indexed) {
            db.indexOps(SAVED).createIndex(new Index().on("owner", Sort.Direction.ASC).on("name", Sort.Direction.ASC).unique());
            indexed = true;
        }
        return owner;
    }

    @Operation(summary = "List saved screens", description = "List configurations for this authenticated owner.")
    @ApiResponse(responseCode = "200", description = "Private screen configurations")
    @SecurityRequirement(name = "PortfolioSession")
    @GetMapping("/saved")
    ResponseEntity<List<Screen>> saved(@Parameter(hidden = true) @RequestHeader(value = PortfolioAccess.SESSION_HEADER, required = false) String token) {
        var query = Query.query(Criteria.where("owner").is(owner(token)));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(db.find(query, Saved.class, SAVED).stream()
                .map(s -> new Screen(s.id(), s.name(), s.configuration())).toList());
    }

    @Operation(summary = "Save screen", description = "Store a named UI configuration for the authenticated owner.")
    @ApiResponse(responseCode = "200", description = "Created configuration with generated ID")
    @SecurityRequirement(name = "PortfolioSession")
    @PostMapping("/saved")
    Screen save(@Parameter(hidden = true) @RequestHeader(value = PortfolioAccess.SESSION_HEADER, required = false) String token, @RequestBody Screen input) {
        var owner = owner(token);
        validate(input);
        var screen = new Saved(UUID.randomUUID().toString(), owner, input.name().strip(), input.configuration());
        db.insert(screen, SAVED);
        return new Screen(screen.id(), screen.name(), screen.configuration());
    }

    private void validate(Screen input) {
        if (input.name() == null || input.name().isBlank() || input.name().length() > 80 ||
                input.configuration() == null || input.configuration().length() > 64000) throw ScreenQuery.invalid();
    }

    private Query owned(String token, String id) {
        return Query.query(Criteria.where("owner").is(owner(token)).and("_id").is(id));
    }

    @Operation(summary = "Update screen", description = "Replace a configuration owned by the authenticated user.")
    @ApiResponse(responseCode = "200", description = "Updated configuration")
    @SecurityRequirement(name = "PortfolioSession")
    @PutMapping("/saved/{id}")
    Screen update(@Parameter(hidden = true) @RequestHeader(value = PortfolioAccess.SESSION_HEADER, required = false) String token,
                  @Parameter(description = "Resource identifier") @PathVariable String id, @RequestBody Screen input) {
        validate(input);
        var update = new Update().set("name", input.name().strip()).set("configuration", input.configuration());
        if (db.updateFirst(owned(token, id), update, SAVED).getMatchedCount() == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return new Screen(id, input.name().strip(), input.configuration());
    }

    @Operation(summary = "Delete screen", description = "Remove a configuration owned by the authenticated user.")
    @ApiResponse(responseCode = "204", description = "Screen removed")
    @SecurityRequirement(name = "PortfolioSession")
    @DeleteMapping("/saved/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@Parameter(hidden = true) @RequestHeader(value = PortfolioAccess.SESSION_HEADER, required = false) String token, @Parameter(description = "Resource identifier") @PathVariable String id) {
        if (db.remove(owned(token, id), SAVED).getDeletedCount() == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
    }
}
