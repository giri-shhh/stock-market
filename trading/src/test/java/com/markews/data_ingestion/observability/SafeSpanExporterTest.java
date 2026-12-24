package com.markews.data_ingestion.observability;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.data.StatusData;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SafeSpanExporterTest {
    @Test
    void keepsMethodAndStatusWithoutTransportOrExceptionDetails() {
        SpanData input = mock(SpanData.class);
        when(input.getKind()).thenReturn(SpanKind.CLIENT);
        when(input.getName()).thenReturn("GET /account/private-data");
        when(input.getAttributes()).thenReturn(Attributes.builder().put("method", "GET")
                .put("url.full", "https://provider/?token=private-data").put("error", "private-data").build());
        when(input.getStatus()).thenReturn(StatusData.create(StatusCode.ERROR, "private-data"));
        var safe = SafeSpanExporter.sanitize(input);
        assertThat(safe.getName()).isEqualTo("http.client");
        assertThat(safe.getAttributes().toString()).contains("GET").doesNotContain("private-data");
        assertThat(safe.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(safe.getStatus().getDescription()).isEmpty();
        assertThat(safe.getEvents()).isEmpty();
        assertThat(safe.getLinks()).isEmpty();
    }
}
