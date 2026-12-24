package com.markews.data_ingestion.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "whatsapp")
public record WhatsAppProperties(Api api, Bulk bulk, String internalApiKey) {
    public record Api(String baseUrl, String version, String phoneNumberId, String businessAccountId,
                      String accessToken, String appSecret, String webhookVerifyToken,
                      Duration connectTimeout, Duration readTimeout) { }
    public record Bulk(int maxConcurrency, Duration minInterval) { }
}
