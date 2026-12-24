package com.markews.data_ingestion.marketnews.client;

import com.markews.data_ingestion.marketnews.dto.MarketauxNewsResponse;
import com.markews.data_ingestion.marketnews.dto.MarketauxEntityDto;

import java.time.Instant;
import java.util.List;

public interface MarketauxClient {
    MarketauxNewsResponse fetchNews(int page, int limit, List<String> symbols, Instant after, Instant before);

    List<MarketauxEntityDto> searchEntities(String search, int page);
}
