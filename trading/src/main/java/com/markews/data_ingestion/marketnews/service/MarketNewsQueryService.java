package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.model.*;
import com.markews.data_ingestion.marketnews.repository.MarketNewsRepository;

import java.time.Instant;
import java.util.*;

import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.stereotype.Service;

@Service
public class MarketNewsQueryService {
    private final MarketNewsRepository repo;
    private final MarketNewsIngestionService ingest;

    public MarketNewsQueryService(MarketNewsRepository repo, MarketNewsIngestionService ingest) {
        this.repo = repo;
        this.ingest = ingest;
    }

    public List<MarketNews> latest(int page, int size, String symbol, NewsSentiment sentiment, NewsCategory category, Instant from, Instant to) {
        List<Criteria> all = new ArrayList<>();
        if (symbol != null && !symbol.isBlank())
            all.add(Criteria.where("entities.symbol").is(symbol.toUpperCase(Locale.ROOT)));
        if (sentiment != null) all.add(Criteria.where("sentiment").is(sentiment));
        if (category != null) all.add(Criteria.where("category").is(category));
        if (from != null || to != null) {
            Criteria time = Criteria.where("publishedAt");
            if (from != null) time.gte(from);
            if (to != null) time.lte(to);
            all.add(time);
        }
        return repo.find(all.isEmpty() ? new Criteria() : new Criteria().andOperator(all.toArray(Criteria[]::new)), page, size);
    }

    public List<MarketNews> latestForListing(String symbol, String exchange, Instant since, int limit) {
        String ticker = symbol.toUpperCase(Locale.ROOT);
        var exactListing = Criteria.where("symbol").is(ticker).and("exchange").is(exchange);
        // Marketaux uses the .NS suffix for Indian NSE equities whose exchange field can be null.
        var listing = "NSE".equals(exchange) ? new Criteria().orOperator(exactListing,
                Criteria.where("symbol").is(ticker + ".NS").and("country").is("in")) : exactListing;
        var company = Criteria.where("entities").elemMatch(listing.and("type").is("equity"));
        return repo.find(company.and("publishedAt").gte(since), 0, limit);
    }

    public Map<String, Object> stats() {
        var out = new LinkedHashMap<String, Object>();
        out.put("totalArticles", repo.count());
        out.put("articlesFetchedToday", repo.countSince(Instant.now().truncatedTo(java.time.temporal.ChronoUnit.DAYS)));
        out.put("articlesBySentiment", repo.counts("sentiment"));
        out.put("articlesByCategory", repo.counts("category"));
        out.put("latestIngestionTimestamp", ingest.latestStats().completedAt());
        out.put("latestIngestionStatus", ingest.latestStats().status());
        out.put("latestIngestion", ingest.latestStats());
        return out;
    }
}
