package com.markews.data_ingestion.marketnews.client;

import com.markews.data_ingestion.marketnews.dto.NewsDataNewsResponse;
import org.springframework.util.MultiValueMap;

public interface NewsDataClient {
    NewsDataNewsResponse fetch(String endpoint, MultiValueMap<String, String> params);
}
