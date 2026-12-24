package com.markews.data_ingestion.upstox;

import java.util.*;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

record ScreenQuery(String universe, List<String> members, String search, List<Filter> filters,
                   List<Sort> sort, Integer page, Integer size, List<String> dimensions) {
    record Sort(String metric, String direction) {}
    record Filter(String metric, String operator, Double min, Double max, Object value) {
        Predicate<Map<String, Object>> compile() {
            var field = field(metric);
            if (operator == null) throw invalid();
            return switch (operator) {
                case "IS_NULL" -> row -> row.get(metric) == null;
                case "IS_NOT_NULL" -> row -> row.get(metric) != null;
                case "BETWEEN" -> {
                    if (!field.numeric() || min == null || max == null || !Double.isFinite(min)
                            || !Double.isFinite(max) || min > max) throw invalid();
                    yield row -> row.get(metric) instanceof Number n && n.doubleValue() >= min && n.doubleValue() <= max;
                }
                case "IN", "NOT_IN" -> {
                    if (!(value instanceof List<?> values) || values.size() > 5000) throw invalid();
                    var set = values.stream().map(v -> scalar(v, field.numeric())).collect(Collectors.toSet());
                    yield row -> row.containsKey(metric) && set.contains(scalar(row.get(metric), field.numeric())) == operator.equals("IN");
                }
                case "EQ", "GT", "GTE", "LT", "LTE" -> {
                    var target = scalar(value, field.numeric());
                    if (!field.numeric() && !operator.equals("EQ")) throw invalid();
                    yield row -> {
                        if (row.get(metric) == null) return false;
                        int c = compare(row.get(metric), target);
                        return switch (operator) {
                            case "GT" -> c > 0;
                            case "GTE" -> c >= 0;
                            case "LT" -> c < 0;
                            case "LTE" -> c <= 0;
                            default -> c == 0;
                        };
                    };
                }
                default -> throw invalid();
            };
        }
    }

    static ResponseStatusException invalid() {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid screener query");
    }

    static ScreenMetrics.Metric field(String key) {
        var field = ScreenMetrics.ALL.get(key);
        if (field == null) throw invalid();
        return field;
    }

    static Object scalar(Object value, boolean numeric) {
        if (numeric && value instanceof Number n && Double.isFinite(n.doubleValue())) return n.doubleValue();
        if (!numeric && value instanceof String text && text.length() <= 200) return text;
        throw invalid();
    }

    static int compare(Object a, Object b) {
        if (a instanceof Number x && b instanceof Number y) return Double.compare(x.doubleValue(), y.doubleValue());
        return a.toString().compareToIgnoreCase(b.toString());
    }

    ScreenQuery {
        universe = universe == null ? "NSE" : universe;
        search = search == null ? "" : search.strip().toLowerCase(Locale.ROOT);
        page = page == null ? 0 : page;
        size = size == null ? 100 : size;
        filters = filters == null ? List.of() : filters;
        sort = sort == null ? List.of() : sort;
        dimensions = dimensions == null ? List.of() : dimensions;
        members = members == null ? List.of() : members;
        if (page < 0 || page > 10000 || size < 1 || size > 10000 || search.length() > 120
                || filters.size() > 100 || sort.size() > 32 || members.size() > 10000 || dimensions.size() > 5)
            throw invalid();
        for (var key : dimensions) field(key);
        for (var item : sort) {
            if (item == null || !("ASC".equals(item.direction) || "DESC".equals(item.direction))) throw invalid();
            field(item.metric);
        }
        for (var filter : filters) if (filter == null) throw invalid();
    }

    List<Map<String, Object>> apply(List<Map<String, Object>> rows, UpstoxIndices indices) {
        var rules = filters.stream().map(Filter::compile).toList();
        var ids = new HashSet<>(members);
        Predicate<Map<String, Object>> in = switch (universe) {
            case "ALL" -> row -> true;
            case "NSE" -> row -> "NSE".equals(row.get("exchange"));
            case "WATCHLIST", "PORTFOLIO" -> row -> ids.contains(row.get("id")) || ids.contains(row.get("isin"));
            default -> {
                if (!indices.screeningIndices().containsKey(universe)) throw invalid();
                var keys = indices.screeningMembers(universe).stream().map(UpstoxIndices.Member::key).collect(Collectors.toSet());
                if (keys.isEmpty()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Roster unavailable");
                yield row -> keys.contains(row.get("exchange") + "_EQ|" + row.get("isin"));
            }
        };
        return rows.stream().filter(in).filter(row -> search.isEmpty() ||
                (row.get("symbol") + " " + row.getOrDefault("company", "")).toLowerCase(Locale.ROOT).contains(search))
                .filter(row -> rules.stream().allMatch(rule -> rule.test(row)))
                .sorted((left, right) -> {
                    for (var order : sort) {
                        var a = left.get(order.metric);
                        var b = right.get(order.metric);
                        if (a == null && b == null) continue;
                        if (a == null || b == null) return a == null ? 1 : -1;
                        int c = compare(a, b);
                        if (c != 0) return order.direction.equals("ASC") ? c : -c;
                    }
                    return compare(left.get("id"), right.get("id"));
                }).toList();
    }
}
