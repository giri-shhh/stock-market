package com.markews.data_ingestion.mutualfunds;

import static com.markews.data_ingestion.mutualfunds.MutualFundData.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.bson.Document;
import org.bson.types.Decimal128;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.BulkOperations;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;

@Repository
class MutualFundStore {
    private static final String SCHEMES = "mutual_fund_schemes";
    private static final String NAV = "mutual_fund_nav";
    private static final String HOLDINGS = "mutual_fund_holdings";
    private static final String STATE = "mutual_fund_sync";
    private static final String CATEGORIES = "categories";
    private static final String CHECKPOINT = "checkpoint";
    private final MongoTemplate mongo;
    private boolean indexed;

    MutualFundStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    synchronized void ensureIndexes() {
        if (indexed) return;
        mongo.indexOps(NAV).createIndex(new Index().on("schemeCode", Sort.Direction.ASC)
            .on("navDate", Sort.Direction.ASC).unique());
        mongo.indexOps(NAV).createIndex(new Index().on("navDate", Sort.Direction.ASC));
        mongo.indexOps(SCHEMES).createIndex(new Index().on("navDate", Sort.Direction.ASC));
        mongo.indexOps(SCHEMES).createIndex(new Index().on("subcategory", Sort.Direction.ASC)
            .on("plan", Sort.Direction.ASC).on("option", Sort.Direction.ASC).on("risk.through", Sort.Direction.ASC));
        indexed = true;
    }

    void saveSnapshot(List<Listing> rows, boolean updateSchemes) {
        var quotes = rows.stream().map(Listing::quote).filter(java.util.Objects::nonNull).toList();
        saveObservations(quotes);
        if (updateSchemes) {
            saveMetadata(rows, true);
            saveQuotes(quotes);
        }
    }

    void saveCatalog(List<Listing> rows) {
        saveMetadata(rows, false);
        var quotes = rows.stream().map(Listing::quote).filter(java.util.Objects::nonNull).toList();
        saveObservations(quotes);
        saveQuotes(quotes);
    }

    HoldingsCache holdings(int code) {
        return mongo.findById(code, HoldingsCache.class, HOLDINGS);
    }

    void saveHoldings(HoldingsCache snapshot) {
        mongo.save(snapshot, HOLDINGS);
    }

    void saveFacts(int code, ProviderDetail detail, Instant checked) {
        saveCatalog(List.of(detail.listing()));
        mongo.updateFirst(byId(code), new Update().set("facts", detail.facts())
            .set("factsFetchedAt", Date.from(checked)), SCHEMES);
    }

    void saveMetadata(List<Listing> rows, boolean insertOnly) {
        batches(SCHEMES, rows, (bulk, row) -> {
            var metadata = row.metadata();
            var update = new Update();
            if (insertOnly) {
                update.setOnInsert("name", metadata.name()).setOnInsert("fundHouse", metadata.fundHouse())
                    .setOnInsert("isin", metadata.isin()).setOnInsert("category", metadata.category())
                    .setOnInsert("subcategory", metadata.subcategory());
            } else {
                update.set("name", metadata.name()).set("fundHouse", metadata.fundHouse())
                    .set("isin", metadata.isin()).set("reinvestIsin", metadata.reinvestIsin())
                    .set("category", metadata.category()).set("subcategory", metadata.subcategory())
                    .set("plan", metadata.plan()).set("option", metadata.option());
            }
            if (row.active() != null) update.set("active", row.active());
            bulk.upsert(byId(metadata.schemeCode()), update);
        });
    }

    void saveHistory(int code, List<Observation> observations, Instant checked) {
        saveObservations(observations);
        var newest = observations.stream().max(Comparator.comparing(Observation::navDate));
        newest.ifPresent(point -> saveQuotes(List.of(point)));
        var update = new Update().set("historyFetchedAt", Date.from(checked));
        newest.ifPresent(point -> update.max("historyThrough", point.navDate()));
        mongo.updateFirst(byId(code), update, SCHEMES);
    }

    private void saveObservations(List<Observation> observations) {
        batches(NAV, observations, (bulk, point) -> {
            var query = Query.query(Criteria.where("schemeCode").is(point.schemeCode()).and("navDate").is(point.navDate()));
            var update = new Update().set("nav", new Decimal128(point.nav()));
            if (point.dayChange() != null) update.set("dayChange", point.dayChange());
            bulk.upsert(query, update);
        });
    }

    private void saveQuotes(List<Observation> observations) {
        batches(SCHEMES, observations, (bulk, point) -> {
            var changed = new Criteria().orOperator(Criteria.where("navDate").exists(false),
                Criteria.where("navDate").lt(point.navDate()),
                Criteria.where("navDate").is(point.navDate()).and("nav").ne(new Decimal128(point.nav())));
            var query = byId(point.schemeCode()).addCriteria(changed);
            bulk.updateOne(query, new Update().set("navDate", point.navDate()).set("nav", new Decimal128(point.nav()))
                .set("hasNav", true).set("dayChange", point.dayChange()).unset("oneYear").unset("hasOneYear").unset("risk"));
            if (point.dayChange() != null) {
                bulk.updateOne(quoteKey(point), new Update().set("dayChange", point.dayChange()));
            }
        });
    }

    private <T> void batches(String collection, List<T> rows, java.util.function.BiConsumer<BulkOperations, T> add) {
        for (int offset = 0; offset < rows.size(); offset += 500) {
            var bulk = mongo.bulkOps(BulkOperations.BulkMode.ORDERED, collection);
            rows.subList(offset, Math.min(offset + 500, rows.size())).forEach(row -> add.accept(bulk, row));
            bulk.execute();
        }
    }

    private static Query quoteKey(Observation point) {
        return byId(point.schemeCode()).addCriteria(Criteria.where("navDate").is(point.navDate()))
            .addCriteria(Criteria.where("nav").is(new Decimal128(point.nav())));
    }

    void cacheAnalytics(Observation point, Performance performance) {
        var update = new Update().set("oneYear", performance.oneYear())
            .set("hasOneYear", performance.oneYear() == null ? null : true).set("risk", performance.risk());
        mongo.updateFirst(quoteKey(point), update, SCHEMES);
    }

    void cacheScreenerReturns(LocalDate first, LocalDate last) {
        String from = first.toString();
        String through = last.toString();
        var candidates = mongo.find(Query.query(Criteria.where("navDate").gte(from).lte(through)
            .and("option").in("Growth", "IDCW")), Scheme.class, SCHEMES);
        var start = first.minusYears(1).minusDays(MutualFundAnalytics.BASELINE_LOOKBACK_DAYS).toString();
        var end = last.minusYears(1).toString();
        var baselines = new java.util.HashMap<Integer, java.util.NavigableMap<String, BigDecimal>>();
        var lookup = Query.query(Criteria.where("navDate").gte(start).lte(end));
        try (var stream = mongo.stream(lookup, Observation.class, NAV)) {
            stream.forEach(point -> baselines.computeIfAbsent(point.schemeCode(), code -> new java.util.TreeMap<>())
                .put(point.navDate(), point.nav()));
        }
        var updates = new ArrayList<Observation>();
        var returns = new java.util.HashMap<Integer, Double>();
        for (var scheme : candidates) {
            var dates = baselines.get(scheme.schemeCode());
            var anniversary = LocalDate.parse(scheme.navDate()).minusYears(1);
            var entry = dates == null ? null : dates.floorEntry(anniversary.toString());
            if (entry == null || entry.getValue().signum() == 0 || entry.getKey().compareTo(
                anniversary.minusDays(MutualFundAnalytics.BASELINE_LOOKBACK_DAYS).toString()) < 0) continue;
            updates.add(new Observation(scheme.schemeCode(), scheme.navDate(), scheme.nav(), null));
            returns.put(scheme.schemeCode(), MutualFundAnalytics.change(scheme.nav(), entry.getValue()));
        }
        batches(SCHEMES, updates, (bulk, point) -> bulk.updateOne(quoteKey(point),
            new Update().set("oneYear", returns.get(point.schemeCode())).set("hasOneYear", true)));
    }

    Scheme find(int code) {
        return mongo.findById(code, Scheme.class, SCHEMES);
    }

    List<Observation> history(int code, String from, String through) {
        var dates = Criteria.where("navDate").lte(through);
        if (from != null) dates.gte(from);
        return mongo.find(Query.query(Criteria.where("schemeCode").is(code).andOperator(dates))
            .with(Sort.by("navDate")), Observation.class, NAV);
    }

    List<Risk> comparableRisks(Scheme scheme, Risk risk) {
        if (risk == null || scheme.subcategory() == null || scheme.category() == null || scheme.plan() == null
            || "Unknown".equals(scheme.plan()) || !("Growth".equals(scheme.option()) || "IDCW".equals(scheme.option()))) return List.of();
        var criteria = Criteria.where("_id").ne(scheme.schemeCode()).and("active").is(true)
            .and("subcategory").is(scheme.subcategory()).and("category").is(scheme.category())
            .and("plan").is(scheme.plan()).and("option").is(scheme.option()).and("navDate").is(risk.through())
            .and("risk.from").is(risk.from()).and("risk.through").is(risk.through());
        return mongo.find(Query.query(criteria), Scheme.class, SCHEMES).stream().map(Scheme::risk).toList();
    }

    Page page(String search, String category, String plan, String option, boolean activeOnly,
              String sort, Sort.Direction direction, int page, int size) {
        var filters = new ArrayList<Criteria>();
        if (activeOnly) filters.add(Criteria.where("active").is(true));
        if (!category.isBlank()) {
            var selected = categories().stream().filter(item -> item.slug().equals(category)).findFirst();
            filters.add(selected.map(item -> Criteria.where("category").is(item.category())
                .and("subcategory").is(item.subcategory())).orElseGet(() -> new Criteria().orOperator(
                    Criteria.where("category").is(category), Criteria.where("subcategory").is(category))));
        }
        if (!plan.isBlank()) filters.add(Criteria.where("plan").is(plan));
        if (!option.isBlank()) filters.add(Criteria.where("option").is(option));
        var term = search.trim();
        if (!term.isEmpty()) {
            var phrase = Arrays.stream(term.split("\\s+")).map(Pattern::quote).collect(Collectors.joining("\\s+"));
            var pattern = Pattern.compile(phrase, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
            var fields = new ArrayList<Criteria>(List.of(Criteria.where("name").regex(pattern),
                Criteria.where("fundHouse").regex(pattern), Criteria.where("isin").regex(pattern),
                Criteria.where("reinvestIsin").regex(pattern)));
            if (term.matches("[0-9]{1,9}")) fields.add(Criteria.where("_id").is(Integer.parseInt(term)));
            filters.add(new Criteria().orOperator(fields));
        }
        var query = filters.isEmpty() ? new Query() : Query.query(new Criteria().andOperator(filters));
        long total = mongo.count(query, SCHEMES);
        var order = Sort.by(direction, sort).and(Sort.by("_id"));
        if ("nav".equals(sort)) order = Sort.by(Sort.Direction.DESC, "hasNav").and(order);
        if ("oneYear".equals(sort)) order = Sort.by(Sort.Direction.DESC, "hasOneYear").and(order);
        var rows = mongo.find(query.with(order).skip((long) (page - 1) * size).limit(size), Scheme.class, SCHEMES);
        return new Page(rows.stream().map(Row::from).toList(), total, page, size, stateString(CHECKPOINT, "date"),
            stateString(CATEGORIES, "syncedOn") != null);
    }

    List<Category> categories() {
        var document = mongo.findById(CATEGORIES, Document.class, STATE);
        if (document == null) return List.of();
        return document.getList("items", Document.class).stream().map(row -> new Category(row.getString("slug"),
            row.getString("category"), row.getString("subcategory"), row.getInteger("schemeCount"))).toList();
    }

    void completeCatalog(List<Category> categories, LocalDate today) {
        var rows = categories.stream().map(category -> new Document("slug", category.slug())
            .append("category", category.category()).append("subcategory", category.subcategory())
            .append("schemeCount", category.schemeCount())).toList();
        mongo.upsert(byId(CATEGORIES), new Update().set("items", rows).set("syncedOn", today.toString()), STATE);
    }

    LocalDate catalogSyncedOn() {
        return stateDate(CATEGORIES, "syncedOn");
    }

    LocalDate checkpoint() {
        return stateDate(CHECKPOINT, "date");
    }

    void advanceCheckpoint(LocalDate date) {
        mongo.upsert(byId(CHECKPOINT), new Update().max("date", date.toString()), STATE);
    }

    boolean hasBaseline(LocalDate date) {
        return mongo.exists(byId("baseline:" + date), STATE);
    }

    void completeBaseline(LocalDate date) {
        mongo.upsert(byId("baseline:" + date), new Update().set("date", date.toString()), STATE);
    }

    private LocalDate stateDate(String key, String field) {
        var date = stateString(key, field);
        return date == null ? null : LocalDate.parse(date);
    }

    private String stateString(String key, String field) {
        var state = mongo.findById(key, Document.class, STATE);
        return state == null ? null : state.getString(field);
    }

    private static Query byId(Object id) {
        return Query.query(Criteria.where("_id").is(id));
    }
}
