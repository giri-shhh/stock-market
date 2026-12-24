package com.markews.data_ingestion.service;

import com.markews.data_ingestion.config.CoinDcxProperties;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

class BitcoinMarketStreamServiceTest {

    @ParameterizedTest
    @ValueSource(classes = {IOException.class, IllegalStateException.class})
    void dropsFailedSubscriberWithoutCompletingItsRequest(Class<? extends Throwable> failure) throws IOException {
        var properties = mock(CoinDcxProperties.class);
        when(properties.cache()).thenReturn(new CoinDcxProperties.Cache(100, 500, 0, 16));
        var metrics = new SimpleMeterRegistry();
        var stream = new BitcoinMarketStreamService(new BitcoinMarketCache(metrics), properties, metrics);
        try {
            var emitter = mock(SseEmitter.class);
            var subscribers = new HashSet<>(Set.of(emitter));
            doThrow(failure).when(emitter).send(any(SseEmitter.SseEventBuilder.class));

            ReflectionTestUtils.invokeMethod(stream, "send", subscribers, emitter, "quote", "first");
            ReflectionTestUtils.invokeMethod(stream, "send", subscribers, emitter, "quote", "queued");

            assertThat(subscribers).isEmpty();
            verify(emitter).send(any(SseEmitter.SseEventBuilder.class));
            verifyNoMoreInteractions(emitter);
        } finally {
            stream.shutdown();
            metrics.close();
        }
    }
}
