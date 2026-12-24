package com.markews.data_ingestion.marketnews.service;

import com.markews.data_ingestion.marketnews.client.MarketauxClient;
import com.markews.data_ingestion.marketnews.config.MarketauxProperties;
import com.markews.data_ingestion.marketnews.dto.MarketauxArticleDto;
import com.markews.data_ingestion.marketnews.dto.MarketauxNewsResponse;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Service;

@Service
public class MarketauxNewsService {
    private final MarketauxClient client;
    private final MarketauxProperties p;

    public MarketauxNewsService(MarketauxClient client, MarketauxProperties p) {
        this.client = client;
        this.p = p;
    }

    public List<MarketauxArticleDto> fetchLatestNews() {
        return fetchNewsByDateRange(Instant.now().minusSeconds(p.news().lookbackHours() * 3600L), Instant.now());
    }

    public List<MarketauxArticleDto> fetchNewsBySymbols(List<String> symbols) {
        return fetch(symbols, null, null);
    }

    public List<MarketauxArticleDto> fetchNewsByDateRange(Instant from, Instant to) {
        return fetch(null, from, to);
    }

    private List<MarketauxArticleDto> fetch(List<String> symbols, Instant from, Instant to) {
        List<MarketauxArticleDto> out = new ArrayList<>();
        int page = 1;
        int limit = Math.max(1, Math.min(p.news().defaultLimit(), p.news().maxLimit()));
        while (page <= 400) {
            MarketauxNewsResponse res = client.fetchNews(page, limit, symbols, from, to);
            out.addAll(res.data());
            if (res.data().size() < limit) break;
            page++;
        }
        return out;
    }
}
