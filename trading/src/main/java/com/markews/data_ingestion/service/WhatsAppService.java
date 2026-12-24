package com.markews.data_ingestion.service;

import com.markews.data_ingestion.observability.TraceTasks;

import com.markews.data_ingestion.client.MetaWhatsAppClient;
import com.markews.data_ingestion.config.WhatsAppProperties;
import com.markews.data_ingestion.dto.WhatsAppRequests;
import com.markews.data_ingestion.dto.WhatsAppResponses;
import com.markews.data_ingestion.exception.WhatsAppException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
public class WhatsAppService implements AutoCloseable {
    private final MetaWhatsAppClient client;
    private final WhatsAppMessageService messages;
    private final WhatsAppProperties properties;
    private final ExecutorService bulkExecutor;
    private long nextSendAt;
    public WhatsAppService(MetaWhatsAppClient client, WhatsAppMessageService messages, WhatsAppProperties properties) {
        this.client = client; this.messages = messages; this.properties = properties;
        this.bulkExecutor = Executors.newFixedThreadPool(Math.max(1, properties.bulk().maxConcurrency()));
    }
    public WhatsAppResponses.Sent text(WhatsAppRequests.Text r) {
        return submit(r.to(), "text", Map.of("preview_url", false, "body", r.message()));
    }
    public WhatsAppResponses.Sent image(WhatsAppRequests.Media r) {
        Map<String,Object> c = new LinkedHashMap<>(); c.put("link", r.url());
        if (r.caption() != null) c.put("caption", r.caption());
        return submit(r.to(), "image", c);
    }
    public WhatsAppResponses.Sent document(WhatsAppRequests.Media r) {
        Map<String,Object> c = new LinkedHashMap<>(); c.put("link", r.url());
        if (r.filename() != null) c.put("filename", r.filename());
        if (r.caption() != null) c.put("caption", r.caption());
        return submit(r.to(), "document", c);
    }
    public WhatsAppResponses.Sent template(WhatsAppRequests.Template r) {
        Map<String,Object> content = new LinkedHashMap<>();
        content.put("name", r.name()); content.put("language", Map.of("code", r.languageCode().replace('_','-')));
        if (r.components() != null && !r.components().isEmpty()) {
            List<Map<String,Object>> components = new ArrayList<>();
            for (var c : r.components()) {
                Map<String,Object> item = new LinkedHashMap<>(); item.put("type", c.type().toLowerCase());
                if (c.index() != null) item.put("index", c.index().toString());
                if (c.subType() != null) item.put("sub_type", c.subType().toLowerCase());
                item.put("parameters", c.parameters().stream().map(p -> {
                    Map<String,Object> parameter = new LinkedHashMap<>();
                    if (p.type() != null) parameter.put("type", p.type());
                    if (p.text() != null) parameter.put("text", p.text());
                    if (p.value() != null) parameter.putAll(p.value());
                    return parameter;
                }).toList());
                components.add(item);
            }
            content.put("components", components);
        }
        return submit(r.to(), "template", content);
    }
    public WhatsAppResponses.BulkResult bulk(WhatsAppRequests.Bulk r) {
        List<CompletableFuture<WhatsAppResponses.BulkResult.Result>> futures = r.recipients().stream().map(to ->
                CompletableFuture.supplyAsync(() -> {
                    try {
                        var sent = submit(to, "text", Map.of("preview_url", false, "body", r.message()));
                        return new WhatsAppResponses.BulkResult.Result(to, true, sent.messageId(), sent.status(), null);
                    } catch (WhatsAppException e) {
                        return new WhatsAppResponses.BulkResult.Result(to, false, null, null, e.getMessage());
                    }
                }, TraceTasks.propagating(bulkExecutor))).toList();
        return new WhatsAppResponses.BulkResult(futures.stream().map(CompletableFuture::join).toList());
    }
    private WhatsAppResponses.Sent submit(String to, String type, Object content) {
        pace();
        Map<String,Object> payload = new LinkedHashMap<>();
        payload.put("messaging_product","whatsapp"); payload.put("recipient_type","individual");
        payload.put("to",to); payload.put("type",type); payload.put(type,content);
        JsonNode response = client.send(payload);
        String id = response.path("messages").path(0).path("id").asText(null);
        if (id == null) throw new com.markews.data_ingestion.exception.WhatsAppExceptions.ApiFailure("Meta response did not contain a message ID");
        messages.submitted(to,type.toUpperCase(),id);
        return new WhatsAppResponses.Sent(id,"SENT");
    }
    private synchronized void pace() {
        long now = System.currentTimeMillis(), wait = Math.max(0,nextSendAt-now);
        nextSendAt = Math.max(now,nextSendAt) + Math.max(0,properties.bulk().minInterval().toMillis());
        if (wait > 0) try { Thread.sleep(wait); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException("Interrupted while applying WhatsApp rate limit",e); }
    }
    @Override public void close() { bulkExecutor.shutdown(); }
}
