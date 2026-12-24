package com.markews.data_ingestion.delta;

import static com.markews.data_ingestion.delta.DeltaMarketData.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class DeltaMarketDataTest {
    private static final Instant EXPIRY = Instant.parse("2026-12-18T12:00:00Z");
    private static final JsonMapper JSON = JsonMapper.shared();

    @Test
    void discoversBothInstrumentTypesAndKeepsAStrikeWithNoOppositeLeg() {
        var client = mock(DeltaClient.class);
        var call = product(42, "C-BTC-64000-181226", CALL, EXPIRY, 64_000d);
        var next = product(43, "P-BTC-64000-251226", PUT, EXPIRY.plusSeconds(604_800), 64_000d);
        var dated = product(31, "BTC-181226", FUTURE, EXPIRY, null);
        var perpetual = product(27, "BTCUSD", PERPETUAL, null, null);
        when(client.products()).thenReturn(List.of(dated, call, next, perpetual));

        var catalog = new DeltaCatalog(client);
        var listing = catalog.listing("BTC", EXPIRY.minusNanos(1));
        assertThat(listing.catalog().expiries()).containsExactly(EXPIRY, next.expiry());
        assertThat(listing.select(new Selection(VENUE, "BTC", "options", EXPIRY, null, null))).containsExactly(call);
        assertThat(listing.select(new Selection(VENUE, "BTC", "futures", null, null, null))).containsExactly(perpetual, dated);
        assertThat(listing.select(new Selection(VENUE, "BTC", "chart", null, 27L, "5m"))).containsExactly(perpetual);
        assertThat(catalog.listing("BTC", EXPIRY).catalog().expiries()).containsExactly(next.expiry());
        assertThat(catalog.listing("ETH", EXPIRY).active()).isEmpty();
    }

    @Test
    void treatsProviderFailureDifferentlyFromAnEmptyCatalog() {
        var client = mock(DeltaClient.class);
        when(client.products()).thenReturn(List.of()).thenThrow(new IllegalStateException("provider response"));
        var catalog = new DeltaCatalog(client);
        var now = Instant.now();
        var empty = catalog.listing("ETH", now).catalog();
        assertThat(empty.expiries()).isEmpty();
        assertThat(empty.stale()).isFalse();
        var cached = catalog.listing("ETH", now.plusSeconds(120)).catalog();
        assertThat(cached.stale()).isTrue();
        assertThat(cached.updatedAt()).isEqualTo(empty.updatedAt());
        assertThatThrownBy(() -> new DeltaCatalog(client).listing("ETH", now))
            .isInstanceOf(IllegalStateException.class).hasMessage("Delta product catalog unavailable");
    }

    @Test
    void normalizesRestAndSocketWithoutOverwritingNewerPricesOrLosingVolume() {
        var call = product(42, "C-BTC-64000-181226", CALL, EXPIRY, 64_000d);
        var rest = DeltaClient.restQuote(JSON.readTree("""
            {"timestamp":1796555759298635,"close":20,"mark_price":"19","spot_price":"64000",
             "size":10,"volume":0.01,"oi_contracts":"100","quotes":{"best_bid":"0","mark_iv":"1.16"},
             "greeks":{"theta":"-1","rho":"2","delta":"0"}}
            """), call);
        var row = JSON.readTree("""
            {"ohlc":[20,22,19,21],"m":"20","q":["22","2","0","1",null],
             "qiv":[null,null,"1.25"],"oi":["0","0.0"],"g":["0","0.1","2","-1","3"]}
            """);
        var live = DeltaClient.socketQuote(row, JSON.readTree("""
            {"ts":1796555763098729,"sp":"64010"}
            """), call);
        var merged = rest.merge(live).merge(rest);
        assertThat(rest.prices().ivPercent()).isCloseTo(116d, within(0.000001));
        assertThat(rest.prices().ask()).isNull();
        assertThat(merged.prices().timestampMicros()).isEqualTo(1796555763098729L);
        assertThat(merged.prices().ivPercent()).isEqualTo(125d);
        assertThat(merged.prices().bid()).isZero();
        assertThat(merged.prices().oiContracts()).isZero();
        assertThat(merged.prices().last()).isEqualTo(21d);
        assertThat(merged.prices().mark()).isEqualTo(20d);
        assertThat(merged.prices().index()).isEqualTo(64_010d);
        assertThat(merged.prices().greeks().rho()).isEqualTo(2d);
        assertThat(merged.prices().greeks().theta()).isEqualTo(-1d);
        assertThat(merged.volume()).isEqualTo(new Volume(1796555759298635L, 10d, 0.01d, "BTC"));
    }

    @Test
    void retainsFundingInPercentagePointsAndDecodesCandleTimes() {
        var perp = product(27, "BTCUSD", PERPETUAL, null, null);
        var rest = DeltaClient.restQuote(JSON.readTree("""
            {"timestamp":1796555759298635,"funding_rate":"0.01","quotes":{"mark_iv":"-0.5"}}
            """), perp);
        var funding = DeltaClient.socketFunding(JSON.readTree("""
            {"ts":1796555763098729,"fr":0,"fi":28800}
            """), perp);
        assertThat(rest.funding().percent()).isEqualTo(0.01);
        assertThat(rest.prices().ivPercent()).isNull();
        assertThat(rest.merge(funding).funding()).isEqualTo(new Funding(1796555763098729L, 0d, 28_800));

        var candle = DeltaClient.socketCandle(JSON.readTree("""
            {"cst":1796555700000000,"ts":1796555764458677,"o":20,"h":20,"l":20,"c":20,"v":0}
            """));
        assertThat(candle.start()).isEqualTo(1796555700000L);
        assertThat(candle.timestampMicros()).isEqualTo(1796555764458677L);
        assertThat(candle.volume()).isZero();
    }

    private static Product product(long id, String symbol, String type, Instant expiry, Double strike) {
        return new Product(id, symbol, "BTC", type, expiry, strike, "USD", 0.5d, 0.001d, "BTC", 28_800, ".DEXBTUSD");
    }
}
