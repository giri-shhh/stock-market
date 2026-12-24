package com.markews.data_ingestion.portfolio;

import static com.markews.data_ingestion.portfolio.PortfolioData.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

@Component
public class PortfolioAccess {
    static final String PIN_HEADER = "X-Portfolio-Pin";
    public static final String SESSION_HEADER = "X-Portfolio-Session";
    private static final Pattern PIN = Pattern.compile("[0-9]{4}");
    private static final Pattern SESSION_TOKEN = Pattern.compile("[a-zA-Z0-9_-]{43}");
    private static final Duration ATTEMPT_WINDOW = Duration.ofMinutes(15);
    private static final Duration SESSION_LIFETIME = Duration.ofHours(8);
    private static final int MAX_FAILED_ATTEMPTS = 5;
    private static final int MAX_SESSIONS_PER_OWNER = 16;

    record Connection(Broker provider, String accountId, String tokenEnv, String secretEnv,
            GrowwCredentials.Mode growwAuth) {
        Connection {
            if (provider == Broker.GROWW) {
                if (growwAuth == null) growwAuth = GrowwCredentials.Mode.ACCESS_TOKEN;
                if (tokenEnv == null) tokenEnv = growwAuth.tokenEnv;
                if (secretEnv == null) secretEnv = growwAuth.secretEnv;
            }
        }

        Account account() { return new Account(provider, accountId); }
    }

    record Settings(String pinEnv, List<Connection> accounts) {}
    record Owner(String id, boolean demo, List<Connection> accounts) {}
    record Unlock(String token, long expiresInSeconds, String ownerKey) {
        @Override
        public String toString() {
            return "Unlock[expiresInSeconds=" + expiresInSeconds + "]";
        }
    }
    private record Session(Owner owner, Instant expiresAt) {}

    private final Map<Owner, byte[]> pins = new LinkedHashMap<>();
    private final Map<String, Session> sessions = new LinkedHashMap<>();
    private final ArrayDeque<Instant> failedAttempts = new ArrayDeque<>();
    private final SecureRandom random = new SecureRandom();
    private final Environment environment;
    private final Clock clock;

    @Autowired
    PortfolioAccess(JsonMapper mapper, Environment environment,
            @Value("${portfolio.owners-json:{}}") String configuration,
            @Value("${portfolio.demo.enabled:false}") boolean demo,
            @Value("${portfolio.demo.pin:}") String demoPin) {
        this(mapper, environment, configuration, demo, demoPin, Clock.systemUTC());
    }

    PortfolioAccess(JsonMapper mapper, Environment environment, String configuration, boolean demo, String demoPin, Clock clock) {
        this.environment = environment;
        this.clock = clock;
        var config = mapper.readValue(configuration, new tools.jackson.core.type.TypeReference<Map<String, Settings>>() {});
        var distinctPins = new HashSet<String>();
        var growwSecrets = new HashSet<String>();
        var growwCredentials = new HashSet<String>();
        config.forEach((id, settings) -> {
            require(id.matches("[a-zA-Z0-9_-]{1,64}") && !id.startsWith("portfolio-demo"),
                    "Invalid portfolio owner configuration.");
            require(settings.pinEnv != null, "Each portfolio owner requires a pinEnv setting.");
            validateEnvironmentName(settings.pinEnv);
            String pin = environment.getProperty(settings.pinEnv, "");
            require(PIN.matcher(pin).matches() && distinctPins.add(pin), "Portfolio owners require distinct four-digit PINs.");
            var accounts = configuredAccounts(mapper, id, settings);
            require(accounts.size() <= 24, "A portfolio owner can configure up to 24 broker connections.");
            var unique = new HashSet<Account>();
            for (var account : accounts) {
                require(unique.add(account.account()), "Duplicate portfolio account configuration.");
                validateEnvironmentName(account.tokenEnv);
                validateEnvironmentName(account.secretEnv);
                if (account.provider == Broker.GROWW) {
                    require(growwSecrets.add(account.tokenEnv), "Groww accounts require distinct credential settings.");
                    String token = credential(account.tokenEnv);
                    require(token.isEmpty() || growwCredentials.add(fingerprint(token)),
                            "Groww accounts require distinct credentials.");
                }
            }
            pins.put(new Owner(id, false, accounts), digest(pin));
        });
        if (demo) {
            require(environment.acceptsProfiles(Profiles.of("dev & !prod")) && PIN.matcher(demoPin).matches(),
                    "Portfolio demo requires the dev profile and a four-digit demo PIN.");
            require(distinctPins.add(demoPin), "Demo and live PINs must be distinct.");
            pins.put(new Owner("portfolio-demo-local", true, List.of()), digest(demoPin));
        }
    }

    synchronized Unlock unlock(String pin) {
        if (pin == null || !PIN.matcher(pin).matches()) throw invalidPin();
        var now = clock.instant();
        var cutoff = now.minus(ATTEMPT_WINDOW);
        while (!failedAttempts.isEmpty() && !failedAttempts.getFirst().isAfter(cutoff)) {
            failedAttempts.removeFirst();
        }
        // A shared limit also covers requests spread across multiple source addresses and proxies.
        if (failedAttempts.size() >= MAX_FAILED_ATTEMPTS) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many PIN attempts. Try again in 15 minutes.");
        }
        var candidate = digest(pin);
        for (var entry : pins.entrySet()) {
            if (MessageDigest.isEqual(entry.getValue(), candidate)) return openSession(entry.getKey(), now);
        }
        failedAttempts.addLast(now);
        throw invalidPin();
    }

    private static ResponseStatusException invalidPin() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Enter a valid four-digit portfolio PIN.");
    }

    private Unlock openSession(Owner owner, Instant now) {
        sessions.values().removeIf(session -> !now.isBefore(session.expiresAt));
        var existing = sessions.entrySet().stream().filter(entry -> entry.getValue().owner.equals(owner)).toList();
        if (existing.size() >= MAX_SESSIONS_PER_OWNER) sessions.remove(existing.getFirst().getKey());

        var bytes = new byte[32];
        random.nextBytes(bytes);
        var token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        sessions.put(fingerprint(token), new Session(owner, now.plus(SESSION_LIFETIME)));
        return new Unlock(token, SESSION_LIFETIME.toSeconds(), ownerKey(owner));
    }

    synchronized Owner authenticate(String token) {
        if (token != null && SESSION_TOKEN.matcher(token).matches()) {
            var key = fingerprint(token);
            var session = sessions.get(key);
            if (session != null && clock.instant().isBefore(session.expiresAt)) return session.owner;
            sessions.remove(key);
        }
        throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Unlock your portfolio to start a new session.");
    }

    public List<String> journalAccounts(String token) {
        return authenticate(token).accounts().stream()
                .map(account -> account.provider().name() + ":" + account.accountId()).distinct().toList();
    }

    public String authenticateOwner(String token) {
        return ownerKey(authenticate(token));
    }

    public void requireDocumentAdmin(String token, java.util.Set<String> adminOwners) {
        requireAdmin(token, adminOwners, "IPO document");
    }

    public void requireAdmin(String token, java.util.Set<String> adminOwners, String scope) {
        Owner owner = authenticate(token);
        if (owner.demo() || adminOwners == null || !adminOwners.contains(owner.id())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, scope + " administrator access required.");
        }
    }

    static String ownerKey(Owner owner) {
        return fingerprint("market-pulse-owner:" + owner.id());
    }

    synchronized long remainingMillis(String token) {
        authenticate(token);
        return java.time.Duration.between(clock.instant(), sessions.get(fingerprint(token)).expiresAt()).toMillis();
    }

    synchronized void lock(String token) {
        if (token != null && SESSION_TOKEN.matcher(token).matches()) sessions.remove(fingerprint(token));
    }

    List<Owner> owners() { return List.copyOf(pins.keySet()); }

    private List<Connection> configuredAccounts(JsonMapper mapper, String ownerId, Settings settings) {
        var accounts = settings.accounts == null ? List.<Connection>of() : List.copyOf(settings.accounts);
        // The dev profile can load an existing owner JSON from private INDmoney settings.
        if (environment.acceptsProfiles(Profiles.of("dev & !prod"))
                && ownerId.equals(environment.getProperty("portfolio.groww.local-owner-id"))
                && accounts.stream().noneMatch(connection -> connection.provider == Broker.GROWW)) {
            var configured = environment.getRequiredProperty("portfolio.groww.local-account-json");
            var account = mapper.readValue(configured, Connection.class);
            require(account.provider == Broker.GROWW, "Invalid local Groww account configuration.");
            var combined = new ArrayList<>(accounts);
            combined.add(account);
            return List.copyOf(combined);
        }
        return accounts;
    }

    String credential(String name) {
        return name == null ? "" : environment.getProperty(name, "").trim();
    }

    GrowwCredentials growwCredentials(Connection connection) {
        return new GrowwCredentials(connection.growwAuth(), credential(connection.tokenEnv()),
                credential(connection.secretEnv()));
    }

    private static void validateEnvironmentName(String name) {
        require(name == null || name.matches("[A-Z][A-Z0-9_]{1,100}"), "Invalid credential environment variable.");
    }

    static byte[] digest(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    static String fingerprint(String value) {
        return HexFormat.of().formatHex(digest(value));
    }
}
