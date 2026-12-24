package com.markews.data_ingestion.observability;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.trace.data.DelegatingSpanData;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.LinkData;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.data.StatusData;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import java.util.Collection;
import java.util.List;
import java.util.Set;

/** Sanitize on the SDK batch worker, before OTLP serialization (including exception events). */
record SafeSpanExporter(SpanExporter delegate) implements SpanExporter {
    private static final Set<String> ALLOWED = Set.of("method", "status", "outcome", "provider", "operation",
            "http.method", "http.status_code", "http.request.method", "http.response.status_code",
            "code.function", "code.namespace", "db.system");

    @Override
    public CompletableResultCode export(Collection<SpanData> spans) {
        return delegate.export(spans.stream().map(SafeSpanExporter::sanitize).toList());
    }

    static SpanData sanitize(SpanData data) {
        return new DelegatingSpanData(data) {
            @Override public String getName() {
                if (getKind() == SpanKind.CLIENT) return "http.client";
                if (getKind() == SpanKind.SERVER) return "http.server";
                return super.getName();
            }
            @Override public Attributes getAttributes() {
                return super.getAttributes().toBuilder().removeIf(key -> !ALLOWED.contains(key.getKey())).build();
            }
            @Override public StatusData getStatus() { return StatusData.create(super.getStatus().getStatusCode(), ""); }
            @Override public List<EventData> getEvents() { return List.of(); }
            @Override public List<LinkData> getLinks() { return List.of(); }
        };
    }

    @Override public CompletableResultCode flush() { return delegate.flush(); }
    @Override public CompletableResultCode shutdown() { return delegate.shutdown(); }
}
