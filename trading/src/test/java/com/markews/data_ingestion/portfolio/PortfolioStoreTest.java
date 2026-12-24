package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;
import static com.markews.data_ingestion.portfolio.PortfolioReadModelTest.*;
import static org.assertj.core.api.Assertions.*;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

import com.mongodb.client.MongoClients;
import org.bson.types.Decimal128;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.mongodb.core.MongoTemplate;

@EnabledIfEnvironmentVariable(named = "PORTFOLIO_TEST_MONGODB_URI", matches = ".+")
class PortfolioStoreTest {
    @Test
    void invalidAndOverlappingRefreshesKeepTheLastCompleteScopeAndPersistDecimal128() {
        try (var client = MongoClients.create(System.getenv("PORTFOLIO_TEST_MONGODB_URI"))) {
            var mongo = new MongoTemplate(client, "portfolio_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var store = new PortfolioStore(mongo);
                store.ensureIndexes();
                store.register("alice", UPSTOX, NOW);
                store.register("alice", UPSTOX, NOW.plusSeconds(1));
                assertThat(store.accounts("alice")).containsExactly(UPSTOX);
                assertThat(store.accounts("bob")).isEmpty();
                var good = Snapshot.holdings(NOW, List.of(holding(Asset.INDIAN_STOCK, "10", null)));
                store.publish("alice", UPSTOX, Scope.EQUITIES, NOW, good);
                var incomplete = Snapshot.holdings(NOW.plusSeconds(1), List.of(good.holdings().getFirst(), good.holdings().getFirst()));
                assertThatThrownBy(() -> store.publish("alice", UPSTOX, Scope.EQUITIES, NOW.plusSeconds(1), incomplete))
                        .isInstanceOf(IllegalArgumentException.class);
                store.publish("alice", UPSTOX, Scope.EQUITIES, NOW.plusSeconds(1), null);
                store.publish("alice", UPSTOX, Scope.EQUITIES, NOW.minusSeconds(1), Snapshot.holdings(NOW, List.of()));
                var retained = store.scopes("alice").getFirst();
                assertThat(retained.failed()).isTrue();
                assertThat(retained.lastSuccess()).isEqualTo(NOW);
                assertThat(retained.snapshot().holdings()).hasSize(1);
                var stored = mongo.getCollection("portfolio_scopes").find().first();
                assertThat(stored.toJson()).contains("$numberDecimal");
                assertThat(stored.get("snapshot", org.bson.Document.class)
                        .getList("holdings", org.bson.Document.class).getFirst().get("quantity"))
                        .isEqualTo(new Decimal128(amount("10")));
                assertThat(store.scopes("bob")).isEmpty();
                store.publish("alice", UPSTOX, Scope.EQUITIES, NOW.plusSeconds(2), Snapshot.holdings(NOW.plusSeconds(2), List.of()));
                assertThat(store.scopes("alice").getFirst().snapshot().holdings()).isEmpty();
                assertThat(store.scopes("alice").getFirst().failed()).isFalse();
            } finally {
                mongo.getDb().drop();
            }
        }
    }

    @Test
    void aConfirmedStatementIsIdempotentAndCannotBeOpenedOrConfirmedByAnotherOwner() {
        try (var client = MongoClients.create(System.getenv("PORTFOLIO_TEST_MONGODB_URI"))) {
            var mongo = new MongoTemplate(client, "portfolio_test_" + UUID.randomUUID().toString().replace("-", ""));
            try {
                var store = new PortfolioStore(mongo);
                var parsed = PortfolioCsv.parse(PortfolioCsv.HEADER + "\n" +
                        "GROWW,g,2026-11-26T08:00:00Z,INE002A01018,RELIANCE,INDIAN_STOCK,,INR,10,,,,,,0,,false", NOW);
                assertThat(parsed.valid()).isTrue();
                var preview = new Statement("alice|digest", "alice", parsed.account(), parsed.snapshot(), parsed.coverage(), parsed.lines(),
                        NOW, null, NOW.plus(Duration.ofHours(1)));
                store.stage(preview);
                assertThat(store.confirm("bob", "digest", NOW)).isNull();
                assertThat(store.statement("bob", "digest")).isNull();
                assertThat(store.statements("alice")).isEmpty();
                assertThat(store.confirm("alice", "digest", NOW)).isNotNull();
                assertThat(store.stage(preview).confirmedAt()).isEqualTo(NOW);
                assertThat(store.confirm("alice", "digest", NOW)).isNull();
                assertThat(store.statements("alice")).hasSize(1);
                assertThat(store.statements("bob")).isEmpty();
            } finally {
                mongo.getDb().drop();
            }
        }
    }
}
