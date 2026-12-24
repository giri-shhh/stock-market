package com.markews.data_ingestion.upstox;

import static org.junit.jupiter.api.Assertions.*;

import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;
import com.markews.data_ingestion.persistence.WhatsAppMessageRepository;
import com.markews.data_ingestion.service.MarketDataInitializer;
import com.markews.data_ingestion.service.SpotMarketService;
import com.mongodb.client.MongoClient;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "server.address=127.0.0.1", "coindcx.history.persistence-enabled=false", "eia.brent.sync-enabled=false",
        "device.market.instruments.silver.decimal-places=2", "device.market.instruments.nifty50.stale-after=15s",
        "market-events.bls.cron=-", "market-events.upstox-futures-cron=-", "marketaux.enabled=false",
        "mutual-funds.sync-enabled=false", "newsdata.enabled=false", "youtube.enabled=false",
        "spring.autoconfigure.exclude=org.springframework.boot.data.mongodb.autoconfigure.DataMongoAutoConfiguration",
        "twelve-data.api-key=", "upstox.analytics-token=", "upstox.commodities.brent.enabled=false",
        "portfolio.owners-json={\"clockTest\":{\"pinEnv\":\"TEST_DEVICE_PIN\"}}", "TEST_DEVICE_PIN=0135"
})
@MockitoBean(types = {MongoClient.class, MongoTemplate.class, MarketNewsRepository.class,
        WhatsAppMessageRepository.class, MarketDataInitializer.class, SpotMarketService.class})
class DeviceMarketHttpTest {
    @LocalServerPort int port;

    HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1/device/" + path));
    }

    @Test
    @Timeout(value = 15, unit = TimeUnit.SECONDS)
    void protectsRestAndSseAndReturnsOnlyRequestedSymbolsWithoutCredentials() throws Exception {
        var json = JsonMapper.builder().build();
        try (var client = HttpClient.newHttpClient()) {
            for (var path : new String[]{"snapshot", "history", "stream"}) {
                var denied = client.send(request("market/" + path).build(), HttpResponse.BodyHandlers.ofString());
                assertEquals(401, denied.statusCode());
            }
            var unlocked = client.send(request("unlock").POST(HttpRequest.BodyPublishers.noBody())
                    .header("X-Portfolio-Pin", "0135").build(), HttpResponse.BodyHandlers.ofString());
            assertEquals(204, unlocked.statusCode());
            var header = unlocked.headers().firstValue("set-cookie").orElseThrow();
            assertTrue(header.contains("HttpOnly") && header.contains("SameSite=Strict"));
            var cookie = header.split(";")[0];
            for (var path : new String[]{"snapshot?symbols=GOLDM", "history?points=151", "stream?symbols=NIFTY50,NIFTY50"}) {
                var invalid = client.send(request("market/" + path).header("Cookie", cookie).build(), HttpResponse.BodyHandlers.ofString());
                assertEquals(400, invalid.statusCode());
            }
            for (var path : new String[]{"snapshot", "history"}) {
                var result = client.send(request("market/" + path + "?symbols=SILVER,NIFTY50")
                        .header("Cookie", cookie).build(), HttpResponse.BodyHandlers.ofString());
                assertEquals(200, result.statusCode());
                var rows = json.readTree(result.body()).path("instruments");
                assertEquals(2, rows.size());
                assertEquals("NIFTY50", rows.get(0).path("symbol").asString());
                assertEquals("SILVER", rows.get(1).path("symbol").asString());
                if ("snapshot".equals(path)) {
                    assertEquals(15000, rows.get(0).path("staleAfterMs").asLong());
                    assertEquals(2, rows.get(1).path("decimalPlaces").asInt());
                }
            }
            var response = client.send(request("market/stream").header("Cookie", cookie).build(),
                    HttpResponse.BodyHandlers.ofLines());
            assertEquals(200, response.statusCode());
            try (var lines = response.body()) {
                var data = lines.filter(line -> line.startsWith("data:")).findFirst().orElseThrow();
                var frame = json.readTree(data.substring(5));
                assertEquals("DISABLED", frame.path("providerStatus").asString());
                assertEquals(4, frame.path("instruments").size());
                assertEquals("UNAVAILABLE", frame.at("/instruments/0/dataStatus").asString());
                assertFalse(frame.path("epoch").asString().isBlank());
            }
        }
    }
}
