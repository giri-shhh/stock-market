package com.markews.data_ingestion.marketnews.config;

import java.time.Duration;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

@Configuration
public class MarketauxConfig {
    @Bean
    RestClient marketauxRestClient(MarketauxProperties p) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofMillis(p.http().connectTimeoutMs()));
        factory.setReadTimeout(Duration.ofMillis(p.http().readTimeoutMs()));
        return RestClient.builder().baseUrl(p.baseUrl()).requestFactory(factory).build();
    }
}
