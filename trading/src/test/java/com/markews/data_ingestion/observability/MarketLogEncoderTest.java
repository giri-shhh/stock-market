package com.markews.data_ingestion.observability;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.LoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxy;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;

class MarketLogEncoderTest {
    @Test
    void stripsArgumentsSecretsAndExceptionDetailsBeforeWritingJson() {
        var encoder = new MarketLogEncoder();
        encoder.setPerMinute(1);
        var event = new LoggingEvent();
        event.setLoggerName("com.markews.UpstoxClient");
        event.setLevel(Level.WARN);
        event.setMessage("Provider failed {}");
        event.setArgumentArray(new Object[]{"private-data"});
        event.setThrowableProxy(new ThrowableProxy(new IllegalStateException("private-data")));
        event.setTimeStamp(1000);
        event.setMDCPropertyMap(Map.of("traceId", "1234567812345678", "extra", "private-data"));
        var line = new String(encoder.encode(event), StandardCharsets.UTF_8);
        assertThat(line).contains("IllegalStateException", "upstox", "1234567812345678").doesNotContain("private-data");
        assertThat(JsonMapper.builder().build().readTree(line).path("message").asString()).isEqualTo("Provider failed [masked]");
        assertThat(encoder.encode(event)).isEmpty();
        event.setTimeStamp(61000);
        assertThat(new String(encoder.encode(event), StandardCharsets.UTF_8)).contains("\"suppressed\":1");
        for (String field : new String[]{"apiKey", "access_token", "refreshToken", "Authorization", "password",
                "balance", "broker", "account", "pin", "portfolio", "https://example.org"}) {
            event = new LoggingEvent();
            event.setLevel(Level.INFO);
            event.setMDCPropertyMap(Map.of());
            event.setLoggerName("com.markews.Test");
            event.setMessage(field + "=private-data");
            event.setTimeStamp((long) field.hashCode() * 60000);
            assertThat(new String(encoder.encode(event), StandardCharsets.UTF_8)).contains("[redacted]").doesNotContain("private-data");
        }
    }
}
