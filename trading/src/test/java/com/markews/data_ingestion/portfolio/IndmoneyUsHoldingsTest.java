package com.markews.data_ingestion.portfolio;

import static org.assertj.core.api.Assertions.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

class IndmoneyUsHoldingsTest {
    private final JsonMapper json = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private static final Instant NOW = Instant.parse("2026-11-27T09:00:00Z");

    @Test
    void asksOnlyForTheUsAssetScopeAdvertisedByTheProvider() throws Exception {
        var tool = json.readTree("""
                {"inputSchema":{"properties":{"asset_type":{"type":"string","enum":["IND_STOCK","US_STOCK","MF"]}},
                "required":["asset_type"]}}
                """);
        assertThat(IndmoneyUsHoldings.arguments(tool)).isEqualTo(Map.of("asset_type", "US_STOCK"));
        var multiple = json.readTree("""
                {"inputSchema":{"properties":{"asset_types":{"type":"array","items":{"enum":["US_STOCKS","IND_STOCK"]}}}}}
                """);
        assertThat(IndmoneyUsHoldings.arguments(multiple)).isEqualTo(Map.of("asset_types", List.of("US_STOCKS")));
        assertThatThrownBy(() -> IndmoneyUsHoldings.arguments(json.readTree("""
                {"inputSchema":{"properties":{"asset_type":{"enum":["IND_STOCK","MF"]}}}}
                """))).isInstanceOf(java.io.IOException.class);
    }

    @Test
    void mapsFractionalHoldingsAndUsesOnlyFinancialFieldsWithAKnownCurrency() {
        var payload = json.readTree("""
                {"data":{"holdings":[
                  {"symbol":"XYZ","exchange":"NASDAQ","instrument_id":"123","asset_type":"US_STOCK",
                   "quantity":"0.008521239","currency":"USD","unit_price":11.128765,"price_at":"2026-11-27T08:50:00Z",
                   "name":"Example Corp","avg_price":"9.11"},
                  {"ticker":"TEST","units":2.125,"unit_price":8000,"name":"Fixture ETF"}
                ],"totalCount":2}}
                """);
        var rows = IndmoneyUsHoldings.readRows(payload, NOW);
        var first = rows.getFirst();
        assertThat(first.asset()).isEqualTo(PortfolioData.Asset.US_STOCK);
        assertThat(first.instrumentId()).isEqualTo("NASDAQ:XYZ");
        assertThat(first.quantity()).isEqualByComparingTo("0.008521239");
        assertThat(first.price().value()).isEqualByComparingTo("11.128765");
        assertThat(first.price().at()).isEqualTo(Instant.parse("2026-11-27T08:50:00Z"));
        assertThat(first.cost()).isEqualByComparingTo("9.11");
        var second = rows.getLast();
        assertThat(second.instrumentId()).isEqualTo("US:TEST");
        assertThat(second.quantity()).isEqualByComparingTo("2.125");
        assertThat(second.price()).isNull();
    }

    @Test
    void distinguishesEmptyHoldingsFromIncompleteOrOutOfScopeData() {
        assertThat(IndmoneyUsHoldings.readRows(json.readTree("{\"holdings\":[],\"totalCount\":0}"), NOW)).isEmpty();
        for (String payload : List.of("{\"holdings\":[],\"hasMore\":true}",
                "{\"holdings\":[],\"totalCount\":1}", "{\"status\":\"success\"}",
                "{\"holdings\":[{\"symbol\":\"ABC\",\"assetType\":\"IND_STOCK\",\"quantity\":1}]}")) {
            assertThatThrownBy(() -> IndmoneyUsHoldings.readRows(json.readTree(payload), NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
