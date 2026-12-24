package com.markews.data_ingestion.alpaca;

import static org.junit.jupiter.api.Assertions.*;
import com.mongodb.reactivestreams.client.MongoClients;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.ReactiveMongoTemplate;
import tools.jackson.databind.json.JsonMapper;

@EnabledIfEnvironmentVariable(named="RUN_ALPACA_SMOKE", matches="true")
class AlpacaSmokeTest {
    @Test void historicalRoundTrip() throws Exception {
        var settings = new Properties();
        try (var input = Files.newInputStream(Path.of(System.getProperty("user.home"),".market-pulse","indmoney.properties"))) {
            settings.load(input);
        }
        var config = new AlpacaProperties();
        var client = new AlpacaClient(config,new SimpleMeterRegistry(),new JsonMapper(),
                settings.getProperty("ALPACA_API_KEY",""),settings.getProperty("ALPACA_API_SECRET",""));
        try (var mongo = MongoClients.create("mongodb://localhost:27017")) {
            var database = "alpaca_smoke_" + UUID.randomUUID().toString().replace("-","");
            var db = new ReactiveMongoTemplate(mongo,database);
            var store = new AlpacaStore(db,new UsMarket(),client);
            var history = new AlpacaHistory(store,client);
            var end = LocalDate.now(UsMarket.NY).atStartOfDay(UsMarket.NY).toInstant();
            var start = end.minus(Duration.ofDays(10));
            try {
                store.ready.toFuture().get(15,TimeUnit.SECONDS);
                for (var symbol : List.of("AAPL","NVDA")) {
                    var series = store.series(symbol,"1D","raw");
                    var job = new AlpacaHistory.Job(series,start,end,0,true);
                    history.execute(job).toFuture().get(45,TimeUnit.SECONDS);
                    var bars = store.read(series,start,end).collectList().toFuture().get(10,TimeUnit.SECONDS);
                    assertFalse(bars.isEmpty());
                    history.execute(job).toFuture().get(45,TimeUnit.SECONDS);
                    assertEquals(bars,store.read(series,start,end).collectList().toFuture().get(10,TimeUnit.SECONDS));
                    assertTrue(client.snapshot(symbol).toFuture().get(30,TimeUnit.SECONDS).has("latestTrade"));
                }
            } finally {
                reactor.core.publisher.Mono.from(mongo.getDatabase(database).drop()).toFuture().get(10,TimeUnit.SECONDS);
            }
        }
    }
}
