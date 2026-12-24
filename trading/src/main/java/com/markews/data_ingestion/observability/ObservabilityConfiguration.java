package com.markews.data_ingestion.observability;

import io.micrometer.core.instrument.Meter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.config.MeterFilter;
import io.micrometer.observation.ObservationRegistry;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import java.util.List;
import java.util.Set;
import org.springframework.boot.micrometer.tracing.opentelemetry.autoconfigure.SpanExporters;
import org.springframework.data.mongodb.observability.ContextProviderFactory;
import org.springframework.core.task.support.ContextPropagatingTaskDecorator;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.mongodb.autoconfigure.MongoClientSettingsBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;

@Configuration(proxyBeanMethods = false)
@Profile("observability")
public class ObservabilityConfiguration {
    @Bean
    @ConditionalOnProperty(name = "market.observability.enabled", matchIfMissing = true)
    MarketMetrics marketMetrics(MeterRegistry registry, ObservationRegistry observations,
            @Value("${market.observability.benchmarks:}") Set<String> benchmarks) {
        return new MarketMetrics(registry, observations, benchmarks);
    }

    @Bean
    @ConditionalOnProperty(name = "market.observability.enabled", matchIfMissing = true)
    ScheduledJobMetrics scheduledJobMetrics(MeterRegistry registry) {
        return new ScheduledJobMetrics(registry);
    }

    @Bean
    @ConditionalOnProperty(name = "market.observability.enabled", matchIfMissing = true)
    MongoClientSettingsBuilderCustomizer marketDatabaseMetrics(MeterRegistry registry, ObservationRegistry observations) {
        var listener = new DatabaseMetrics(registry, observations);
        return builder -> builder.contextProvider(ContextProviderFactory.create(observations)).addCommandListener(listener);
    }

    @Bean
    @ConditionalOnProperty(name = "management.tracing.export.enabled", havingValue = "true")
    SpanExporters sanitizedExporters(List<SpanExporter> exporters) {
        return SpanExporters.of(new SafeSpanExporter(SpanExporter.composite(exporters)));
    }

    @Bean
    ContextPropagatingTaskDecorator observationTaskDecorator() {
        return new ContextPropagatingTaskDecorator();
    }

    @Bean
    MeterFilter marketCardinalityGuard() {
        // Domain timers already measure custom spans. Do not export a second timer with varying tag keys.
        return MeterFilter.deny(id -> id.getName().startsWith("market.flow")
                || id.getTag("pair") != null || id.getTag("symbol") != null);
    }

    @Bean
    MeterFilter normalizeLabels() {
        return new MeterFilter() {
            @Override
            public Meter.Id map(Meter.Id id) {
                if (id.getName().startsWith("http.client.requests")) {
                    // Some providers construct fully expanded URLs, including credentials.
                    return id.withTag(io.micrometer.core.instrument.Tag.of("uri", "external"));
                }
                if ("market_data_persistence_failure_total".equals(id.getName()) && id.getTag("reason") == null) {
                    return id.withTag(io.micrometer.core.instrument.Tag.of("reason", "write"));
                }
                return id;
            }
        };
    }
}
