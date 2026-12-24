package com.markews.data_ingestion.fred;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationHandler;
import io.micrometer.observation.ObservationRegistry;
import java.io.IOException;
import java.math.BigDecimal;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class FredClientTest {
    static final String KEY = "synthetic-fred-api-key";
    private static final LocalDate FROM = LocalDate.parse("2026-11-23");

    @Test
    void bindsOnlyWhenEnabledAndRequiresAKeyWhenEnabled() {
        var context = new ApplicationContextRunner().withUserConfiguration(FredClient.class)
            .withPropertyValues("fred.api-key=");
        context.run(app -> assertThat(app).doesNotHaveBean(FredClient.class));
        context.withPropertyValues("fred.enabled=true").run(app ->
            assertThat(app.getStartupFailure()).hasRootCauseMessage("FRED_API_KEY is required when FRED_ENABLED is true"));
        context.withPropertyValues("fred.enabled=true", "fred.api-key=" + KEY)
            .run(app -> assertThat(app).hasSingleBean(FredClient.class));
    }

    @Test
    void requestsDailyObservationsAndPreservesZeroAndNegativeValuesWithoutTracingTheUrl() {
        var registry = ObservationRegistry.create();
        registry.observationConfig().observationHandler(new ObservationHandler<Observation.Context>() {
            @Override
            public boolean supportsContext(Observation.Context context) {
                return true;
            }

            @Override
            public void onStart(Observation.Context context) {
                throw new AssertionError("FRED HTTP traces must be disabled");
            }
        });
        var builder = RestClient.builder().observationRegistry(registry);
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(url(FredSeries.T10Y2Y, FROM))).andExpect(method(HttpMethod.GET))
            .andRespond(withSuccess("""
                {"count":3,"observations":[
                    {"date":"2026-11-23","value":"-0.12"},
                    {"date":"2026-11-24","value":"."},
                    {"date":"2026-11-25","value":"0.00"}]}
                """, MediaType.APPLICATION_JSON));

        var observations = new FredClient(builder, KEY).fetch(FredSeries.T10Y2Y, FROM);

        assertThat(observations).containsExactly(
            new FredSeries.Observation(FROM, new BigDecimal("-0.12")),
            new FredSeries.Observation(FROM.plusDays(2), new BigDecimal("0.00")));
        server.verify();
    }

    @Test
    void keepsResponseBodiesAndTransportCausesOutOfExceptions() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var url = url(FredSeries.DGS10, FROM);
        server.expect(requestTo(url)).andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS).body(KEY));
        server.expect(requestTo(url)).andRespond(withException(new IOException(url)));
        server.expect(requestTo(url)).andRespond(withSuccess(
            "{\"count\":1,\"observations\":[{\"date\":\"" + KEY + "\",\"value\":\"4.20\"}]}",
            MediaType.APPLICATION_JSON));
        var client = new FredClient(builder, KEY);

        assertThatThrownBy(() -> client.fetch(FredSeries.DGS10, FROM))
            .isInstanceOf(FredClient.RequestFailure.class).hasMessage("FRED returned HTTP 429").hasNoCause();
        for (int attempt = 0; attempt < 2; attempt++) {
            assertThatThrownBy(() -> client.fetch(FredSeries.DGS10, FROM))
                .isInstanceOf(FredClient.RequestFailure.class)
                .hasMessage("FRED request or response could not be processed").hasNoCause();
        }
        server.verify();
    }

    static String url(FredSeries series, LocalDate from) {
        return "https://api.stlouisfed.org/fred/series/observations?series_id=" + series.name()
            + "&api_key=" + KEY + "&file_type=json&observation_start=" + from + "&sort_order=asc";
    }
}
