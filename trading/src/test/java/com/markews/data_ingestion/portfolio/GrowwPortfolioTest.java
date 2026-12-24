package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static com.markews.data_ingestion.portfolio.PortfolioReadModel.*;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.COVERED;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.NOW;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.UPSTOX;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.holding;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.quote;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.scopeDoc;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.markews.data_ingestion.upstox.UpstoxPortfolioFeed;
import com.mongodb.client.MongoClients;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

class GrowwPortfolioTest {
    private static final Account ACCOUNT = new Account(Broker.GROWW, "primary");
    private static final String TOKEN = "fixture-access-token";
    private static final String TOKEN_PATH = "/v1/token/api/access";
    private static final String HOLDINGS = "/v1/holdings/user";
    private static final String CASH = "/v1/positions/user?segment=CASH";
    private static final String FNO = "/v1/positions/user?segment=FNO";
    private static final String STOCK = """
            {"isin":"INE002A01018","trading_symbol":"RELIANCE","quantity":10,"average_price":80.125,
             "pledge_quantity":2,"demat_locked_quantity":1,"groww_locked_quantity":1.5,"repledge_quantity":0.5,
             "t1_quantity":3,"demat_free_quantity":5,"corporate_action_additional_quantity":1,"active_demat_transfer_quantity":1}
            """;
    private static final String CASH_POSITION = """
            {"exchange":"NSE","trading_symbol":"RELIANCE","symbol_isin":"INE002A01018","product":"CNC",
             "quantity":10,"net_price":83,"realised_pnl":0}
            """;
    private static final String SHORT_POSITION = """
            {"exchange":"NSE","segment":"FNO","trading_symbol":"NIFTY26NOVFUT","product":"NRML",
             "quantity":-75,"net_price":25481.25,"credit_price":25500,"net_carry_forward_price":25400,"realised_pnl":-240}
            """;

    private record Reply(int status, String body, String retryAfter) {}
    private record Request(String path, String method, String authorization, String accept, String version,
            String contentType, String body) {}

    private final JsonMapper json = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private final List<Request> requests = new CopyOnWriteArrayList<>();
    private final Map<String, Reply> replies = new ConcurrentHashMap<>();
    private HttpClient http;
    private HttpServer server;
    private URI base;
    private UpstoxPortfolioFeed upstox;
    private GrowwPortfolio groww;
    private Clock clock;
    private volatile String rejectedToken;

    @BeforeEach
    void start() throws IOException {
        http = HttpClient.newHttpClient();
        upstox = mock(UpstoxPortfolioFeed.class);
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::reply);
        server.start();
        clock = mock(Clock.class);
        when(clock.instant()).thenReturn(NOW);
        base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        groww = new GrowwPortfolio(http, json, upstox, base, clock);
        reply(HOLDINGS, envelope("holdings", STOCK));
        reply(CASH, envelope("positions", CASH_POSITION));
        reply(FNO, envelope("positions", SHORT_POSITION));
    }

    @Test
    void readsIndividualFillsAndSkipsPendingOrders() throws Exception {
        reply("/v1/order/list?segment=CASH&page=0&page_size=100", envelope("order_list",
                """
                {"filled_quantity":0},{"filled_quantity":2,"groww_order_id":"A","trading_symbol":"ABC"}
                """));
        reply("/v1/order/list?segment=FNO&page=0&page_size=100", envelope("order_list", ""));
        reply("/v1/order/trades/A?segment=CASH&page=0&page_size=50", envelope("trade_list",
                """
                {"groww_order_id":"A","groww_trade_id":"T","trade_date_time":"2026-01-01T10:00:00",
                 "trading_symbol":null,"segment":"CASH","product":"CNC","exchange":"NSE",
                 "transaction_type":"SELL","price":12.25,"quantity":2}
                """));
        var fills = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(fills.failure()).isNull();
        assertThat(fills.fills()).containsExactly(new GrowwPortfolio.Execution("T", "A",
                Instant.parse("2026-01-01T04:30:00Z"), "ABC", "NSE", "CASH", "CNC", "SELL", 2, "12.25"));
    }

    @Test
    void skipsAcknowledgedOrdersWithoutCountsAndKeepsReportedFnoFills() throws Exception {
        reply("/v1/order/list?segment=CASH&page=0&page_size=100", envelope("order_list", ""));
        reply("/v1/order/list?segment=FNO&page=0&page_size=100", envelope("order_list",
                """
                {"order_status":"ACKED","quantity":65,"groww_order_id":"A"},
                {"order_status":"ACKED","quantity":65,"filled_quantity":null,"groww_order_id":"B"},
                {"order_status":"ACKED","quantity":65,"filled_quantity":" ","groww_order_id":"C"},
                {"order_status":"ACKED","quantity":130,"filled_quantity":65,"groww_order_id":"D","trading_symbol":"ABC"}
                """));
        String trades = "/v1/order/trades/D?segment=FNO&page=0&page_size=50";
        reply(trades, envelope("trade_list",
                """
                {"groww_order_id":"D","groww_trade_id":"T","trade_date_time":"2026-01-01T10:00:00",
                 "segment":"FNO","product":"NRML","exchange":"NSE","transaction_type":"BUY","price":36.85,"quantity":65}
                """));
        var batch = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(batch.failure()).isNull();
        assertThat(batch.fills()).extracting(GrowwPortfolio.Execution::orderId).containsExactly("D");
        assertThat(requests).extracting(Request::path).filteredOn(path -> path.startsWith("/v1/order/trades/"))
                .containsExactly(trades);
    }

    @Test
    void stillFlagsExecutedOrdersWithoutFillCounts() throws Exception {
        reply("/v1/order/list?segment=CASH&page=0&page_size=100", envelope("order_list", ""));
        reply("/v1/order/list?segment=FNO&page=0&page_size=100", envelope("order_list",
                """
                {"order_status":"EXECUTED","quantity":65,"groww_order_id":"A"}
                """));
        var batch = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(batch.failure()).isEqualTo(SyncFailure.INVALID_RESPONSE);
        assertThat(batch.fills()).isEmpty();
    }

    @Test
    void keepsCompleteOrdersWhenAnotherOrderFailsValidation() throws Exception {
        reply("/v1/order/list?segment=CASH&page=0&page_size=100", envelope("order_list",
                """
                {"filled_quantity":1,"groww_order_id":"bad id"}
                """));
        reply("/v1/order/list?segment=FNO&page=0&page_size=100", envelope("order_list",
                """
                {"filled_quantity":65,"groww_order_id":"B","trading_symbol":"ABC","product":"NRML",
                 "exchange":"NSE","transaction_type":"BUY","segment":"FNO"}
                """));
        reply("/v1/order/trades/B?segment=FNO&page=0&page_size=50", envelope("trade_list",
                """
                {"groww_order_id":"B","groww_trade_id":"T","trade_date_time":"2026-01-01 10:00:00",
                 "product":null,"price":36.85,"quantity":65}
                """));
        var batch = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(batch.failure()).isEqualTo(PortfolioData.SyncFailure.INVALID_RESPONSE);
        assertThat(batch.fills()).containsExactly(new GrowwPortfolio.Execution("T", "B",
                Instant.parse("2026-01-01T04:30:00Z"), "ABC", "NSE", "FNO", "NRML", "BUY", 65, "36.85"));
    }

    @Test
    @org.junit.jupiter.api.extension.ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
    void acceptsNumericTradeIdsAndReportsOnlyInvalidFieldNames(org.springframework.boot.test.system.CapturedOutput log)
            throws Exception {
        reply("/v1/order/list?segment=CASH&page=0&page_size=100", envelope("order_list", ""));
        reply("/v1/order/list?segment=FNO&page=0&page_size=100", envelope("order_list",
                """
                {"filled_quantity":65,"groww_order_id":"B","trading_symbol":"ABC","product":"NRML",
                 "exchange":"NSE","transaction_type":"BUY","segment":"FNO"}
                """));
        String path = "/v1/order/trades/B?segment=FNO&page=0&page_size=50";
        String trade = """
                {"groww_order_id":"B","groww_trade_id":123456789012345678,"trade_date_time":"2026-01-01T10:00:00",
                 "product":" ","price":36.85,"quantity":65}
                """;
        reply(path, envelope("trade_list", trade));
        var batch = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(batch.failure()).isNull();
        assertThat(batch.fills()).extracting(GrowwPortfolio.Execution::id).containsExactly("123456789012345678");

        reply(path, envelope("trade_list", trade.replace("36.85", "\"private-value\"")));
        var invalid = groww.executions("GROWW_ACCESS_TOKEN", manual(TOKEN));
        assertThat(invalid.failure()).isEqualTo(SyncFailure.INVALID_RESPONSE);
        assertThat(invalid.fills()).isEmpty();
        assertThat(log.getAll()).contains("missing or invalid price").doesNotContain("private-value", "123456789012345678");
    }

    @AfterEach
    void stop() {
        server.stop(0);
        http.shutdownNow();
    }

    @Test
    void mapsHoldingsAndPositionsWithExactDecimalsAndSeparateValuation() throws Exception {
        when(upstox.derivative("NSE", "NIFTY26NOVFUT")).thenReturn(json.readTree("""
                {"instrument_key":"NSE_FO|73000","instrument_type":"FUT","underlying_type":"INDEX"}
                """));
        String anotherProduct = SHORT_POSITION.replace("NRML", "MIS").replace("-75", "0");
        String anotherContract = SHORT_POSITION.replace("NIFTY26NOVFUT", "NIFTY26DEC25000PE");
        reply(FNO, envelope("positions", SHORT_POSITION + "," + anotherProduct + "," + anotherContract));
        var holdings = fetch(Scope.EQUITIES);
        var positions = fetch(Scope.POSITIONS);
        assertThat(requests).extracting(Request::path).containsExactly(HOLDINGS, CASH, FNO);
        assertThat(requests).allSatisfy(request -> {
            assertThat(request.method()).isEqualTo("GET");
            assertThat(request.authorization()).isEqualTo("Bearer " + TOKEN);
            assertThat(request.accept()).isEqualTo("application/json");
            assertThat(request.version()).isEqualTo("1.0");
        });
        assertThat(holdings.holdings()).singleElement().satisfies(row -> {
            assertThat(row.instrumentId()).isEqualTo("INE002A01018");
            assertThat(row.quantity()).isEqualByComparingTo("10");
            assertThat(row.cost()).isEqualByComparingTo("80.125");
            assertThat(row.groww().pledge()).isEqualByComparingTo("2");
            assertThat(row.groww().dematLocked()).isEqualByComparingTo("1");
            assertThat(row.groww().growwLocked()).isEqualByComparingTo("1.5");
            assertThat(row.groww().repledge()).isEqualByComparingTo("0.5");
            assertThat(row.groww().dematFree()).isEqualByComparingTo("5");
            assertThat(row.groww().t1()).isEqualByComparingTo("3");
        });
        var docs = List.of(scopeDoc(ACCOUNT, Scope.EQUITIES, holdings), scopeDoc(ACCOUNT, Scope.POSITIONS, positions),
                scopeDoc(UPSTOX, Scope.EQUITIES, Snapshot.holdings(NOW, List.of(holding(Asset.INDIAN_STOCK, "5", null)))));
        var view = calculate(reconcile(docs, List.of()), docs, COVERED, NOW, false,
                instrument -> "NSE_EQ|INE002A01018".equals(instrument) ? quote("100", NOW)
                        : "NSE_FO|73000".equals(instrument) ? quote("25000", NOW) : null);
        assertThat(view.holdings()).filteredOn(row -> row.accountId().equals(ACCOUNT.key())).singleElement().satisfies(row -> {
            assertThat(row.investedValue()).isEqualTo("801.25");
            assertThat(row.value()).isNull();
            assertThat(row.unrealizedPnl()).isNull();
            assertThat(row.freshness()).isEqualTo("MISSING_PRICE");
        });
        assertThat(view.summary().equity()).isEqualTo("500");
        assertThat(view.summary().equityPartial()).isTrue();
        assertThat(view.summary().positionMarketValue()).isEqualTo("1000");
        assertThat(view.summary().exposure()).isEqualTo("1875000");
        assertThat(view.positions()).hasSize(4);
        assertThat(view.positions()).filteredOn(row -> row.id().endsWith(":NRML") && row.contract().endsWith("FUT"))
                .singleElement().satisfies(row -> {
                    assertThat(row.quantity()).isEqualTo("-75");
                    assertThat(row.side()).isEqualTo("Short");
                    assertThat(row.entry()).isEqualTo("25481.25");
                    assertThat(row.groww().realizedPnl()).isEqualTo("-240");
                    assertThat(row.pnl()).isNull();
                });
        assertThat(view.positions()).anySatisfy(row -> assertThat(row.side()).isEqualTo("Flat"));
    }

    @Test
    void acceptsOnlyCompleteSuccessfulEnvelopesIncludingExplicitEmptyArrays() throws Exception {
        reply(HOLDINGS, envelope("holdings", ""));
        reply(CASH, envelope("positions", ""));
        reply(FNO, envelope("positions", ""));
        assertThat(fetch(Scope.EQUITIES).holdings()).isEmpty();
        assertThat(fetch(Scope.POSITIONS).positions()).isEmpty();
        for (String invalid : List.of("garbage", "{\"status\":\"SUCCESS\",\"payload\":{}}",
                "{\"status\":\"SUCCESS\",\"payload\":{\"holdings\":null}}",
                "{\"status\":\"FAILURE\",\"payload\":{\"holdings\":[]}}", envelope("holdings", "{}"))) {
            reply(HOLDINGS, invalid);
            expectFailure(Scope.EQUITIES, SyncFailure.INVALID_RESPONSE);
        }
        reply(FNO, envelope("positions", "42"));
        expectFailure(Scope.POSITIONS, SyncFailure.INVALID_RESPONSE);
    }

    @Test
    void distinguishesRejectedCredentialsAndEntitlementsFromBoundedTransientRetries() throws Exception {
        replies.put(HOLDINGS, new Reply(401, "", null));
        expectFailure(Scope.EQUITIES, SyncFailure.RECONNECT);
        expectFailure(Scope.POSITIONS, SyncFailure.RECONNECT);
        assertThat(requests).hasSize(1);
        replies.put(HOLDINGS, new Reply(403, "", null));
        assertThatExceptionOfType(GrowwPortfolio.Failure.class)
                .isThrownBy(() -> groww.fetch("GROWW_ACCESS_TOKEN", manual("rotated"), Scope.EQUITIES, NOW))
                .satisfies(failure -> assertThat(failure.kind).isEqualTo(SyncFailure.ACCESS));
        replies.put(HOLDINGS, new Reply(503, "", null));
        assertThatExceptionOfType(GrowwPortfolio.Failure.class)
                .isThrownBy(() -> groww.fetch("GROWW_ACCESS_TOKEN", manual("rotated"), Scope.EQUITIES, NOW))
                .satisfies(failure -> assertThat(failure.kind).isEqualTo(SyncFailure.NETWORK));
        assertThat(requests).hasSize(4);
    }

    @Test
    void rateLimitDefersBothEndpointsAndAcceptsAnHttpDate() {
        replies.put(HOLDINGS, new Reply(429, "", "60"));
        var rateLimit = expectFailure(Scope.EQUITIES, SyncFailure.RATE_LIMIT);
        assertThat(rateLimit.retryAt).isEqualTo(NOW.plusSeconds(60));
        assertThat(expectFailure(Scope.POSITIONS, SyncFailure.RATE_LIMIT).retryAt).isEqualTo(rateLimit.retryAt);
        assertThat(requests).hasSize(1);
        assertThat(GrowwPortfolio.retryAfter("Fri, 27 Nov 2026 08:01:30 GMT", NOW)).isEqualTo(NOW.plusSeconds(90));
    }

    @Test
    void exchangesApiKeyOnceAcrossParallelScopesAndRenewsAtExpiry() throws Exception {
        var credentials = new GrowwCredentials(GrowwCredentials.Mode.API_KEY, "fixture-api-key", "fixture-secret");
        String firstToken = "fixture." + "a".repeat(220);
        reply(TOKEN_PATH, """
                {"token":"%s","expiry":"2026-11-27T13:31:00","isActive":true}
                """.formatted(firstToken));
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var holdings = executor.submit(() -> groww.fetch("GROWW_API_KEY", credentials, Scope.EQUITIES, NOW));
            var positions = executor.submit(() -> groww.fetch("GROWW_API_KEY", credentials, Scope.POSITIONS, NOW));
            assertThat(holdings.get(5, TimeUnit.SECONDS).holdings()).hasSize(1);
            assertThat(positions.get(5, TimeUnit.SECONDS).positions()).hasSize(2);
        }
        var exchange = requests.getFirst();
        assertThat(exchange.path()).isEqualTo(TOKEN_PATH);
        assertThat(exchange.method()).isEqualTo("POST");
        assertThat(exchange.authorization()).isEqualTo("Bearer fixture-api-key");
        assertThat(exchange.contentType()).isEqualTo("application/json");
        var body = json.readTree(exchange.body());
        assertThat(body.path("key_type").asText()).isEqualTo("approval");
        assertThat(body.path("timestamp").asText()).isEqualTo(Long.toString(NOW.getEpochSecond()));
        assertThat(body.path("checksum").asText())
                .isEqualTo(PortfolioAccess.fingerprint("fixture-secret" + NOW.getEpochSecond()));
        assertThat(requests.subList(1, 4)).allSatisfy(request ->
                assertThat(request.authorization()).isEqualTo("Bearer " + firstToken));

        when(clock.instant()).thenReturn(NOW.plusSeconds(60));
        reply(TOKEN_PATH, """
                {"token":"second-token","expiry":"2026-11-27T08:05:00Z","isActive":true}
                """);
        groww.fetch("GROWW_API_KEY", credentials, Scope.EQUITIES, NOW.plusSeconds(60));
        assertThat(requests.subList(4, 6)).extracting(Request::authorization)
                .containsExactly("Bearer fixture-api-key", "Bearer second-token");
    }

    @Test
    void exchangesTotpAndRenewsOnceIfGrowwRejectsTheCachedToken() throws Exception {
        when(clock.instant()).thenReturn(Instant.ofEpochSecond(59));
        var credentials = new GrowwCredentials(GrowwCredentials.Mode.TOTP, "fixture-totp-key",
                "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        reply(TOKEN_PATH, "{\"token\":\"first-token\"}");
        groww.fetch("GROWW_TOTP_TOKEN", credentials, Scope.EQUITIES, NOW);
        var exchange = requests.getFirst();
        assertThat(exchange.authorization()).isEqualTo("Bearer fixture-totp-key");
        assertThat(json.readTree(exchange.body())).isEqualTo(json.readTree("""
                {"key_type":"totp","totp":"287082"}
                """));

        rejectedToken = "Bearer first-token";
        reply(TOKEN_PATH, "{\"token\":\"new-token\"}");
        when(clock.instant()).thenReturn(Instant.ofEpochSecond(90));
        assertThat(groww.fetch("GROWW_TOTP_TOKEN", credentials, Scope.POSITIONS, NOW).positions()).hasSize(2);
        assertThat(requests.subList(2, 6)).extracting(Request::authorization).containsExactly(
                "Bearer first-token", "Bearer fixture-totp-key", "Bearer new-token", "Bearer new-token");
    }

    @Test
    void tokenExchangeHonorsRateLimitsForBothScopes() throws Exception {
        var credentials = new GrowwCredentials(GrowwCredentials.Mode.API_KEY, "fixture-api-key", "fixture-secret");
        replies.put(TOKEN_PATH, new Reply(429, "", "60"));
        for (var scope : List.of(Scope.EQUITIES, Scope.POSITIONS)) {
            assertThatExceptionOfType(GrowwPortfolio.Failure.class)
                    .isThrownBy(() -> groww.fetch("GROWW_API_KEY", credentials, scope, NOW))
                    .satisfies(failure -> {
                        assertThat(failure.kind).isEqualTo(SyncFailure.RATE_LIMIT);
                        assertThat(failure.retryAt).isEqualTo(NOW.plusSeconds(60));
                    });
        }
        assertThat(requests).extracting(Request::path).containsExactly(TOKEN_PATH);
        when(clock.instant()).thenReturn(NOW.plusSeconds(60));
        reply(TOKEN_PATH, "{\"token\":\"valid-token\"}");
        assertThat(groww.fetch("GROWW_API_KEY", credentials, Scope.EQUITIES, NOW).holdings()).hasSize(1);
    }

    @Test
    void keyApprovalFailureAllowsTheSameCredentialsToRecoverOnScheduledRefresh() throws Exception {
        var environment = new MockEnvironment().withProperty("OWNER_PIN", "0573")
                .withProperty("GROWW_API_KEY", "fixture-api-key").withProperty("GROWW_API_SECRET", "fixture-secret");
        var access = new PortfolioAccess(json, environment, """
                {"owner":{"pinEnv":"OWNER_PIN","accounts":[
                    {"provider":"GROWW","accountId":"primary","growwAuth":"API_KEY"}
                ]}}
                """, false, "");
        var owner = access.owners().getFirst();
        var store = mock(PortfolioStore.class);
        var providers = mock(PortfolioProviders.class);
        var oauth = mock(IndmoneyOAuth.class);
        when(oauth.status(any(), any())).thenReturn(IndmoneyOAuth.Status.UNAVAILABLE);
        when(providers.enabled(any())).thenReturn(true);
        when(providers.fetchGroww(any(), any(), any(), any())).thenAnswer(call ->
                groww.fetch("GROWW_API_KEY", call.getArgument(1), call.getArgument(2), call.getArgument(3)));
        var service = new PortfolioService(access, store, providers, oauth, mock(IndmoneyUsHoldings.class));

        replies.put(TOKEN_PATH, new Reply(400, "", null));
        assertThat(service.refresh(owner, ACCOUNT.key())).isEqualTo(new PortfolioService.RefreshResult(0, 2, false, 0));
        var authorization = new SyncIssue(SyncFailure.AUTHORIZATION, null, null);
        verify(store, times(2)).publish(eq(owner.id()), eq(ACCOUNT), any(), any(), isNull(), eq(authorization));
        assertThat(requests).extracting(Request::path).containsExactly(TOKEN_PATH);

        var failedScope = new StoredScope("fixture", owner.id(), ACCOUNT, Scope.EQUITIES, null, null, NOW, true, authorization);
        when(store.scopes(owner.id(), ACCOUNT)).thenReturn(List.of(failedScope));
        when(clock.instant()).thenReturn(NOW.plusSeconds(5));
        reply(TOKEN_PATH, "{\"token\":\"approved-token\"}");
        service.scheduledGrowwSync();
        verify(store, times(2)).publish(eq(owner.id()), eq(ACCOUNT), any(), any(), any(Snapshot.class), isNull());
        assertThat(requests).filteredOn(request -> request.path().equals(TOKEN_PATH)).hasSize(2);
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "PORTFOLIO_TEST_MONGODB_URI", matches = ".+")
    void refreshRetainsEachLastGoodDatasetAndBlocksRejectedCredentialsAcrossRestarts() throws Exception {
        groww = new GrowwPortfolio(http, json, upstox, base);
        try (var client = MongoClients.create(System.getenv("PORTFOLIO_TEST_MONGODB_URI"))) {
            var mongo = new MongoTemplate(client, "portfolio_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                String pin = "0573";
                var env = new MockEnvironment().withProperty("GROWW_ACCESS_TOKEN", TOKEN).withProperty("OWNER_PIN", pin);
                String config = """
                        {"owner":{"pinEnv":"OWNER_PIN","accounts":[{"provider":"GROWW","accountId":"primary"}]}}
                        """;
                var access = new PortfolioAccess(json, env, config, false, "");
                var owner = access.authenticate(access.unlock(pin).token());
                var providers = mock(PortfolioProviders.class);
                when(providers.enabled(any())).thenReturn(true);
                when(providers.fetchGroww(any(), any(), any(), any())).thenAnswer(call ->
                        groww.fetch("GROWW_ACCESS_TOKEN", call.getArgument(1), call.getArgument(2), call.getArgument(3)));
                var oauth = mock(IndmoneyOAuth.class);
                when(oauth.status(any(), any())).thenReturn(IndmoneyOAuth.Status.UNAVAILABLE);
                var store = new PortfolioStore(mongo);
                var indmoney = mock(IndmoneyUsHoldings.class);
                var service = new PortfolioService(access, store, providers, oauth, indmoney);
                assertThat(service.refresh(owner, ACCOUNT.key()).succeeded()).isEqualTo(2);
                var good = store.scopes(owner.id(), ACCOUNT);
                assertThat(good).hasSize(2).allSatisfy(scope -> assertThat(scope.snapshot()).isNotNull());
                assertThat(service.dashboard(owner).summary().equity()).isNull();
                assertThat(service.history(owner, "1M")).isEmpty();

                // Quotes can arrive after the account sync. Value the stored holdings immediately.
                when(providers.equityMarks(java.util.Set.of("INE002A01018"))).thenReturn(
                        Map.of("INE002A01018", new UpstoxPortfolioFeed.Mark(quote("100", Instant.now()), null)));
                var valued = service.dashboard(owner).holdings().getFirst();
                assertThat(valued.value()).isEqualTo("1000");
                assertThat(valued.unrealizedPnl()).isEqualTo("198.75");
                assertThat(valued.groww().growwLocked()).isEqualTo("1.5");
                assertThat(service.dashboard(owner).summary().equity()).isEqualTo("1000");
                assertThat(service.dashboard(owner).allocation().value()).isEqualTo("1000");
                assertThat(service.history(owner, "1M")).singleElement().satisfies(point ->
                        assertThat(point.equity()).isEqualTo("1000"));
                assertThat(store.scopes("another-owner", ACCOUNT)).isEmpty();

                reply(FNO, "{\"status\":\"SUCCESS\",\"payload\":{}}");
                reply(HOLDINGS, envelope("holdings", ""));
                assertThat(service.refresh(owner, ACCOUNT.key())).isEqualTo(new PortfolioService.RefreshResult(1, 1, false, 0));
                var partial = service.dashboard(owner);
                assertThat(partial.holdings()).isEmpty();
                assertThat(partial.positions()).hasSize(2);
                assertThat(partial.summary().stale()).isTrue();

                replies.put(HOLDINGS, new Reply(403, "", null));
                reply(CASH, envelope("positions", ""));
                reply(FNO, envelope("positions", ""));
                assertThat(service.refresh(owner, ACCOUNT.key())).isEqualTo(new PortfolioService.RefreshResult(1, 1, false, 0));
                assertThat(service.dashboard(owner).positions()).isEmpty();
                assertThat(store.scopes(owner.id(), ACCOUNT)).filteredOn(scope -> scope.scope() == Scope.EQUITIES)
                        .singleElement().satisfies(scope -> {
                            assertThat(scope.snapshot().holdings()).isEmpty();
                            assertThat(scope.lastAttempt()).isAfter(scope.lastSuccess());
                            assertThat(scope.issue().kind()).isEqualTo(SyncFailure.ACCESS);
                        });

                replies.put(HOLDINGS, new Reply(429, "", "60"));
                assertThat(service.refresh(owner, ACCOUNT.key()).failed()).isPositive();
                int beforeCooldown = requests.size();
                service.scheduledGrowwSync();
                assertThat(requests).hasSize(beforeCooldown);
                // Apply an expired cooldown directly so the credential-rejection flow can run immediately.
                mongo.getCollection("portfolio_scopes").updateMany(new org.bson.Document("issue.kind", "RATE_LIMIT"),
                        new org.bson.Document("$set", new org.bson.Document("issue.retryAt", java.util.Date.from(NOW.minusSeconds(86_400)))));
                // Replace the in-process adapter as well, as a restart would do.
                var restartedAdapter = new GrowwPortfolio(http, json, upstox, base);
                doAnswer(call -> restartedAdapter.fetch("GROWW_ACCESS_TOKEN", call.getArgument(1),
                        call.getArgument(2), call.getArgument(3))).when(providers).fetchGroww(any(), any(), any(), any());
                replies.put(HOLDINGS, new Reply(401, "", null));
                assertThat(service.refresh(owner, ACCOUNT.key()).failed()).isPositive();
                var restarted = new PortfolioService(access, store, providers, oauth, indmoney);
                int before = requests.size();
                restarted.scheduledGrowwSync();
                assertThat(restarted.refresh(owner, ACCOUNT.key()).deferred()).isEqualTo(1);
                assertThat(requests).hasSize(before);
                assertThat(restarted.dashboard(owner).connections()).filteredOn(connection -> connection.provider() == Broker.GROWW)
                        .singleElement().satisfies(connection -> {
                            assertThat(connection.refreshable()).isFalse();
                            assertThat(connection.scopes()).anySatisfy(status ->
                                    assertThat(status.status()).isEqualTo("Reconnect required"));
                        });
                mongo.getCollection("portfolio_scopes").find().forEach(doc -> assertThat(doc.toJson()).doesNotContain(TOKEN));
                env.setProperty("GROWW_ACCESS_TOKEN", "new-fixture-token");
                reply(HOLDINGS, envelope("holdings", STOCK.replace(",\"average_price\":80.125", "")));
                assertThat(restarted.refresh(owner, ACCOUNT.key()).succeeded()).isEqualTo(2);
                assertThat(restarted.dashboard(owner).holdings()).singleElement().satisfies(holding -> {
                    assertThat(holding.value()).isEqualTo("1000");
                    assertThat(holding.investedValue()).isNull();
                    assertThat(holding.unrealizedPnl()).isNull();
                });
            } finally {
                mongo.getDb().drop();
            }
        }
    }

    @Test
    void suppressesOverlappingAccountRefreshes() throws Exception {
        var connection = new PortfolioAccess.Connection(Broker.GROWW, "primary", null, null, null);
        var owner = new PortfolioAccess.Owner("owner", false, List.of(connection));
        var access = mock(PortfolioAccess.class);
        when(access.growwCredentials(connection)).thenReturn(manual(TOKEN));
        when(access.owners()).thenReturn(List.of(owner));
        var store = mock(PortfolioStore.class);
        var oauth = mock(IndmoneyOAuth.class);
        var providers = mock(PortfolioProviders.class);
        when(providers.enabled(connection)).thenReturn(true);
        var started = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        when(providers.fetchGroww(eq(connection), eq(manual(TOKEN)), any(), any())).thenAnswer(call -> {
            started.countDown();
            assertThat(resume.await(5, TimeUnit.SECONDS)).isTrue();
            return call.getArgument(2) == Scope.EQUITIES ? Snapshot.holdings(NOW, List.of()) : Snapshot.positions(NOW, List.of());
        });
        var service = new PortfolioService(access, store, providers, oauth, mock(IndmoneyUsHoldings.class));
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var manual = executor.submit(() -> service.refresh(owner, ACCOUNT.key()));
            try {
                assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(service.refresh(owner, ACCOUNT.key()).inProgress()).isTrue();
                service.scheduledGrowwSync();
            } finally {
                resume.countDown();
            }
            assertThat(manual.get(5, TimeUnit.SECONDS).succeeded()).isEqualTo(2);
        }
        verify(providers, times(2)).fetchGroww(eq(connection), eq(manual(TOKEN)), any(), any());
    }

    private Snapshot fetch(Scope scope) throws Exception {
        var snapshot = groww.fetch("GROWW_ACCESS_TOKEN", manual(TOKEN), scope, NOW);
        snapshot.validate(scope);
        return snapshot;
    }

    private static GrowwCredentials manual(String token) {
        return new GrowwCredentials(GrowwCredentials.Mode.ACCESS_TOKEN, token, "");
    }

    private GrowwPortfolio.Failure expectFailure(Scope scope, SyncFailure kind) {
        var failure = catchThrowableOfType(() -> fetch(scope), GrowwPortfolio.Failure.class);
        assertThat(failure).isNotNull();
        assertThat(failure.kind).isEqualTo(kind);
        return failure;
    }

    private static String envelope(String field, String rows) {
        return "{\"status\":\"SUCCESS\",\"payload\":{\"" + field + "\":[" + rows + "]}}";
    }

    private void reply(String path, String body) {
        replies.put(path, new Reply(200, body, null));
    }

    private void reply(HttpExchange exchange) throws IOException {
        try (exchange) {
            String path = exchange.getRequestURI().toString();
            var headers = exchange.getRequestHeaders();
            String authorization = headers.getFirst("Authorization");
            requests.add(new Request(path, exchange.getRequestMethod(), authorization,
                    headers.getFirst("Accept"), headers.getFirst("X-API-VERSION"), headers.getFirst("Content-Type"),
                    new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            var reply = authorization != null && authorization.equals(rejectedToken)
                    ? new Reply(401, "", null) : replies.getOrDefault(path, new Reply(404, "", null));
            if (reply.retryAfter() != null) exchange.getResponseHeaders().set("Retry-After", reply.retryAfter());
            byte[] body = reply.body().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(reply.status(), body.length);
            exchange.getResponseBody().write(body);
        }
    }
}
