package com.markews.data_ingestion.client;

public record CoinDcxMarket(String symbol,
                            String pair,
                            boolean active,
                            String asset,
                            String quoteCurrency,
                            Integer pricePrecision) {
    public CoinDcxMarket(String symbol, String pair, boolean active, String asset, String quoteCurrency) {
        this(symbol, pair, active, asset, quoteCurrency, null);
    }

    public CoinDcxMarket(String symbol, String pair, boolean active) {
        this(symbol, pair, active, null, null);
    }
}
