package com.markews.data_ingestion.marketevents;

import static org.springframework.data.domain.Sort.Direction.ASC;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.Date;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import org.bson.Document;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
public class MarketEventRepository {
    static final String EVENTS = "market_events";
    static final String SYNC = "market_event_sync";
    private final MongoTemplate mongo;
    private boolean indexed;

    public MarketEventRepository(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    private synchronized void ensureIndexes() {
        if (indexed) return;
        var indexes = mongo.indexOps(EVENTS);
        indexes.createIndex(new Index().on("eventKey", ASC).unique());
        indexes.createIndex(new Index().on("displayDate", ASC).on("startsAt", ASC).on("eventKey", ASC));
        indexed = true;
    }

    // Both importers validate the entire input before calling this method.
    synchronized void apply(List<MarketEvent> events, Instant verifiedAt) {
        ensureIndexes();
        for (MarketEvent event : events) {
            Document fields = new Document();
            mongo.getConverter().write(event, fields);
            fields.remove("_class");
            fields.values().removeIf(Objects::isNull);
            var update = new Update();
            fields.forEach(update::set);
            for (String optional : List.of("startsAt", "endsAt", "endDate", "referencePeriod", "sourceTimezone",
                    "exchange", "ticker", "values")) {
                if (!fields.containsKey(optional)) update.unset(optional);
            }
            var query = Query.query(Criteria.where("eventKey").is(event.eventKey())
                .and("lastVerifiedAt").lte(Date.from(event.lastVerifiedAt())));
            try {
                mongo.upsert(query, update, EVENTS);
            } catch (DuplicateKeyException e) {
                // A concurrent upsert may have inserted this key, or a newer import already owns it.
                mongo.updateFirst(query, update, EVENTS);
            }
        }
        for (MarketEvent.Source source : events.stream().map(MarketEvent::source).distinct().toList()) {
            recordSync(source, "lastSuccessfulSyncAt", verifiedAt);
        }
    }

    void recordFailure(MarketEvent.Source source, Instant attemptedAt) {
        recordSync(source, "lastFailedSyncAt", attemptedAt);
    }

    private void recordSync(MarketEvent.Source source, String field, Instant at) {
        mongo.upsert(Query.query(Criteria.where("_id").is(source.name())), new Update().max(field, Date.from(at)), SYNC);
    }

    List<MarketEvent> upcoming(Instant now, LocalDate today, int days, int limit,
                               MarketEvent.Country country, MarketEvent.Category category) {
        var criteria = Criteria.where("displayDate").gte(today.toString()).lt(today.plusDays(days).toString())
            .and("status").ne(MarketEvent.Status.CANCELLED.name())
            .orOperator(Criteria.where("startsAt").is(null), Criteria.where("startsAt").gte(Date.from(now)));
        if (country != null) criteria.and("country").is(country.name());
        if (category != null) criteria.and("category").is(category.name());
        return mongo.find(Query.query(criteria).with(Sort.by(ASC, "displayDate", "startsAt", "eventKey")).limit(limit),
            MarketEvent.class, EVENTS);
    }

    List<SourceFreshness> freshness() {
        Map<String, Document> synced = mongo.findAll(Document.class, SYNC).stream()
            .collect(Collectors.toMap(row -> row.getString("_id"), row -> row));
        return Arrays.stream(MarketEvent.Source.values())
            .map(source -> {
                var row = synced.getOrDefault(source.name(), new Document());
                return new SourceFreshness(source, instant(row, "lastSuccessfulSyncAt"), instant(row, "lastFailedSyncAt"), source.group);
            })
            .toList();
    }

    List<MarketEvent> range(LocalDate from, LocalDate to, List<MarketEvent.Group> groups, MarketEvent.Impact impact,
                            MarketEvent.Country country, String exchange, String ticker, int limit) {
        var filters = new ArrayList<Criteria>();
        filters.add(Criteria.where("displayDate").lt(to.toString()));
        filters.add(new Criteria().orOperator(Criteria.where("displayDate").gte(from.toString()),
            Criteria.where("endDate").gt(from.toString()), Criteria.where("endsAt").gt(Date.from(from.atStartOfDay(MarketEvent.IST).toInstant()))));
        if (groups != null && !groups.isEmpty()) {
            filters.add(Criteria.where("category").in(Arrays.stream(MarketEvent.Category.values())
                .filter(category -> groups.contains(category.group)).map(Enum::name).toList()));
        }
        if (impact != null) {
            var legacy = Arrays.stream(MarketEvent.Category.values())
                .filter(category -> impact == (category.highImpact ? MarketEvent.Impact.HIGH : MarketEvent.Impact.UNKNOWN))
                .map(Enum::name).toList();
            filters.add(new Criteria().orOperator(Criteria.where("impact").is(impact.name()),
                Criteria.where("impact").is(null).and("category").in(legacy)));
        }
        if (country != null) filters.add(Criteria.where("country").is(country.name()));
        if (exchange != null) filters.add(Criteria.where("exchange").is(exchange));
        if (ticker != null) filters.add(Criteria.where("ticker").is(ticker));
        return mongo.find(Query.query(new Criteria().andOperator(filters))
            .with(Sort.by(ASC, "displayDate", "startsAt", "eventKey")).limit(limit), MarketEvent.class, EVENTS);
    }

    public java.util.List<String> nseHolidays(LocalDate from, LocalDate to) {
        var query = Query.query(Criteria.where("source").is("NSE")
            .and("category").is("HOLIDAY").and("status").ne("CANCELLED")
            .and("displayDate").gte(from.toString()).lte(to.toString()));
        return mongo.findDistinct(query, "displayDate", EVENTS, String.class);
    }

    public boolean nseHoliday(LocalDate date) {
        return mongo.exists(Query.query(Criteria.where("source").is("NSE")
            .and("category").is("HOLIDAY").and("status").ne("CANCELLED")
            .and("displayDate").is(date.toString())), EVENTS);
    }

    private static Instant instant(Document row, String field) {
        Date date = row.getDate(field);
        return date == null ? null : date.toInstant();
    }

    public record SourceFreshness(MarketEvent.Source source, Instant lastSuccessfulSyncAt, Instant lastFailedSyncAt,
                                  MarketEvent.Group group) {
        SourceFreshness(MarketEvent.Source source, Instant lastSuccessfulSyncAt) {
            this(source, lastSuccessfulSyncAt, null, source.group);
        }
    }
}
