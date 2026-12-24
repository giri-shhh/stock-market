package com.markews.data_ingestion.upstox;

import java.io.IOException;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Service;
import static com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;

@Service
public class JournalHistory {
    private final UpstoxClient client;
    public JournalHistory(UpstoxClient client) { this.client = client; }

    private Instrument instrument(String key) {
        return new Instrument("journal", key, "INR", true, false, Duration.ofSeconds(90));
    }

    public List<?> candles(String key, String underlying, LocalDate expiry, LocalDate date) {
        if (key == null || key.isBlank()) return List.of();
        boolean expired = expiry != null && expiry.isBefore(LocalDate.now(ZoneId.of("Asia/Kolkata")));
        if (expired && (underlying == null || underlying.isBlank())) return List.of();
        try {
            var bars = client.optionMinutes(instrument(underlying), instrument(key), expiry, date, date, expired);
            if (bars == null) return List.of();
            var result = new TreeMap<Long, UpstoxMarketState.Bar>();
            for (var bar : bars) {
                if (UpstoxMarketState.sessionDate(Instant.ofEpochMilli(bar.start())).equals(date))
                    result.put(bar.start(), bar);
            }
            return List.copyOf(result.values());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return List.of();
        } catch (IOException e) {
            return List.of();
        }
    }
}
