package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.InetSocketAddress;
import java.net.http.WebSocket;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.bson.Document;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.bind.*;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;
import org.springframework.data.mongodb.core.*;
import org.springframework.data.mongodb.core.index.ReactiveIndexOperations;
import reactor.core.publisher.Mono;
import tools.jackson.databind.json.JsonMapper;

class AlpacaTest {
    final JsonMapper json = new JsonMapper();
    final AlpacaProperties config = new AlpacaProperties();
    final UsMarket market = new UsMarket();
    final AlpacaClient client = new AlpacaClient(config,new SimpleMeterRegistry(),json,"test","test");
    final AlpacaSubscriptions subscriptions = new AlpacaSubscriptions(config);
    HttpServer server;

    @AfterEach void close() { if (server != null) server.stop(0); }

    @Test void propertiesAndMissingKeys() {
        var bound = new Binder(new MapConfigurationPropertySource(Map.of("alpaca.feed","sip",
                "alpaca.websocket.max-symbols","2","alpaca.history.minute-days","8")))
                .bind("alpaca",Bindable.of(AlpacaProperties.class)).get();
        assertEquals(2,bound.getWebsocket().getMaxSymbols());
        assertEquals(8,bound.getHistory().getMinuteDays());
        assertTrue(bound.streamUrl().endsWith("/sip"));
        assertFalse(new AlpacaClient(bound,client.metrics,json,"","").available());
    }

    @Test void calendarAndAggregation() {
        var date = LocalDate.parse("2026-11-26");
        market.calendar(json.readTree("[{\"date\":\"2026-11-27\",\"close\":\"13:00\"}]"),date,date.plusDays(1));
        assertEquals("HOLIDAY",market.session(Instant.parse("2026-11-26T16:00:00Z")));
        assertEquals("AFTER_HOURS",market.session(Instant.parse("2026-11-27T18:00:00Z")));
        assertEquals("CLOSED",market.session(Instant.parse("2026-11-28T16:00:00Z")));
        assertEquals("REGULAR",market.session(Instant.parse("2026-03-09T13:30:00Z")));
        assertEquals("PRE_MARKET",market.session(Instant.parse("2026-03-06T13:30:00Z")));
        var start = Instant.parse("2026-03-09T13:30:00Z");
        var rows = List.of(new Bar(start.minusSeconds(60),8,8,8,8,2,8d,1,true),
                new Bar(start,10,12,9,11,3,10d,2,true),new Bar(start.plusSeconds(60),11,13,10,12,1,12d,1,true));
        var bars = market.aggregate(rows,"4h",false);
        assertEquals(1,bars.size());
        assertEquals(start.toEpochMilli(),bars.getFirst().start());
        assertEquals(10.5,bars.getFirst().vwap());
        assertEquals(4,bars.getFirst().volume());
        assertEquals(3,bars.getFirst().tradeCount());
        assertEquals(2,market.aggregate(rows,"4h",true).size());
    }

    @Test void referencesGraceAndPriority() {
        config.getWebsocket().setMaxSymbols(2);
        var watch = subscriptions.acquire(List.of("AAPL","AMD"),2);
        var first = subscriptions.acquire(List.of("NVDA"),0);
        var second = subscriptions.acquire(List.of("NVDA"),0);
        assertEquals(Set.of("NVDA","AAPL"),subscriptions.desired());
        first.dispose();
        assertTrue(subscriptions.desired().contains("NVDA"));
        second.dispose();
        assertEquals(Set.of("AAPL","AMD"),subscriptions.desired());
        watch.dispose();
        assertEquals(2,subscriptions.desired().size());
    }

    private AlpacaStore store() {
        var db = mock(ReactiveMongoTemplate.class);
        var indexes = mock(ReactiveIndexOperations.class);
        when(db.indexOps(anyString())).thenReturn(indexes);
        when(indexes.createIndex(any())).thenReturn(Mono.just("ready"));
        return new AlpacaStore(db,market,client);
    }

    @Test void socketAuthenticationAndCorrections() {
        var store = store();
        var prices = new AlpacaPrices(client,store,mock(UsInstruments.class),subscriptions);
        var socket = new AlpacaSocket(market,client,prices,subscriptions,mock(AlpacaHistory.class),mock(UsInstruments.class));
        assertEquals("auth",json.readTree(client.authentication()).path("action").asString());
        socket.receive("""
                [{"T":"success","msg":"authenticated"},
                 {"T":"t","S":"AAPL","t":"2026-03-09T13:31:10Z","i":1,"p":12,"s":2},
                 {"T":"t","S":"AAPL","t":"2026-03-09T13:31:10Z","i":1,"p":12,"s":2},
                 {"T":"t","S":"AAPL","t":"2026-03-09T13:30:10Z","i":2,"p":11,"s":4},
                 {"T":"q","S":"AAPL","t":"2026-03-09T13:31:11Z","bp":10,"ap":13,"bs":3,"as":4}]
                """);
        assertEquals("AUTHENTICATED",socket.state);
        var snapshot = prices.view("AAPL",true,"1m",false);
        assertEquals(2,snapshot.candle().volume());
        assertEquals(12,snapshot.price());
        assertEquals(3,snapshot.spread());
        socket.receive("""
                [{"T":"b","S":"AAPL","t":"2026-03-09T13:31:00Z","o":11,"h":13,"l":10,"c":12,"v":24,"n":5},
                 {"T":"u","S":"AAPL","t":"2026-03-09T13:31:00Z","o":11,"h":13,"l":10,"c":13,"v":27,"n":6}]
                """);
        assertNull(prices.view("AAPL",true,"1m",false).candle());
        assertEquals(27,prices.completed("AAPL").getFirst().volume());
        socket.receive("[{\"T\":\"error\",\"code\":407}]");
        assertEquals("RECONNECTING",socket.state);
        socket.receive("[{\"T\":\"error\",\"code\":402}]");
        assertEquals("FAILED",socket.state);
        socket.stop();
    }

    @Test void resubscribesAfterReconnectAndValidatesAcknowledgements() {
        var prices = mock(AlpacaPrices.class);
        var history = mock(AlpacaHistory.class);
        var socket = new AlpacaSocket(market,client,prices,subscriptions,history,mock(UsInstruments.class));
        subscriptions.acquire(List.of("AAPL"),0);
        for (int pass = 0; pass < 2; pass++) {
            var ws = mock(WebSocket.class);
            var listener = socket.new Listener();
            socket.state = "CONNECTING";
            listener.onOpen(ws);
            assertEquals("AUTHENTICATING",socket.state);
            listener.onText(ws,"[{\"T\":\"success\",\"msg\":\"authenticated\"}]",true);
            socket.tick();
            assertEquals("SUBSCRIBING",socket.state);
            listener.onText(ws,"""
                    [{"T":"subscription","trades":["AAPL"],"quotes":["AAPL"],"bars":["AAPL"],
                      "updatedBars":["AAPL"],"dailyBars":["AAPL"],"statuses":["AAPL"]}]
                    """,true);
            assertEquals(Set.of("AAPL"),socket.actual);
            listener.onClose(ws,1006,"");
            assertEquals("RECONNECTING",socket.state);
            assertTrue(socket.actual.isEmpty());
        }
        verify(history).schedule(List.of("AAPL"),1,true,true,"raw");
        socket.stop();
    }

    @Test void emptyWindowCoverageIsIndependentOfBarCount() {
        var store = store();
        var history = new AlpacaHistory(store,client);
        var end = Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        var jobs = history.windows(store.series("AAPL","1m","raw"),end.minus(Duration.ofDays(18)),end,0,false);
        assertTrue(jobs.size() >= 3);
        assertEquals(jobs.getFirst().start(),jobs.get(1).end());
        assertFalse(AlpacaHistory.covered(new Document("status","RUNNING"),jobs.getFirst()));
        assertTrue(AlpacaHistory.covered(new Document("through",Date.from(end)),jobs.getFirst()));
    }

    AtomicInteger serve(int status) throws Exception {
        var calls = new AtomicInteger();
        server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/v2/stocks/bars",exchange -> {
            int index = calls.incrementAndGet();
            boolean last = exchange.getRequestURI().getRawQuery().contains("page_token=next%2B");
            byte[] bytes = (last ? "{\"bars\":{\"NVDA\":[]},\"next_page_token\":null}"
                    : "{\"bars\":{\"AAPL\":[]},\"next_page_token\":\"next+\"}").getBytes();
            exchange.getResponseHeaders().add("Retry-After","1");
            exchange.sendResponseHeaders(index == 1 ? status : 200,bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        config.setDataBaseUrl("http://127.0.0.1:"+server.getAddress().getPort());
        return calls;
    }

    @Test void paginatesAcrossSymbolsAndHonorsRateLimit() throws Exception {
        var calls = serve(429);
        long start = System.nanoTime();
        var results = client.pages(List.of("AAPL","NVDA"),"1Day","raw",Instant.EPOCH,Instant.now())
                .collectList().toFuture().get(10,TimeUnit.SECONDS);
        assertEquals(3,calls.get());
        assertTrue(results.getFirst().has("AAPL"));
        assertTrue(results.getLast().has("NVDA"));
        assertTrue(System.nanoTime()-start >= 1_000_000_000L);
    }

    @ParameterizedTest @ValueSource(ints={401,403})
    void permanentRejection(int status) throws Exception {
        var calls = serve(status);
        assertThrows(ExecutionException.class,() -> client.pages(List.of("AAPL"),"1Day","raw",Instant.EPOCH,Instant.now())
                .collectList().toFuture().get(5,TimeUnit.SECONDS));
        assertFalse(client.available());
        assertEquals(1,calls.get());
    }
}
