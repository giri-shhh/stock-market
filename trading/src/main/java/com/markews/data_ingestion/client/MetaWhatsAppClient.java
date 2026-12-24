package com.markews.data_ingestion.client;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import com.markews.data_ingestion.config.WhatsAppProperties;
import com.markews.data_ingestion.exception.WhatsAppException;
import com.markews.data_ingestion.exception.WhatsAppExceptions;

import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;

@Component
public class MetaWhatsAppClient {
    @Autowired(required = false)
    void observe(MarketMetrics metrics) {
        client = metrics.observe(client, metrics.whatsapp);
    }

    private static final Logger log = LoggerFactory.getLogger(MetaWhatsAppClient.class);
    private RestClient client;
    private final WhatsAppProperties properties;

    public MetaWhatsAppClient(RestClient whatsAppHttpClient, WhatsAppProperties properties) {
        this.client = whatsAppHttpClient;
        this.properties = properties;
    }

    public JsonNode send(Map<String, Object> payload) {
        var api = properties.api();
        if (api.accessToken() == null || api.accessToken().isBlank() ||
                api.phoneNumberId() == null || api.phoneNumberId().isBlank())
            throw new WhatsAppExceptions.Authentication("WhatsApp Cloud API credentials are not configured");
        String path = "/" + api.version() + "/" + api.phoneNumberId() + "/messages";
        log.info("Submitting WhatsApp {} message to recipient ending {}", payload.get("type"), suffix(payload.get("to")));
        try {
            JsonNode result = client.post().uri(path)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + api.accessToken())
                    .contentType(MediaType.APPLICATION_JSON).body(payload).retrieve().body(JsonNode.class);
            if (result == null) throw new WhatsAppExceptions.ApiFailure("Meta API returned an empty response");
            return result;
        } catch (RestClientResponseException e) {
            JsonNode body = e.getResponseBodyAs(tools.jackson.databind.JsonNode.class);
            String detail = body != null && body.path("error").path("message").isString()
                    ? body.path("error").path("message").asText() : "Meta API returned HTTP " + e.getStatusCode().value();
            int code = body == null ? -1 : body.path("error").path("code").asInt(-1);
            log.warn("Meta WhatsApp API returned HTTP {} (Meta code {})", e.getStatusCode().value(), code);
            if (e.getStatusCode().value() == 401 || e.getStatusCode().value() == 403)
                throw new WhatsAppExceptions.Authentication(detail);
            if (e.getStatusCode().value() == 429 || code == 4 || code == 80007)
                throw new WhatsAppExceptions.RateLimit(detail);
            if ((code >= 132000 && code < 133000) || (code == 100 && detail.toLowerCase().contains("template")))
                throw new WhatsAppExceptions.InvalidTemplate(detail);
            if (code == 131026 || (code == 100 && detail.toLowerCase().contains("recipient")))
                throw new WhatsAppExceptions.InvalidRecipient(detail);
            throw new WhatsAppExceptions.ApiFailure(detail);
        } catch (ResourceAccessException e) {
            log.warn("Meta WhatsApp API network request failed");
            throw new WhatsAppExceptions.NetworkFailure("Meta WhatsApp API network request failed", e);
        } catch (WhatsAppException e) {
            throw e;
        } catch (Exception e) {
            log.warn("Meta WhatsApp API request failed: {}", e.getClass().getSimpleName());
            throw new WhatsAppExceptions.NetworkFailure("Meta WhatsApp API request failed", e);
        }
    }

    private static String suffix(Object raw) {
        if (raw == null) return "unknown";
        String value = raw.toString();
        return value.length() < 4 ? "****" : "****" + value.substring(value.length() - 4);
    }
}
