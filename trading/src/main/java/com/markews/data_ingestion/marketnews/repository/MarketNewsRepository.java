package com.markews.data_ingestion.marketnews.repository;

import com.markews.data_ingestion.marketnews.model.MarketNews;
import com.markews.data_ingestion.marketnews.model.MarketNewsIngestionRecord;

import java.time.Instant;
import java.util.*;

import org.bson.Document;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.stereotype.Repository;
import jakarta.annotation.PostConstruct;

@Repository
public class MarketNewsRepository {
    private final MongoTemplate mongo;

    public MarketNewsRepository(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    @PostConstruct
    public void initializeIndexes() {
        ensureIndexes();
    }

    public void ensureIndexes() {
        var ix = mongo.indexOps(MarketNews.class);
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("provider", Sort.Direction.ASC).on("providerArticleId", Sort.Direction.ASC).unique().sparse().named("uq_news_provider_article"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("provider", Sort.Direction.ASC).on("articleUrl", Sort.Direction.ASC).unique().sparse().named("uq_news_provider_url"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("publishedAt", Sort.Direction.DESC).named("ix_news_published"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("entities.symbol", Sort.Direction.ASC).named("ix_news_entity_symbol"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("sentiment", Sort.Direction.ASC).named("ix_news_sentiment"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("category", Sort.Direction.ASC).named("ix_news_category"));
        ix.createIndex(new org.springframework.data.mongodb.core.index.Index().on("articleUrl", Sort.Direction.ASC).sparse().named("ix_news_url"));
    }

    public boolean upsert(MarketNews n) {
        Criteria key = n.providerArticleId() != null && !n.providerArticleId().isBlank()
                ? Criteria.where("provider").is(n.provider()).and("providerArticleId").is(n.providerArticleId())
                : Criteria.where("provider").is(n.provider()).and("articleUrl").is(n.articleUrl());
        Query q = Query.query(key);
        Update u = new Update().set("provider", n.provider()).set("providerArticleId", n.providerArticleId()).set("title", n.title()).set("description", n.description()).set("snippet", n.snippet()).set("articleUrl", n.articleUrl()).set("imageUrl", n.imageUrl()).set("source", n.source()).set("author", n.author()).set("publishedAt", n.publishedAt()).set("fetchedAt", n.fetchedAt()).set("language", n.language()).set("category", n.category()).set("entities", n.entities()).set("sentiment", n.sentiment()).set("providerSentiment", n.providerSentiment()).set("sentimentScore", n.sentimentScore()).set("relevanceScore", n.relevanceScore()).set("rawMetadata", n.rawMetadata()).set("updatedAt", n.updatedAt()).setOnInsert("createdAt", n.createdAt());
        var result = mongo.upsert(q, u, MarketNews.class);
        return result.getUpsertedId() != null;
    }

    public List<MarketNews> find(Criteria criteria, int page, int size) {
        Query q = Query.query(criteria).with(Sort.by(Sort.Direction.DESC, "publishedAt")).skip((long) page * size).limit(size);
        return mongo.find(q, MarketNews.class);
    }

    public Optional<MarketNews> byId(String id) {
        return Optional.ofNullable(mongo.findById(id, MarketNews.class));
    }

    public List<MarketNews> bySymbol(String symbol, int page, int size) {
        return find(Criteria.where("entities.symbol").is(symbol.toUpperCase(Locale.ROOT)), page, size);
    }

    public List<MarketNews> search(String keyword, int page, int size) {
        return find(new Criteria().orOperator(Criteria.where("title").regex(java.util.regex.Pattern.quote(keyword), "i"), Criteria.where("description").regex(java.util.regex.Pattern.quote(keyword), "i"), Criteria.where("snippet").regex(java.util.regex.Pattern.quote(keyword), "i")), page, size);
    }

    public long count() {
        return mongo.count(new Query(), MarketNews.class);
    }

    public long countSince(Instant start) {
        return mongo.count(Query.query(Criteria.where("fetchedAt").gte(start)), MarketNews.class);
    }

    public Map<String, Long> counts(String field) {
        var out = new LinkedHashMap<String, Long>();
        for (var d : mongo.aggregate(org.springframework.data.mongodb.core.aggregation.Aggregation.newAggregation(org.springframework.data.mongodb.core.aggregation.Aggregation.group(field).count().as("count")), MarketNews.class, org.bson.Document.class).getMappedResults())
            out.put(String.valueOf(d.get("_id")), ((Number) d.get("count")).longValue());
        return out;
    }

    public Optional<MarketNewsIngestionRecord> latestIngestion() {
        return Optional.ofNullable(mongo.findById("latest", MarketNewsIngestionRecord.class));
    }

    public void saveIngestion(MarketNewsIngestionRecord record) {
        mongo.save(record);
    }

    public Optional<MarketNews> findCrossProviderDuplicate(MarketNews news) {
        Criteria otherProvider = Criteria.where("provider").ne(news.provider());
        Criteria recent = Criteria.where("publishedAt").gte(news.publishedAt().minusSeconds(7200)).lte(news.publishedAt().plusSeconds(7200));
        Criteria byUrl = news.articleUrl() == null ? Criteria.where("_id").exists(false) : Criteria.where("articleUrl").is(news.articleUrl());
        Criteria byTitleAndSource = news.title() == null || news.source() == null
                ? Criteria.where("_id").exists(false)
                : new Criteria().andOperator(Criteria.where("title").regex("^" + java.util.regex.Pattern.quote(news.title().trim()) + "$", "i"), Criteria.where("source").regex("^" + java.util.regex.Pattern.quote(news.source().trim()) + "$", "i"));
        return Optional.ofNullable(mongo.findOne(Query.query(new Criteria().andOperator(otherProvider, recent, new Criteria().orOperator(byUrl, byTitleAndSource))), MarketNews.class));
    }

    public void attachProviderReference(String id, MarketNews news) {
        Document ref = new Document("provider", news.provider()).append("providerArticleId", news.providerArticleId()).append("articleUrl", news.articleUrl()).append("source", news.source()).append("fetchedAt", news.fetchedAt());
        mongo.updateFirst(Query.query(Criteria.where("_id").is(id)), new Update().addToSet("rawMetadata.providerReferences", ref).set("updatedAt", news.updatedAt()), MarketNews.class);
    }
}
