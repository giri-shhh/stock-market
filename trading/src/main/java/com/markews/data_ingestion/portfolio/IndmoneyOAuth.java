package com.markews.data_ingestion.portfolio;

import com.markews.data_ingestion.observability.MarketMetrics;
import org.springframework.beans.factory.annotation.Autowired;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.mapping.Document;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.json.JsonMapper;

@Component
class IndmoneyOAuth {
    @Autowired(required = false)
    private MarketMetrics telemetry = MarketMetrics.OFF;

    static final String BASE = "https://mcp.indmoney.com";
    static final String RESOURCE = BASE + "/mcp";
    static final String SCOPE = "portfolio:read";
    static final String CALLBACK = "/api/v1/portfolio/connections/indmoney/callback";

    enum Status { UNAVAILABLE, CONSENT_REQUIRED, CONNECTED }

    record Authorization(String url) {
        @Override
        public String toString() { return "INDmoney authorization URL"; }
    }
    private record Pending(PortfolioAccess.Owner owner, Account account, String verifier, Instant expiry) {}
    private record Tokens(String accessToken, String refreshToken, Instant expiresAt) {}

    @Document("portfolio_indmoney_consents")
    record Grant(@Id String id, String owner, String sealedTokens, Instant expiresAt, boolean renewable) {}

    private final String clientId;
    private final String clientSecret;
    private final String callback;
    private final SecretKeySpec key;
    private final MongoTemplate mongo;
    private final JsonMapper json;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Pending> pending = new ConcurrentHashMap<>();
    private final Object[] tokenLocks = new Object[32];

    IndmoneyOAuth(MongoTemplate mongo, JsonMapper json,
            @Value("${portfolio.indmoney-oauth.client-id:}") String clientId,
            @Value("${portfolio.indmoney-oauth.client-secret:}") String clientSecret,
            @Value("${portfolio.indmoney-oauth.encryption-key:}") String encryptionKey,
            @Value("${portfolio.indmoney-oauth.callback-uri:http://localhost:5195/api/v1/portfolio/connections/indmoney/callback}") String callback) {
        this.mongo = mongo;
        this.json = json;
        this.clientId = clientId.trim();
        this.clientSecret = clientSecret.trim();
        this.callback = callback.trim();
        for (int i = 0; i < tokenLocks.length; i++) tokenLocks[i] = new Object();
        if (this.clientId.isEmpty() && this.clientSecret.isEmpty() && encryptionKey.isBlank()) {
            key = null;
            return;
        }
        require(!this.clientId.isEmpty() && !this.clientSecret.isEmpty() && !encryptionKey.isBlank(),
                "INDmoney OAuth requires a client ID, client secret, and encryption key.");
        byte[] decoded = Base64.getUrlDecoder().decode(encryptionKey.trim());
        require(decoded.length == 32, "INDmoney OAuth requires a 32-byte encryption key.");
        var redirect = URI.create(this.callback);
        boolean loopback = "localhost".equals(redirect.getHost()) || "127.0.0.1".equals(redirect.getHost());
        require(redirect.getHost() != null && redirect.getUserInfo() == null && redirect.getQuery() == null
                && redirect.getFragment() == null && CALLBACK.equals(redirect.getPath())
                && ("https".equals(redirect.getScheme()) || loopback && "http".equals(redirect.getScheme())),
                "Use an HTTPS INDmoney callback or a local loopback callback.");
        key = new SecretKeySpec(decoded, "AES");
    }

    @PreDestroy
    void close() { http.shutdownNow(); }

    Status status(PortfolioAccess.Owner owner, Account account) {
        if (!eligible(owner, account)) return Status.UNAVAILABLE;
        var grant = mongo.findById(id(owner, account), Grant.class);
        return grant != null && (grant.renewable() || grant.expiresAt().isAfter(Instant.now()))
                ? Status.CONNECTED : Status.CONSENT_REQUIRED;
    }

    Authorization start(PortfolioAccess.Owner owner, String accountId) {
        var account = owner.accounts().stream().map(PortfolioAccess.Connection::account)
                .filter(candidate -> candidate.key().equals(accountId) && eligible(owner, candidate))
                .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "INDmoney US connection is unavailable."));
        var now = Instant.now();
        String state = randomValue(32);
        String verifier = randomValue(48);
        synchronized (pending) {
            pending.entrySet().removeIf(entry -> !entry.getValue().expiry().isAfter(now)
                    || entry.getValue().owner().id().equals(owner.id()) && entry.getValue().account().equals(account));
            pending.put(state, new Pending(owner, account, verifier, now.plus(Duration.ofMinutes(10))));
        }
        String challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(PortfolioAccess.digest(verifier));
        return new Authorization(BASE + "/authorize?" + form(Map.of("response_type", "code", "client_id", clientId,
                "redirect_uri", callback, "scope", SCOPE, "state", state, "code_challenge", challenge,
                "code_challenge_method", "S256", "resource", RESOURCE)));
    }

    boolean complete(String state, String code) throws IOException, InterruptedException {
        if (state == null || !state.matches("[A-Za-z0-9_-]{43}")) return false;
        Pending session = pending.remove(state);
        if (session == null || !session.expiry().isAfter(Instant.now()) || code == null
                || code.isBlank() || code.length() > 4096) return false;
        String id = id(session.owner(), session.account());
        synchronized (lock(id)) {
            var tokens = exchange(Map.of("grant_type", "authorization_code", "code", code,
                    "redirect_uri", callback, "code_verifier", session.verifier()), null);
            save(id, session.owner().id(), tokens);
        }
        return true;
    }

    String accessToken(PortfolioAccess.Owner owner, Account account, String rejectedToken) throws IOException, InterruptedException {
        if (!eligible(owner, account)) throw new IOException("INDmoney consent is unavailable.");
        String id = id(owner, account);
        synchronized (lock(id)) {
            var grant = mongo.findById(id, Grant.class);
            if (grant == null) throw new IOException("INDmoney consent is required.");
            var tokens = unseal(grant);
            if (!tokens.accessToken().equals(rejectedToken) && tokens.expiresAt().isAfter(Instant.now().plusSeconds(45))) {
                return tokens.accessToken();
            }
            if (tokens.refreshToken() == null) {
                mongo.remove(grant);
                throw new IOException("INDmoney consent expired.");
            }
            try {
                tokens = exchange(Map.of("grant_type", "refresh_token", "refresh_token", tokens.refreshToken()),
                        tokens.refreshToken());
            } catch (ConsentExpired expired) {
                mongo.remove(grant);
                throw expired;
            }
            save(id, owner.id(), tokens);
            return tokens.accessToken();
        }
    }

    private boolean eligible(PortfolioAccess.Owner owner, Account account) {
        return key != null && !owner.demo() && account.broker() == Broker.INDMONEY
                && owner.accounts().stream().anyMatch(connection -> connection.account().equals(account));
    }

    private Tokens exchange(Map<String, String> fields, String existingRefresh) throws IOException, InterruptedException {
        var payload = new java.util.HashMap<>(fields);
        payload.put("client_id", clientId);
        payload.put("client_secret", clientSecret);
        payload.put("resource", RESOURCE);
        var request = HttpRequest.newBuilder(URI.create(BASE + "/token")).timeout(Duration.ofSeconds(12))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(form(payload))).build();
        var response = telemetry.indmoney.send(http, request, HttpResponse.BodyHandlers.ofString());
        var data = json.readTree(response.body());
        if (response.statusCode() != 200) {
            if ("invalid_grant".equals(data.path("error").asText())) throw new ConsentExpired();
            throw new IOException("INDmoney token request failed.");
        }
        var access = data.path("access_token").asText("");
        long lifetime = data.path("expires_in").asLong(0);
        var scope = data.path("scope").asText(SCOPE);
        if (access.isBlank() || access.length() > 12_000 || lifetime <= 0 || lifetime > 604_800
                || !"bearer".equalsIgnoreCase(data.path("token_type").asText(""))
                || !java.util.Arrays.asList(scope.split("\\s+")).contains(SCOPE)) {
            throw new IOException("INDmoney did not grant portfolio access.");
        }
        String refresh = data.path("refresh_token").asText("");
        return new Tokens(access, refresh.isBlank() ? existingRefresh : refresh, Instant.now().plusSeconds(lifetime));
    }

    private void save(String id, String owner, Tokens tokens) throws IOException {
        try {
            byte[] nonce = new byte[12];
            random.nextBytes(nonce);
            byte[] encrypted = cipher(Cipher.ENCRYPT_MODE, id, nonce).doFinal(json.writeValueAsBytes(tokens));
            var blob = java.nio.ByteBuffer.allocate(nonce.length + encrypted.length).put(nonce).put(encrypted).array();
            mongo.save(new Grant(id, owner, Base64.getEncoder().encodeToString(blob), tokens.expiresAt(), tokens.refreshToken() != null));
        } catch (GeneralSecurityException error) {
            throw new IOException("INDmoney credentials could not be secured.");
        }
    }

    private Tokens unseal(Grant grant) throws IOException {
        try {
            var payload = Base64.getDecoder().decode(grant.sealedTokens());
            return json.readValue(cipher(Cipher.DECRYPT_MODE, grant.id(), java.util.Arrays.copyOf(payload, 12))
                    .doFinal(payload, 12, payload.length - 12), Tokens.class);
        } catch (GeneralSecurityException | IllegalArgumentException error) {
            throw new IOException("INDmoney credentials could not be opened.");
        }
    }

    private Cipher cipher(int mode, String id, byte[] nonce) throws GeneralSecurityException {
        var cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, key, new GCMParameterSpec(128, nonce));
        cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    private Object lock(String id) { return tokenLocks[Math.floorMod(id.hashCode(), tokenLocks.length)]; }
    private static String id(PortfolioAccess.Owner owner, Account account) { return owner.id() + "|" + account.key(); }

    private String randomValue(int size) {
        byte[] nonce = new byte[size];
        random.nextBytes(nonce);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(nonce);
    }

    private static String form(Map<String, String> fields) {
        return fields.entrySet().stream().map(entry -> encode(entry.getKey()) + "=" + encode(entry.getValue()))
                .collect(java.util.stream.Collectors.joining("&"));
    }

    private static String encode(String value) { return URLEncoder.encode(value, StandardCharsets.UTF_8); }
    private static final class ConsentExpired extends IOException {}
}
