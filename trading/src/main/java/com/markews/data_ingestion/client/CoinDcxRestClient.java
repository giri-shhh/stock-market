package com.markews.data_ingestion.client;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.domain.BitcoinCandle;
import com.markews.data_ingestion.domain.BitcoinQuote;
import com.markews.data_ingestion.domain.BitcoinTrade;
import com.markews.data_ingestion.exception.MarketDataException;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;

@Component
public class CoinDcxRestClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        client = metrics.observe(client, metrics.coinApi);
    }

    public static final Set<String> SPOT_CANDLE_INTERVALS = Set.of("1m", "15m", "1h", "1d");
    private static final Logger log = LoggerFactory.getLogger(CoinDcxRestClient.class);
    private RestClient client;

    public CoinDcxRestClient(RestClient coinDcxHttpClient) {
        this.client = coinDcxHttpClient;
    }

    public List<CoinDcxMarket> markets() {
        JsonNode root = get("/exchange/v1/markets_details", JsonNode.class);
        List<CoinDcxMarket> result = new ArrayList<>();
        if (root != null && root.isArray())
            for (JsonNode n : root) {
                String pair = text(n, "pair", "market_pair", "coindcx_pair");
                String symbol = text(n, "coindcx_name", "symbol", "market");
                String asset = text(n, "target_currency_short_name");
                String quoteCurrency = text(n, "base_currency_short_name");
                if (symbol == null && asset != null && quoteCurrency != null)
                    symbol = asset + quoteCurrency;
                if (pair != null && symbol != null) {
                    int precision = n.path("base_currency_precision").asInt(-1);
                    result.add(new CoinDcxMarket(symbol, pair, active(n), asset, quoteCurrency,
                            precision >= 0 && precision <= 20 ? precision : null));
                }
            }
        if (result.isEmpty()) throw new MarketDataException("CoinDCX markets response contained no usable markets");
        return result;
    }

    public BitcoinQuote ticker(String symbol, String pair) {
        var ticker = spotTicker(symbol, pair);
        if (ticker.timestamp() == null) throw new MarketDataException("CoinDCX ticker has no source timestamp");
        return new BitcoinQuote(symbol, pair, ticker.lastPrice(), ticker.bidPrice(), ticker.askPrice(),
                ticker.high24h(), ticker.low24h(), ticker.volume24h(), ticker.change24h(),
                ticker.timestamp(), ticker.receivedAt(), "REST");
    }

    public record SpotTicker(BigDecimal lastPrice, BigDecimal bidPrice, BigDecimal askPrice,
                             BigDecimal high24h, BigDecimal low24h, BigDecimal volume24h,
                             BigDecimal change24h, Instant timestamp, Instant receivedAt) {
    }

    public SpotTicker spotTicker(String symbol, String pair) {
        var ticker = findTicker(spotTickers(), symbol, pair);
        if (ticker == null) throw new MarketDataException("CoinDCX ticker did not contain " + symbol);
        return ticker;
    }

    public static SpotTicker findTicker(Map<String, SpotTicker> tickers, String symbol, String pair) {
        var ticker = tickers.get(symbol.toUpperCase(Locale.ROOT));
        return ticker != null ? ticker : tickers.get(pair.toUpperCase(Locale.ROOT));
    }

    public Map<String, SpotTicker> spotTickers() {
        JsonNode root = get("/exchange/ticker", JsonNode.class);
        Map<String, SpotTicker> tickers = new HashMap<>();
        Instant received = Instant.now();
        if (root != null && root.isArray()) for (JsonNode n : root) {
            String instrument = text(n, "market", "symbol", "coindcx_name", "pair");
            BigDecimal price = decimal(n, "last_price", "lastPrice", "price");
            if (instrument == null || price == null || price.signum() <= 0) continue;
            tickers.putIfAbsent(instrument.toUpperCase(Locale.ROOT), new SpotTicker(price, decimal(n, "bid", "bid_price"),
                    decimal(n, "ask", "ask_price"), decimal(n, "high", "high_24h"), decimal(n, "low", "low_24h"),
                    decimal(n, "volume", "volume_24h"), decimal(n, "change_24_hour", "change_24h", "change"),
                    sourceTimestamp(n.path("timestamp")), received));
        }
        return tickers;
    }

    public List<BitcoinCandle> candles(String symbol, String pair, String interval, long startTime, long endTime, int limit) {
        if (!SPOT_CANDLE_INTERVALS.contains(interval))
            throw new IllegalArgumentException("CoinDCX spot candles do not support interval " + interval);
        JsonNode root = get("/market_data/candles?pair={pair}&interval={interval}&startTime={start}&endTime={end}&limit={limit}",
                JsonNode.class, pair, interval, startTime, endTime, limit);
        List<BitcoinCandle> result = new ArrayList<>();
        Instant received = Instant.now();
        if (root != null && root.isArray()) for (JsonNode n : root) {
            Instant openTime = instant(n.path("time").isMissingNode() ? n.path("t") : n.path("time"));
            if (openTime == null) continue;
            Instant closeTime = instant(n.path("close_time"));
            if (closeTime == null) closeTime = openTime.plusMillis(intervalMillis(interval) - 1);
            BigDecimal open = decimal(n, "open", "o"), high = decimal(n, "high", "h"), low = decimal(n, "low", "l"), close = decimal(n, "close", "c"), volume = decimal(n, "volume", "v");
            if (open != null && high != null && low != null && close != null && volume != null)
                result.add(new BitcoinCandle(symbol, pair, interval, openTime, closeTime, open, high, low, close, volume,
                        decimal(n, "quote_volume", "q"), !closeTime.isAfter(received)));
        }
        return result;
    }

    public List<BitcoinTrade> trades(String symbol, String pair, int limit) {
        JsonNode root = get("/market_data/trade_history?pair={pair}&limit={limit}", JsonNode.class, pair, limit);
        List<BitcoinTrade> result = new ArrayList<>();
        if (root != null && root.isArray()) for (JsonNode n : root) {
            Instant time = instant(n.path("T").isMissingNode() ? n.path("timestamp") : n.path("T"));
            BigDecimal price = decimal(n, "p", "price"), quantity = decimal(n, "q", "quantity", "qty");
            if (time != null && price != null && quantity != null)
                result.add(new BitcoinTrade(price, quantity, time, bool(n, "m", "maker"), symbol, Instant.now(), text(n, "t", "trade_id", "id")));
        }
        return result;
    }

    private <T> T get(String uri, Class<T> type, Object... vars) {
        try {
            return client.get().uri(uri, vars).retrieve().body(type);
        } catch (RestClientResponseException e) {
            log.warn("CoinDCX REST returned HTTP {}", e.getStatusCode());
            throw new MarketDataException("CoinDCX REST request failed with HTTP " + e.getStatusCode(), e);
        } catch (Exception e) {
            log.warn("CoinDCX REST request failed: {}", e.getMessage());
            throw new MarketDataException("CoinDCX REST request failed", e);
        }
    }

    private static boolean active(JsonNode n) {
        String s = text(n, "status");
        return s == null || !s.equalsIgnoreCase("inactive");
    }

    private static String text(JsonNode n, String... keys) {
        for (String k : keys) if (n.hasNonNull(k)) return n.get(k).asString();
        return null;
    }

    private static BigDecimal decimal(JsonNode n, String... keys) {
        String s = text(n, keys);
        try {
            return s == null ? null : new BigDecimal(s);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Boolean bool(JsonNode n, String... keys) {
        String s = text(n, keys);
        return s == null ? null : Boolean.valueOf(s);
    }

    private static Instant instant(JsonNode n) {
        if (n == null || n.isMissingNode() || n.isNull()) return null;
        try {
            long t = n.isNumber() ? n.asLong() : Long.parseLong(n.asString());
            return Instant.ofEpochMilli(t);
        } catch (Exception e) {
            return null;
        }
    }

    private static long intervalMillis(String interval) {
        return switch (interval) {
            case "1m" -> 60_000;
            case "15m" -> 900_000;
            case "1h" -> 3_600_000;
            case "1d" -> 86_400_000;
            default -> throw new IllegalArgumentException("Unsupported CoinDCX Spot interval: " + interval);
        };
    }

    private static Instant sourceTimestamp(JsonNode n) {
        Instant time = instant(n);
        if (time == null || !time.isAfter(Instant.EPOCH)) return null;
        long value = time.toEpochMilli();
        return value < 100_000_000_000L ? Instant.ofEpochSecond(value) : time;
    }
}
