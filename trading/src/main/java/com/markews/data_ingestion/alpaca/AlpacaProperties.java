package com.markews.data_ingestion.alpaca;

import java.time.Duration;
import java.util.List;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Getter @Setter
@Component
@ConfigurationProperties("alpaca")
public class AlpacaProperties {
    private boolean enabled = true;
    private String dataBaseUrl = "https://data.alpaca.markets";
    private String accountBaseUrl = "https://paper-api.alpaca.markets";
    private String feed = "iex";
    private String websocketUrl;
    private Duration timeout = Duration.ofSeconds(20);
    private List<String> watchlist = com.markews.data_ingestion.twelvedata.TwelveDataMarkets.US_WATCHLIST;
    private List<String> symbols = List.of("AAPL","MSFT","NVDA","GOOGL","AMZN","META","TSLA","AVGO","AMD","NFLX",
            "MU","TSM","ORCL","PLTR","LITE","CRDO","VRT","ANET","INTC","JPM","V","MA","WMT","COST","SPY","QQQ",
            "DIA","IWM","GLD","SLV");
    private final Websocket websocket = new Websocket();
    private final History history = new History();
    private final Sync sync = new Sync();

    @Getter @Setter
    static class Websocket {
        private int maxSymbols = 30;
        private boolean reconnectEnabled = true;
        private Duration reconnectInitialDelay = Duration.ofSeconds(2);
        private Duration reconnectMaxDelay = Duration.ofSeconds(60);
        private Duration unsubscribeGracePeriod = Duration.ofSeconds(30);
    }

    @Getter @Setter
    static class History {
        private boolean enabled = true;
        private int dailyYears = 10, minuteDays = 90, fiveMinuteDays = 365;
        private int pageSize = 10000, requestsPerMinute = 180, maxConcurrency = 3;
        private String adjustment = "raw";
    }

    @Getter @Setter
    static class Sync {
        private boolean enabled = true, startupEnabled = true, reconciliationEnabled = true;
    }

    String streamUrl() {
        return websocketUrl == null ? "wss://stream.data.alpaca.markets/v2/" + feed : websocketUrl;
    }
}
