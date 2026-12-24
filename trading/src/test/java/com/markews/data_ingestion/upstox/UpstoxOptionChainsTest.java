package com.markews.data_ingestion.upstox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.upstox.UpstoxClient.OptionChainResponse;
import com.markews.data_ingestion.upstox.UpstoxOptionChains.PcrStatus;
import com.markews.data_ingestion.upstox.UpstoxWatchlist.Instrument;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class UpstoxOptionChainsTest {
    private static final String NIFTY = "NSE_INDEX|Nifty 50";
    private static final LocalDate EXPIRY = LocalDate.parse("2026-12-01");
    private static final LocalDate NEXT = EXPIRY.plusWeeks(1);
    private static final Instrument INDEX = new Instrument("nifty-50", NIFTY, "points", true, false, Duration.ofSeconds(90));
    private static final Instant OPEN = Instant.parse("2026-12-01T03:45:00Z");
    private static final Instant CLOSE = Instant.parse("2026-12-01T10:00:00Z");

    private final JsonMapper mapper = JsonMapper.builder().build();
    private final AtomicReference<Instant> now = new AtomicReference<>(OPEN);
    private final Clock clock = new Clock() {
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return Clock.fixed(instant(), zone); }
        @Override public Instant instant() { return now.get(); }
    };
    private final UpstoxClient client = mock(UpstoxClient.class);

    @Test
    void aggregatesTheFullChainWithPerSideCoverageAndKeepsUnquotedContracts() {
        var complete = normalize(chain(EXPIRY, 100, 0, -1, null));
        assertThat(complete.pcr().status()).isEqualTo(PcrStatus.COMPLETE);
        assertThat(complete.pcr().ratio()).isZero();
        assertThat(complete.pcr().callTotal()).isEqualByComparingTo("500");
        assertThat(complete.coverage().putsWithOi()).isEqualTo(5);

        var partial = normalize(chain(EXPIRY, 100, 200, 4, null));
        assertThat(partial.pcr().status()).isEqualTo(PcrStatus.PARTIAL);
        assertThat(partial.pcr().ratio()).isEqualByComparingTo("1.6");
        assertThat(partial.coverage().quotedPuts()).isEqualTo(4);
        assertThat(partial.strikes()).hasSize(5);
        assertThat(partial.strikes().getLast().put().key()).isEqualTo("NSE_FO|204");
        assertThat(partial.strikes().getLast().put().oi()).isNull();

        var insufficient = normalize(chain(EXPIRY, 100, 200, -1, null, 3));
        assertThat(insufficient.pcr().status()).isEqualTo(PcrStatus.UNAVAILABLE);
        assertThat(insufficient.pcr().ratio()).isNull();
        assertThat(insufficient.pcr().putTotal()).isEqualByComparingTo("600");
        var zeroCalls = normalize(chain(EXPIRY, 0, 200, -1, null));
        assertThat(zeroCalls.pcr().status()).isEqualTo(PcrStatus.UNAVAILABLE);
        assertThat(zeroCalls.pcr().callTotal()).isZero();
    }

    @Test
    void rollsAtTheExpiringContractCloseAndUsesSpecialSessionTimings() throws Exception {
        var service = service(CLOSE.plusSeconds(900));
        now.set(CLOSE.minusSeconds(1));
        when(client.optionChain(INDEX, EXPIRY)).thenReturn(chain(EXPIRY, 100, 100, -1, null));
        when(client.optionChain(INDEX, NEXT)).thenReturn(chain(NEXT, 100, 200, -1, null));
        assertThat(service.expiries(INDEX)).containsExactly(EXPIRY, NEXT);
        assertThat(service.chain(INDEX, null).expiry()).isEqualTo(EXPIRY);
        now.set(CLOSE);
        assertThat(service.expiries(INDEX)).containsExactly(NEXT);
        assertThat(service.chain(INDEX, null).expiry()).isEqualTo(NEXT);
        assertThatThrownBy(() -> service.chain(INDEX, EXPIRY)).isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("404");

        var special = service(OPEN.plusSeconds(7_200));
        now.set(OPEN.plusSeconds(7_199));
        assertThat(special.expiries(INDEX)).containsExactly(EXPIRY, NEXT);
        now.set(OPEN.plusSeconds(7_200));
        assertThat(special.expiries(INDEX)).containsExactly(NEXT);
    }

    @Test
    void sharesOneProviderFetchAcrossDefaultAndExplicitExpiryRequests() throws Exception {
        var service = service(CLOSE);
        var started = new CountDownLatch(1);
        var finish = new CountDownLatch(1);
        when(client.optionChain(INDEX, EXPIRY)).thenAnswer(ignored -> {
            started.countDown();
            if (!finish.await(5, TimeUnit.SECONDS)) throw new IOException("Timed out waiting to complete test response");
            return chain(EXPIRY, 100, 75, -1, null);
        });
        try (var threads = Executors.newVirtualThreadPerTaskExecutor()) {
            var dashboard = threads.submit(() -> service.chain(INDEX, null));
            assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
            var details = threads.submit(() -> service.chain(INDEX, EXPIRY));
            finish.countDown();
            var snapshot = dashboard.get(5, TimeUnit.SECONDS);
            assertThat(details.get(5, TimeUnit.SECONDS)).isSameAs(snapshot);
            assertThat(snapshot.pcr().ratio()).isEqualByComparingTo("0.75");
            now.set(OPEN.plusSeconds(19));
            assertThat(service.chain(INDEX, EXPIRY)).isSameAs(snapshot);
            verify(client).optionChain(INDEX, EXPIRY);
        }
    }

    @Test
    void exposesFullChainPcrAndCoverageInTheSnapshotResponse() throws Exception {
        var snapshot = normalize(chain(EXPIRY, 100, 200, 4, OPEN));
        var indices = mock(UpstoxIndices.class);
        when(indices.chain("nifty-50", null)).thenReturn(snapshot);
        var mvc = MockMvcBuilders.standaloneSetup(new UpstoxIndexController(indices)).build();
        mvc.perform(get("/api/v1/market/upstox/indices/nifty-50/chain"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.expiry").value(EXPIRY.toString()))
                .andExpect(jsonPath("$.asOf").value(OPEN.toEpochMilli()))
                .andExpect(jsonPath("$.fetchedAt").value(OPEN.toEpochMilli()))
                .andExpect(jsonPath("$.pcr.ratio").value(1.6)).andExpect(jsonPath("$.pcr.status").value("PARTIAL"))
                .andExpect(jsonPath("$.coverage.putsWithOi").value(4)).andExpect(jsonPath("$.strikes[0].call.prevOi").value(95));
    }

    @Test
    void retainsTheLastGoodSnapshotAndHonorsRetryAfterAcrossExpiries() throws Exception {
        var service = service(CLOSE);
        when(client.optionChain(INDEX, EXPIRY)).thenReturn(chain(EXPIRY, 100, 75, -1, null))
                .thenThrow(new UpstoxClient.ProviderResponse(429, 90))
                .thenReturn(chain(EXPIRY, 100, 85, -1, null));
        var original = service.chain(INDEX, EXPIRY);
        now.set(OPEN.plusSeconds(20));
        var stale = service.chain(INDEX, EXPIRY);
        assertThat(stale.stale()).isTrue();
        assertThat(stale.fetchedAt()).isEqualTo(original.fetchedAt());
        assertThat(stale.pcr()).isEqualTo(original.pcr());
        now.set(OPEN.plusSeconds(89));
        assertThat(service.chain(INDEX, EXPIRY)).isEqualTo(stale);
        assertThatThrownBy(() -> service.chain(INDEX, NEXT)).isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("503");
        verify(client, times(2)).optionChain(INDEX, EXPIRY);
        verify(client, times(0)).optionChain(INDEX, NEXT);
        now.set(OPEN.plusSeconds(110));
        var recovered = service.chain(INDEX, EXPIRY);
        assertThat(recovered.stale()).isFalse();
        assertThat(recovered.pcr().ratio()).isEqualByComparingTo("0.85");
    }

    @Test
    void usesMatchingOiCoverageNearFiveMinutesAndIgnoresFailedOrRepeatedProviderObservations() throws Exception {
        var service = service(CLOSE);
        when(client.optionChain(INDEX, EXPIRY)).thenReturn(chain(EXPIRY, 100, 100, 4, OPEN))
                .thenReturn(chain(EXPIRY, 100, 100, 4, OPEN))
                .thenThrow(new IOException("Temporary provider failure"))
                .thenReturn(chain(EXPIRY, 100, 150, 3, OPEN.plusSeconds(300)))
                .thenReturn(chain(EXPIRY, 100, 200, 4, OPEN.plusSeconds(320)))
                .thenReturn(chain(EXPIRY, 100, 200, 4, OPEN.plusSeconds(420)));

        var first = service.chain(INDEX, EXPIRY);
        assertThat(first.asOf()).isEqualTo(OPEN.toEpochMilli());
        now.set(OPEN.plusSeconds(80));
        assertThat(service.chain(INDEX, EXPIRY).fetchedAt()).isEqualTo(first.fetchedAt());
        now.set(OPEN.plusSeconds(120));
        assertThat(service.chain(INDEX, EXPIRY).stale()).isTrue();
        now.set(OPEN.plusSeconds(300));
        assertThat(service.chain(INDEX, EXPIRY).trend()).isNull();
        now.set(OPEN.plusSeconds(321));
        var comparable = service.chain(INDEX, EXPIRY);
        assertThat(comparable.asOf()).isEqualTo(OPEN.plusSeconds(320).toEpochMilli());
        assertThat(comparable.fetchedAt()).isEqualTo(OPEN.plusSeconds(321).toEpochMilli());
        assertThat(comparable.trend().change()).isEqualByComparingTo("0.8");
        assertThat(comparable.trend().points()).hasSize(2);
        now.set(OPEN.plusSeconds(420));
        assertThat(service.chain(INDEX, EXPIRY).trend()).isNull();
    }

    private UpstoxOptionChains service(Instant end) throws Exception {
        when(client.enabled()).thenReturn(true);
        when(client.optionContracts(INDEX)).thenReturn(catalog(EXPIRY, NEXT));
        when(client.exchangeTimings(EXPIRY)).thenReturn(mapper.readTree("""
                [{"exchange":"NFO","start_time":%d,"end_time":%d}]
                """.formatted(OPEN.toEpochMilli(), end.toEpochMilli())));
        var market = new UpstoxMarkets(client, new UpstoxWatchlist(List.of(INDEX), Duration.ofSeconds(60)),
                mock(BitcoinMarketStreamService.class), clock);
        return new UpstoxOptionChains(client, market, clock);
    }

    private UpstoxOptionChains.Chain normalize(OptionChainResponse response) {
        var contracts = UpstoxIndices.parseContracts(catalog(EXPIRY), NIFTY, false, EXPIRY);
        return UpstoxOptionChains.normalize(response, NIFTY, EXPIRY, contracts, now.get()).chain();
    }

    private JsonNode catalog(LocalDate... expiries) {
        var rows = mapper.createArrayNode();
        for (var expiry : expiries) {
            for (int index = 0; index < 5; index++) {
                contract(rows.addObject(), expiry, index, "CE", 100);
                contract(rows.addObject(), expiry, index, "PE", 200);
            }
        }
        return rows;
    }

    private void contract(tools.jackson.databind.node.ObjectNode row, LocalDate expiry, int index, String side, int startKey) {
        row.put("underlying_key", NIFTY).put("expiry", expiry.toString()).put("strike_price", 25800 + index * 50)
                .put("instrument_key", "NSE_FO|" + key(expiry, startKey, index)).put("instrument_type", side)
                .put("trading_symbol", "NIFTY " + side + " " + index);
    }

    private OptionChainResponse chain(LocalDate expiry, int callOi, int putOi, int missing, Instant asOf) {
        return chain(expiry, callOi, putOi, missing, asOf, 5);
    }

    private OptionChainResponse chain(LocalDate expiry, int callOi, int putOi, int missing, Instant asOf, int puts) {
        var rows = mapper.createArrayNode();
        for (int index = 0; index < 5; index++) {
            var row = rows.addObject().put("underlying_key", NIFTY).put("expiry", expiry.toString())
                    .put("strike_price", 25800 + index * 50).put("underlying_spot_price", 25820);
            row.putObject("call_options").put("instrument_key", "NSE_FO|" + key(expiry, 100, index))
                    .putObject("market_data").put("oi", callOi).put("prev_oi", 95);
            if (index != missing && index < puts) {
                row.putObject("put_options").put("instrument_key", "NSE_FO|" + key(expiry, 200, index))
                        .putObject("market_data").put("oi", putOi);
            }
        }
        return new OptionChainResponse(rows, asOf);
    }

    private static int key(LocalDate expiry, int start, int index) {
        return (expiry.equals(NEXT) ? 1000 : 0) + start + index;
    }
}
