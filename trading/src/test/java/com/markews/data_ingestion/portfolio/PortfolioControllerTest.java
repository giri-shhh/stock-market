package com.markews.data_ingestion.portfolio;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.json.JsonMapper;

class PortfolioControllerTest {
    private static final String BASE = "/api/v1/portfolio";
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String ALICE_PIN = "0724";
    private static final String BOB_PIN = "4641";
    private static final String OWNERS = """
            {"alice":{"pinEnv":"ALICE_PIN"},"bob":{"pinEnv":"BOB_PIN"}}
            """;

    @Test
    void deviceRequiresActiveOwnerCookie() throws Exception {
        var access = new PortfolioAccess(JSON, new MockEnvironment().withProperty("ALICE_PIN", ALICE_PIN)
                .withProperty("BOB_PIN", BOB_PIN), OWNERS, false, "");
        var portfolio = mock(PortfolioService.class);
        var mvc = MockMvcBuilders.standaloneSetup(new DevicePortfolioController(access, portfolio)).build();
        var cookie = new jakarta.servlet.http.Cookie("mp_device", access.unlock(ALICE_PIN).token());
        mvc.perform(get("/api/v1/device/portfolio")).andExpect(status().isUnauthorized());
        var owner = access.authenticate(cookie.getValue());
        when(portfolio.dashboard(owner)).thenReturn(new PortfolioService.Dashboard(null, null, List.of(), List.of(), List.of()));
        mvc.perform(get("/api/v1/device/portfolio").cookie(cookie)).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store")).andExpect(jsonPath("$.validForMs").isNumber());
        mvc.perform(post("/api/v1/device/lock").cookie(cookie)).andExpect(status().isNoContent());
        mvc.perform(get("/api/v1/device/portfolio").cookie(cookie)).andExpect(status().isUnauthorized());
        verify(portfolio).dashboard(owner);
    }

    @Test
    void localPortfolioPresetIncludesBothBrokerAccounts(@TempDir Path home) {
        try (var context = new GenericApplicationContext()) {
            var environment = context.getEnvironment();
            environment.setActiveProfiles("dev", "portfolio-indmoney");
            environment.getPropertySources().addFirst(new MapPropertySource("portfolio-fixture", Map.of(
                    "user.home", home.toString(), "PORTFOLIO_ACCESS_PIN", ALICE_PIN,
                    "INDSTOCKS_TOKEN", "fixture-token", "PORTFOLIO_DEMO", "true")));
            new ConfigDataApplicationContextInitializer().initialize(context);

            var access = new PortfolioAccess(JSON, environment,
                    environment.getRequiredProperty("portfolio.owners-json"),
                    environment.getRequiredProperty("portfolio.demo.enabled", Boolean.class), "");
            var owner = access.authenticate(access.unlock(ALICE_PIN).token());
            assertThat(owner.demo()).isFalse();
            assertThat(owner.id()).isEqualTo("local");
            assertThat(owner.accounts()).extracting(connection -> connection.account().key())
                    .containsExactly("INDMONEY:primary", "GROWW:primary");
            assertThat(access.credential(owner.accounts().getFirst().tokenEnv())).isEqualTo("fixture-token");
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"dev", "dev,portfolio-indmoney"})
    void devProfilesUsePrivateOwnerSettings(String profiles, @TempDir Path home) throws Exception {
        var directory = Files.createDirectories(home.resolve(".market-pulse"));
        Files.writeString(directory.resolve("indmoney.properties"),
                "INDSTOCKS_TOKEN=fixture-token\n"
                        + "PORTFOLIO_ACCESS_PIN=" + ALICE_PIN + "\n"
                        + "GROWW_ACCESS_TOKEN=fixture-groww-token\n"
                        + "portfolio.owners-json={\"local\":{\"pinEnv\":\"PORTFOLIO_ACCESS_PIN\""
                        + ",\"accounts\":[{\"provider\":\"INDMONEY\",\"accountId\":\"private\","
                        + "\"tokenEnv\":\"INDSTOCKS_TOKEN\"}]}}\n");
        try (var context = new GenericApplicationContext()) {
            var environment = context.getEnvironment();
            environment.setActiveProfiles(profiles.split(","));
            environment.getPropertySources().addFirst(new MapPropertySource("portfolio-fixture", Map.of(
                    "user.home", home.toString())));
            new ConfigDataApplicationContextInitializer().initialize(context);

            var access = new PortfolioAccess(JSON, environment,
                    environment.getRequiredProperty("portfolio.owners-json"), false, "");
            var accounts = access.authenticate(access.unlock(ALICE_PIN).token()).accounts();
            assertThat(accounts).extracting(connection -> connection.account().key())
                    .containsExactly("INDMONEY:private", "GROWW:primary");
            assertThat(access.credential(accounts.getFirst().tokenEnv())).isEqualTo("fixture-token");
            assertThat(access.credential(accounts.getLast().tokenEnv())).isEqualTo("fixture-groww-token");
        }
    }

    @Test
    void localGrowwPresetReadsTotpCredentialsFromPrivateProviderSettings(@TempDir Path home) throws Exception {
        var directory = Files.createDirectories(home.resolve(".market-pulse"));
        Files.writeString(directory.resolve("indmoney.properties"), """
                PORTFOLIO_ACCESS_PIN=%s
                GROWW_AUTH_MODE=TOTP
                GROWW_TOTP_TOKEN=fixture-totp-key
                GROWW_TOTP_SECRET=fixture-totp-secret
                """.formatted(ALICE_PIN));
        try (var context = new GenericApplicationContext()) {
            var environment = context.getEnvironment();
            environment.setActiveProfiles("dev", "portfolio-indmoney");
            environment.getPropertySources().addFirst(new MapPropertySource("portfolio-fixture",
                    Map.of("user.home", home.toString())));
            new ConfigDataApplicationContextInitializer().initialize(context);
            var access = new PortfolioAccess(JSON, environment,
                    environment.getRequiredProperty("portfolio.owners-json"), false, "");
            var credentials = access.growwCredentials(access.owners().getFirst().accounts().getLast());
            assertThat(credentials).isEqualTo(new GrowwCredentials(GrowwCredentials.Mode.TOTP,
                    "fixture-totp-key", "fixture-totp-secret"));
            assertThat(credentials.configured()).isTrue();
        }
    }

    @Test
    void portfolioRoutesDeriveTheOwnerFromTheSessionToken() throws Exception {
        var access = access(Clock.systemUTC());
        var portfolio = mock(PortfolioService.class);
        var oauth = mock(IndmoneyOAuth.class);
        var http = MockMvcBuilders.standaloneSetup(new PortfolioController(access, portfolio),
                new PortfolioSessionController(access), new IndmoneyOAuthController(oauth, access)).build();
        String aliceSession = unlock(http, ALICE_PIN);
        String bobSession = unlock(http, BOB_PIN);
        var alice = access.authenticate(aliceSession);
        var bob = access.authenticate(bobSession);
        when(portfolio.history(alice, "3M")).thenReturn(List.of(new PortfolioService.HistoryPoint("2026-11-27", "123.1234", false)));
        when(portfolio.history(bob, "3M")).thenReturn(List.of());
        http.perform(get(BASE + "/history").param("owner", "alice")).andExpect(status().isUnauthorized());
        http.perform(post(BASE + "/refresh").header(PortfolioAccess.PIN_HEADER, ALICE_PIN)).andExpect(status().isUnauthorized());
        http.perform(get(BASE + "/history").header("X-Portfolio-Key", ALICE_PIN)).andExpect(status().isUnauthorized());
        http.perform(post(BASE + "/connections/indmoney/connect").param("account", "INDMONEY:primary")
                .header(PortfolioAccess.PIN_HEADER, ALICE_PIN)).andExpect(status().isUnauthorized());
        http.perform(get(BASE + "/history").header(PortfolioAccess.SESSION_HEADER, bobSession).param("owner", "alice"))
                .andExpect(status().isOk()).andExpect(content().json("[]")).andExpect(header().string("Cache-Control", "no-store"));
        http.perform(get(BASE + "/history").header(PortfolioAccess.SESSION_HEADER, aliceSession))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].equity").value("123.1234"));
        http.perform(post(BASE + "/connections/indmoney/connect").param("account", "INDMONEY:primary")
                .header(PortfolioAccess.SESSION_HEADER, aliceSession)).andExpect(status().isOk());
        verify(oauth).start(alice, "INDMONEY:primary");
        verify(portfolio).history(alice, "3M");
        verify(portfolio).history(bob, "3M");
        verifyNoMoreInteractions(portfolio);
    }

    @Test
    void limitsPinGuessesAcrossClientsWithoutInterruptingAnOpenSession() throws Exception {
        var clock = mock(Clock.class);
        var now = Instant.parse("2026-12-01T00:00:00Z");
        when(clock.instant()).thenReturn(now);
        var access = access(clock);
        var http = MockMvcBuilders.standaloneSetup(new PortfolioSessionController(access)).build();
        String token = unlock(http, ALICE_PIN);
        for (String pin : List.of("ABC1", "724", "12345", "１２３４", " 724")) {
            http.perform(post(BASE + "/unlock").header(PortfolioAccess.PIN_HEADER, pin))
                    .andExpect(status().isUnauthorized());
        }
        http.perform(post(BASE + "/unlock")).andExpect(status().isUnauthorized());
        assertThat(access.authenticate(unlock(http, BOB_PIN)).id()).isEqualTo("bob");
        for (String pin : List.of("0000", "1234", "1111", "5678", "9999")) {
            http.perform(post(BASE + "/unlock").header(PortfolioAccess.PIN_HEADER, pin))
                    .andExpect(status().isUnauthorized());
        }
        http.perform(post(BASE + "/unlock").header(PortfolioAccess.PIN_HEADER, BOB_PIN)
                .with(request -> { request.setRemoteAddr("192.0.2.1"); return request; }))
                .andExpect(status().isTooManyRequests()).andExpect(header().string("Cache-Control", "no-store"));
        assertThat(access.authenticate(token).id()).isEqualTo("alice");
        when(clock.instant()).thenReturn(now.plus(15, ChronoUnit.MINUTES));
        assertThat(access.authenticate(unlock(http, BOB_PIN)).id()).isEqualTo("bob");
    }

    @Test
    void locksOneSessionAndRejectsExpiredSessions() throws Exception {
        var clock = mock(Clock.class);
        var now = Instant.parse("2026-12-01T00:00:00Z");
        when(clock.instant()).thenReturn(now);
        var access = access(clock);
        var portfolio = mock(PortfolioService.class);
        var http = MockMvcBuilders.standaloneSetup(new PortfolioSessionController(access),
                new PortfolioController(access, portfolio)).build();
        String locked = unlock(http, ALICE_PIN);
        String active = unlock(http, ALICE_PIN);
        assertThat(locked).isNotEqualTo(active);

        http.perform(post(BASE + "/lock").header(PortfolioAccess.SESSION_HEADER, locked))
                .andExpect(status().isNoContent()).andExpect(header().string("Cache-Control", "no-store"));
        http.perform(get(BASE + "/history").header(PortfolioAccess.SESSION_HEADER, locked)).andExpect(status().isUnauthorized());
        assertThat(access.authenticate(active).id()).isEqualTo("alice");
        when(clock.instant()).thenReturn(now.plus(8, ChronoUnit.HOURS));
        http.perform(get(BASE + "/history").header(PortfolioAccess.SESSION_HEADER, active)).andExpect(status().isUnauthorized());
        verifyNoInteractions(portfolio);
    }

    private static PortfolioAccess access(Clock clock) {
        var environment = new MockEnvironment().withProperty("ALICE_PIN", ALICE_PIN).withProperty("BOB_PIN", BOB_PIN);
        return new PortfolioAccess(JSON, environment, OWNERS, false, "", clock);
    }

    private static String unlock(MockMvc http, String pin) throws Exception {
        var response = http.perform(post(BASE + "/unlock").header(PortfolioAccess.PIN_HEADER, pin))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.expiresInSeconds").value(28_800)).andReturn().getResponse();
        return JSON.readTree(response.getContentAsString()).get("token").asString();
    }
}
