package com.markews.data_ingestion.youtube;

import java.util.*;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

@Component
class YoutubeClassifier {
    record Instrument(String id, String instrumentKey, String displayName) {}
    record Labels(Set<String> categories, Set<String> relatedSymbols) {}
    static final List<String> CATEGORIES = List.of("LIVE", "INDIA", "GLOBAL", "STOCKS", "INDICES", "OPTIONS",
            "COMMODITIES", "CRYPTO", "FOREX", "IPO", "EARNINGS", "ECONOMY", "LEARNING");
    private final Map<String, Pattern> categories, symbols;
    private final Pattern financial;
    private final Map<String, Pattern> equities = new HashMap<>();
    private static final Pattern CONTEXT = words(List.of("stock", "stocks", "shares", "earnings", "results", "NSE", "BSE"));

    YoutubeClassifier(YoutubeProperties config, Environment environment) {
        financial = words(config.getFinancialTerms());
        categories = patterns(config.getKeywords());
        symbols = patterns(config.getAliases());
        Binder.get(environment).bind("upstox.watchlist", Bindable.listOf(Instrument.class)).orElse(List.of())
                .stream().filter(i -> i.instrumentKey().startsWith("NSE_EQ|")).forEach(i -> {
                    String symbol = i.id().toUpperCase(Locale.ROOT);
                    equities.put(symbol, words(List.of(symbol)));
                    if (i.displayName() != null && i.displayName().contains(" "))
                        symbols.putIfAbsent(symbol, words(List.of(i.displayName())));
                });
    }

    private static Map<String, Pattern> patterns(Map<String, List<String>> aliases) {
        Map<String, Pattern> map = new HashMap<>();
        aliases.forEach((key, values) -> map.put(key.toUpperCase(Locale.ROOT), words(values)));
        return map;
    }

    private static Pattern words(List<String> aliases) {
        String choices = aliases.stream().filter(s -> !s.isBlank()).map(Pattern::quote).collect(Collectors.joining("|"));
        if (choices.isEmpty()) return Pattern.compile("(?!)");
        return Pattern.compile("(?iu)(?<![\\p{L}\\p{M}\\p{N}])(?:" + choices + ")(?![\\p{L}\\p{M}\\p{N}])");
    }

    boolean relevant(String title, Collection<String> source) {
        return source.contains("LEARNING") || source.contains("CRYPTO") || financial.matcher(title).find()
                || symbols.values().stream().anyMatch(pattern -> pattern.matcher(title).find())
                || categories.entrySet().stream().anyMatch(entry -> !entry.getKey().equals("INDIA")
                    && !entry.getKey().equals("LEARNING") && entry.getValue().matcher(title).find());
    }

    Labels classify(String title, String description, Collection<String> source, boolean live) {
        String text = title + "\n" + Objects.toString(description, "").split("\\n\\s*\\n", 2)[0].replaceAll("https?://\\S+", "");
        var topics = new TreeSet<>(source);
        var matches = new TreeSet<String>();
        if (live) topics.add("LIVE");
        categories.forEach((key, pattern) -> { if (pattern.matcher(text).find()) topics.add(key); });
        symbols.forEach((key, pattern) -> { if (pattern.matcher(text).find()) matches.add(key); });
        if (CONTEXT.matcher(text).find())
            equities.forEach((key, pattern) -> { if (pattern.matcher(text).find()) matches.add(key); });
        if (matches.stream().anyMatch(equities::containsKey)) topics.add("STOCKS");
        return new Labels(topics, matches);
    }
}
