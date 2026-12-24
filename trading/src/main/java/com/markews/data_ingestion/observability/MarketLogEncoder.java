package com.markews.data_ingestion.observability;

import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.encoder.EncoderBase;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/** Emit application templates only. Arguments, arbitrary MDC, provider bodies and exception text are untrusted. */
public final class MarketLogEncoder extends EncoderBase<ILoggingEvent> {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Pattern PRIVATE = Pattern.compile(
            "(?i)authorization|bearer|basic\\s|api[-_ ]?key|token|secret|password|credential|cookie|sessionid"
            + "|account|portfolio|holdings|balance|profit|loss|order[-_ ]?id|broker|pin\\b|://|@|eyJ[\\w-]+\\.");
    private static final Pattern ID = Pattern.compile("[a-fA-F0-9]{16,32}");
    private static final String[] PROVIDERS = {"coindcx", "upstox", "alpaca", "delta", "groww", "indmoney",
            "marketaux", "newsdata", "mfnav", "fred", "twelvedata", "eia", "bls", "whatsapp"};
    private final Window[] windows = new Window[1024];
    private String application = "data-ingestion";
    private String environment = "local";
    private int perMinute = 12;

    public void setApplication(String value) { application = value; }
    public void setEnvironment(String value) { environment = value; }
    public void setPerMinute(int value) { perMinute = Math.max(1, value); }

    private static final class Window {
        long minute;
        int hash, count;
    }

    // Called by the asynchronous appender's single consumer. Keep even the suppression state bounded.
    private int suppressed(int hash, long minute) {
        int slot = hash & (windows.length - 1);
        Window window = windows[slot];
        if (window == null || window.hash != hash || window.minute != minute) {
            int skipped = window == null || window.hash != hash ? 0 : Math.max(0, window.count - perMinute);
            window = windows[slot] = new Window();
            window.hash = hash;
            window.minute = minute;
            window.count = 1;
            return skipped;
        }
        return ++window.count > perMinute ? -1 : 0;
    }

    private static String id(String value) {
        return value != null && ID.matcher(value).matches() ? value : "";
    }

    private static String provider(String source) {
        String name = source.toLowerCase(Locale.ROOT);
        for (String provider : PROVIDERS) if (name.contains(provider)) return provider;
        return "";
    }

    @Override
    public byte[] encode(ILoggingEvent event) {
        String logger = event.getLoggerName();
        String operation = logger.substring(logger.lastIndexOf('.') + 1);
        String template = event.getMessage();
        String message = !logger.startsWith("com.markews.") ? "Framework event"
                : template == null || template.length() > 512 || PRIVATE.matcher(template).find()
                ? "[redacted]" : template.replace("{}", "[masked]");
        String exception = event.getThrowableProxy() == null ? "" : event.getThrowableProxy().getClassName();
        int skipped = suppressed(java.util.Objects.hash(logger, event.getLevel(), message, exception),
                event.getTimeStamp() / 60000);
        if (skipped < 0) return new byte[0];
        var mdc = event.getMDCPropertyMap();
        var trace = id(mdc.get("traceId"));
        var fields = new LinkedHashMap<String, Object>();
        fields.put("timestamp", Instant.ofEpochMilli(event.getTimeStamp()).toString());
        fields.put("level", event.getLevel().toString());
        fields.put("application", application);
        fields.put("environment", environment);
        fields.put("logger", logger);
        fields.put("thread", event.getThreadName());
        fields.put("traceId", trace);
        fields.put("spanId", id(mdc.get("spanId")));
        fields.put("correlationId", trace.isEmpty() ? id(mdc.get("correlationId")) : trace);
        fields.put("provider", provider(operation + " " + message));
        fields.put("operation", operation);
        fields.put("message", message);
        fields.put("exception", exception);
        if (skipped > 0) fields.put("suppressed", skipped);
        return (JSON.writeValueAsString(fields) + "\n").getBytes(StandardCharsets.UTF_8);
    }

    @Override public byte[] headerBytes() { return null; }
    @Override public byte[] footerBytes() { return null; }
}
