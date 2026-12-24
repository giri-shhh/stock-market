package com.markews.data_ingestion.config;

import com.markews.data_ingestion.fred.FredProperties;
import java.time.Duration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.web.client.RestClient;

@Configuration
@EnableScheduling
@EnableConfigurationProperties({CoinDcxProperties.class, WhatsAppProperties.class, FredProperties.class,
    com.markews.data_ingestion.marketnews.config.MarketauxProperties.class,
    com.markews.data_ingestion.marketnews.config.NewsDataProperties.class})
public class AppConfig {
    @Bean
    RestClient blsRestClient() {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(15));
        return RestClient.builder().requestFactory(factory).build();
    }

    @Bean
    RestClient coinDcxHttpClient(CoinDcxProperties properties) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofMillis(properties.http().connectTimeoutMs()));
        factory.setReadTimeout(Duration.ofMillis(properties.http().readTimeoutMs()));
        return RestClient.builder().baseUrl(properties.restUrl()).requestFactory(factory).build();
    }
    @Bean
    RestClient whatsAppHttpClient(WhatsAppProperties properties) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(properties.api().connectTimeout());
        factory.setReadTimeout(properties.api().readTimeout());
        return RestClient.builder().baseUrl(properties.api().baseUrl()).requestFactory(factory).build();
    }
    @Bean
    RestClient newsDataRestClient(com.markews.data_ingestion.marketnews.config.NewsDataProperties p) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(15));
        return RestClient.builder().baseUrl(p.baseUrl()).requestFactory(factory).build();
    }
}
