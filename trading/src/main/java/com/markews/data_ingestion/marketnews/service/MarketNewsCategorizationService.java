package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.model.NewsCategory;

import java.util.Locale;

import org.springframework.stereotype.Service;

@Service
public class MarketNewsCategorizationService {
    public NewsCategory categorize(String title, String description, String source, String entityText) {
        String s = ((title == null ? "" : title) + " " + (description == null ? "" : description) + " " + (source == null ? "" : source) + " " + (entityText == null ? "" : entityText)).toLowerCase(Locale.ROOT);
        if (has(s, "merger", "acquisition", "acquire", "buyout")) return NewsCategory.MERGERS_ACQUISITIONS;
        if (has(s, "earnings", "quarterly results", "profit", "revenue", "eps")) return NewsCategory.EARNINGS;
        if (has(s, "interest rate", "federal reserve", "central bank", "monetary policy", "rate cut", "rate hike"))
            return NewsCategory.MONETARY_POLICY;
        if (has(s, "inflation", "gdp", "unemployment", "economic growth", "recession")) return NewsCategory.ECONOMY;
        if (has(s, "war", "sanctions", "geopolitical", "invasion", "trade dispute")) return NewsCategory.GEOPOLITICS;
        if (has(s, "dividend", "stock split", "buyback", "share repurchase")) return NewsCategory.CORPORATE_ACTION;
        if (has(s, "oil", "gold", "commodity", "natural gas", "copper")) return NewsCategory.COMMODITIES;
        if (has(s, "bitcoin", "crypto", "ethereum", "cryptocurrency")) return NewsCategory.CRYPTO;
        if (has(s, "bank", "lender", "deposit", "credit")) return NewsCategory.BANKING;
        if (has(s, "regulation", "regulator", "sec charges", "antitrust", "compliance")) return NewsCategory.REGULATORY;
        return NewsCategory.GENERAL;
    }

    private boolean has(String s, String... terms) {
        for (String t : terms) if (s.contains(t)) return true;
        return false;
    }
}
