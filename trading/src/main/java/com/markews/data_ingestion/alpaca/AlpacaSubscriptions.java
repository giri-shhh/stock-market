package com.markews.data_ingestion.alpaca;

import java.time.*;
import java.util.*;
import org.springframework.stereotype.Component;
import reactor.core.Disposable;

@Component
class AlpacaSubscriptions {
    private final AlpacaProperties config;
    private final Map<String,int[]> consumers = new LinkedHashMap<>();
    private final Map<String,Instant> grace = new LinkedHashMap<>();

    AlpacaSubscriptions(AlpacaProperties config) { this.config = config; }

    synchronized Disposable acquire(Collection<String> symbols, int priority) {
        if (consumers.size()+symbols.size() > 2048) throw new IllegalStateException("Subscription capacity reached");
        for (var s : symbols) {
            consumers.computeIfAbsent(s,k -> new int[4])[priority]++;
            grace.remove(s);
        }
        return () -> release(symbols,priority);
    }

    private synchronized void release(Collection<String> symbols, int priority) {
        for (var s : symbols) {
            var counts = consumers.get(s);
            if (counts == null || counts[priority] == 0) continue;
            counts[priority]--;
            if (Arrays.stream(counts).sum() == 0) {
                consumers.remove(s);
                if (grace.size() >= 512) grace.remove(grace.keySet().iterator().next());
                grace.put(s,Instant.now().plus(config.getWebsocket().getUnsubscribeGracePeriod()));
            }
        }
    }

    synchronized List<String> active() { return List.copyOf(consumers.keySet()); }

    synchronized Set<String> desired() {
        grace.values().removeIf(time -> time.isBefore(Instant.now()));
        var ordered = new LinkedHashSet<String>();
        for (int i=0;i<4;i++) {
            int priority = i;
            consumers.forEach((symbol,counts) -> { if (counts[priority] > 0) ordered.add(symbol); });
        }
        ordered.addAll(grace.keySet());
        return new LinkedHashSet<>(ordered.stream().limit(Math.max(0,config.getWebsocket().getMaxSymbols())).toList());
    }
}
