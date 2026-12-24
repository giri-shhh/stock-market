package com.markews.data_ingestion.upstox;

import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion;
import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion.Contract;
import com.markews.data_ingestion.marketevents.MarketEventExpiryIngestion.Exchange;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
class UpstoxFuturesCalendarSync {
    private final UpstoxClient client;
    private final MarketEventExpiryIngestion ingestion;
    private final Set<String> tracked;
    private final String cron;

    UpstoxFuturesCalendarSync(UpstoxClient client, MarketEventExpiryIngestion ingestion, UpstoxWatchlist watchlist,
                             @Value("${market-events.upstox-futures-cron}") String cron) {
        this.client = client;
        this.ingestion = ingestion;
        this.tracked = watchlist.watchlist().stream().map(UpstoxWatchlist.Instrument::instrumentKey)
            .collect(Collectors.toUnmodifiableSet());
        this.cron = cron;
    }

    @Scheduled(initialDelay = 0)
    void syncOnStartup() {
        if (!Scheduled.CRON_DISABLED.equals(cron.trim())) sync();
    }

    @Scheduled(cron = "${market-events.upstox-futures-cron}", zone = "Asia/Kolkata")
    void sync() {
        for (var exchange : List.of(Exchange.NSE, Exchange.BSE)) {
            if (tracked.stream().noneMatch(key -> key.startsWith(exchange.name() + "_EQ|")
                    || key.startsWith(exchange.name() + "_INDEX|"))) continue;
            var attempted = Instant.now();
            try {
                ingestion.apply(exchange, contracts(client.instrumentMaster(exchange.name()), exchange, tracked), attempted);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (IOException | RuntimeException e) {
                ingestion.failed(exchange, attempted);
            }
        }
    }

    static List<Contract> contracts(JsonNode master, Exchange exchange, Set<String> tracked) throws IOException {
        if (!master.isArray()) throw new IOException("Invalid Upstox instrument master");
        String segment = exchange.name() + "_FO";
        var contracts = new ArrayList<Contract>();
        for (var row : master) {
            var underlying = row.path("underlying_key").asText();
            if (!tracked.contains(underlying) || !exchange.name().equals(row.path("exchange").asText())
                    || !segment.equals(row.path("segment").asText()) || !"FUT".equals(row.path("instrument_type").asText())) continue;
            var key = row.path("instrument_key").asText();
            var symbol = row.path("trading_symbol").asText();
            var ticker = row.path("underlying_symbol").asText().toUpperCase(Locale.ROOT);
            var expiry = row.path("expiry");
            if (!key.startsWith(segment + "|") || symbol.isBlank() || !expiry.isIntegralNumber()
                    || !expiry.canConvertToLong() || expiry.asLong() <= 0) continue;
            var date = Instant.ofEpochMilli(expiry.asLong()).atZone(UpstoxMarketState.IST).toLocalDate();
            contracts.add(new Contract(key, symbol, ticker.isBlank() ? null : ticker, date, underlying));
        }
        return List.copyOf(contracts);
    }
}
