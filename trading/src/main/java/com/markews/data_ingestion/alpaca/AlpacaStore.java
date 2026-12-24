package com.markews.data_ingestion.alpaca;

import static com.markews.data_ingestion.alpaca.UsMarket.*;
import static org.springframework.data.mongodb.core.query.Criteria.where;
import static org.springframework.data.mongodb.core.query.Query.query;

import java.time.*;
import java.util.*;
import org.bson.Document;
import org.springframework.data.domain.Sort.Direction;
import org.springframework.data.mongodb.core.*;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.*;
import org.springframework.stereotype.Component;
import reactor.core.publisher.*;

@Component
class AlpacaStore {
    static final String BARS = "us_stock_candles", SYNC = "us_stock_sync", ASSETS = "us_stock_instruments";
    final ReactiveMongoTemplate db;
    final UsMarket market;
    final AlpacaClient client;
    final Mono<Void> ready;

    record Series(String symbol, String feed, String timeframe, String adjustment) {
        String id() { return "US:" + symbol + ":ALPACA:" + feed + ":" + timeframe + ":" + adjustment; }
        Criteria criteria() {
            return where("instrumentId").is("US:" + symbol).and("provider").is("ALPACA")
                    .and("feed").is(feed).and("timeframe").is(timeframe).and("adjustment").is(adjustment);
        }
    }

    AlpacaStore(ReactiveMongoTemplate db, UsMarket market, AlpacaClient client) {
        this.db = db;
        this.market = market;
        this.client = client;
        var index = new Index();
        for (String key : List.of("instrumentId","provider","feed","timeframe","adjustment","timestamp"))
            index.on(key, Direction.ASC);
        ready = db.indexOps(BARS).createIndex(index.unique())
                .then(db.indexOps(ASSETS).createIndex(new Index("symbol",Direction.ASC).unique()))
                .then(db.indexOps(SYNC).createIndex(new Index("symbol",Direction.ASC).on("lastAttempt",Direction.DESC)))
                .then(db.indexOps(SYNC).createIndex(new Index("feed",Direction.ASC)
                        .on("status",Direction.ASC).on("lease",Direction.ASC)))
                .then().cache(v -> Duration.ofDays(1), e -> Duration.ofSeconds(30), () -> Duration.ofDays(1));
    }

    Series series(String symbol, String frame, String adjustment) {
        return new Series(symbol,client.config.getFeed(),frame,adjustment);
    }

    Flux<Bar> read(Series series, Instant start, Instant end) {
        return db.find(query(series.criteria().and("timestamp").gte(start).lt(end))
                .with(org.springframework.data.domain.Sort.by("timestamp")), Bar.class, BARS);
    }

    Mono<Void> write(Series s, Collection<Bar> bars) {
        if (bars.isEmpty()) return Mono.empty();
        var bulk = db.bulkOps(BulkOperations.BulkMode.UNORDERED,BARS);
        for (var b : bars) {
            var at = b.timestamp();
            var update = new Update().set("symbol",s.symbol).set("currency","USD").set("market","US")
                    .set("sessionDate",at.atZone(NY).toLocalDate().toString())
                    .set("session",s.timeframe.equals("1D") ? "REGULAR" : market.session(at))
                    .set("open",b.open()).set("high",b.high()).set("low",b.low()).set("close",b.close())
                    .set("volume",b.volume()).set("vwap",b.vwap()).set("tradeCount",b.tradeCount())
                    .set("status","FINAL").set("completed",true).currentDate("updatedAt");
            bulk.upsert(query(s.criteria().and("timestamp").is(at)),update);
        }
        return ready.then(client.telemetry.batch(bulk.execute())).doOnNext(r -> client.metrics.counter("alpaca.history.candles.persisted")
                .increment(bars.size())).then();
    }

    Flux<String> holdings() {
        return Flux.just("portfolio_scopes","portfolio_imports").concatMap(collection -> {
            var filter = query(where("snapshot.holdings.asset").is("US_STOCK"));
            if (collection.equals("portfolio_imports")) filter.addCriteria(where("confirmedAt").ne(null));
            filter.fields().include("snapshot.holdings.instrumentId").include("snapshot.holdings.asset");
            return db.find(filter,Document.class,collection);
        }).flatMapIterable(d -> d.get("snapshot",Document.class).getList("holdings",Document.class))
                .filter(h -> "US_STOCK".equals(h.getString("asset"))).map(h -> h.getString("instrumentId"))
                .filter(id -> id.matches("(US|NASDAQ|AMEX|NYSE|NYSEARCA):[A-Z0-9.\\-]+"))
                .map(id -> id.split(":")[1]).distinct().take(500);
    }
}
