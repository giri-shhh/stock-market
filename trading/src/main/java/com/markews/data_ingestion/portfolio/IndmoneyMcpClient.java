package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@Component
class IndmoneyMcpClient {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    private static final URI ENDPOINT = URI.create(IndmoneyOAuth.RESOURCE);
    private static final String VERSION = "2025-06-18";
    private static final Set<String> SUPPORTED_VERSIONS = Set.of("2025-03-26", VERSION, "2025-11-25");
    private static final int RESPONSE_LIMIT = 2_000_000;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final JsonMapper json = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();

    @PreDestroy
    void close() { http.shutdownNow(); }

    Session open(String bearer) throws IOException, InterruptedException {
        var initial = post(bearer, null, null, 1, "initialize", Map.of(
                "protocolVersion", VERSION, "capabilities", Map.of(),
                "clientInfo", Map.of("name", "Market Pulse", "version", "1.0")));
        var version = result(initial, 1).path("protocolVersion").asText("");
        if (!SUPPORTED_VERSIONS.contains(version)) throw new IOException("INDmoney MCP protocol is unavailable.");
        var session = new Session(bearer, initial.headers().firstValue("Mcp-Session-Id").orElse(null), version);
        try {
            post(bearer, session.id, version, null, "notifications/initialized", Map.of());
            return session;
        } catch (IOException | InterruptedException failure) {
            session.close();
            throw failure;
        }
    }

    final class Session implements AutoCloseable {
        private final String bearer;
        private final String id;
        private final String version;
        private int sequence = 1;

        private Session(String bearer, String id, String version) {
            this.bearer = bearer;
            this.id = id;
            this.version = version;
        }

        JsonNode tool(String name) throws IOException, InterruptedException {
            String cursor = null;
            for (int page = 0; page < 10; page++) {
                var result = request("tools/list", cursor == null ? Map.of() : Map.of("cursor", cursor));
                var tools = result.path("tools");
                if (!tools.isArray()) throw new IOException("Invalid INDmoney tool list.");
                for (var tool : tools) {
                    if (name.equals(tool.path("name").asText())) return tool;
                }
                String next = result.path("nextCursor").asText("");
                if (next.isBlank() || next.equals(cursor)) break;
                cursor = next;
            }
            throw new IOException("INDmoney US holdings tool is unavailable.");
        }

        JsonNode callHoldings(Map<String, Object> arguments) throws IOException, InterruptedException {
            var response = request("tools/call", Map.of("name", "networth_holdings", "arguments", arguments));
            if (response.path("isError").asBoolean(false)) throw new IOException("INDmoney could not return holdings.");
            var structured = response.path("structuredContent");
            if (structured.isObject()) return structured;
            var content = response.path("content");
            if (content.isArray() && content.size() == 1 && "text".equals(content.path(0).path("type").asText())
                    && content.path(0).path("text").isString()) {
                return json.readTree(content.path(0).path("text").asText());
            }
            throw new IOException("INDmoney did not return structured holdings.");
        }

        private JsonNode request(String method, Map<String, ?> params) throws IOException, InterruptedException {
            int sequenceNumber = ++sequence;
            return result(post(bearer, id, version, sequenceNumber, method, params), sequenceNumber);
        }

        @Override
        public void close() {
            if (id == null) return;
            var request = requestHeaders(bearer, id, version).DELETE().build();
            telemetry.indmoney.sendAsync(http, request, HttpResponse.BodyHandlers.discarding()).exceptionally(ignored -> null);
        }
    }

    private HttpResponse<String> post(String bearer, String id, String version, Integer sequence, String method,
            Map<String, ?> params) throws IOException, InterruptedException {
        var body = new HashMap<String, Object>();
        body.put("jsonrpc", "2.0");
        body.put("method", method);
        body.put("params", params);
        if (sequence != null) body.put("id", sequence);
        var request = requestHeaders(bearer, id, version).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))).build();
        var response = telemetry.indmoney.send(http, request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() == 401) throw new Unauthorized();
        if (response.statusCode() < 200 || response.statusCode() >= 300 || response.body().length() > RESPONSE_LIMIT) {
            throw new IOException("INDmoney MCP request failed.");
        }
        return response;
    }

    private static HttpRequest.Builder requestHeaders(String bearer, String id, String version) {
        var request = HttpRequest.newBuilder(ENDPOINT).timeout(Duration.ofSeconds(12))
                .header("Authorization", "Bearer " + bearer).header("Accept", "application/json, text/event-stream");
        if (id != null) request.header("Mcp-Session-Id", id);
        if (version != null) request.header("MCP-Protocol-Version", version);
        return request;
    }

    private JsonNode result(HttpResponse<String> response, int id) throws IOException {
        var type = response.headers().firstValue("Content-Type").orElse("");
        if (type.startsWith("application/json")) return validated(json.readTree(response.body()), id);
        if (type.startsWith("text/event-stream")) {
            var event = new StringBuilder();
            for (String line : response.body().lines().toList()) {
                if (line.startsWith("data:")) event.append(line.substring(5).stripLeading()).append('\n');
                else if (line.isEmpty() && !event.isEmpty()) {
                    var message = json.readTree(event.toString());
                    if (message.path("id").asInt(-1) == id) return validated(message, id);
                    event.setLength(0);
                }
            }
            if (!event.isEmpty()) return validated(json.readTree(event.toString()), id);
        }
        throw new IOException("INDmoney MCP response was incomplete.");
    }

    private static JsonNode validated(JsonNode message, int id) throws IOException {
        if (message.path("id").asInt(-1) != id || !message.path("result").isObject() || message.has("error")) {
            throw new IOException("INDmoney MCP returned an invalid result.");
        }
        return message.path("result");
    }

    static final class Unauthorized extends IOException {}
}
