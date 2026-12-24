package com.markews.data_ingestion.observability;

import com.markews.data_ingestion.client.CoinDcxMarket;
import com.markews.data_ingestion.client.CoinDcxRestClient;
import com.markews.data_ingestion.config.CoinDcxProperties;
import com.markews.data_ingestion.service.BitcoinMarketStreamService;
import com.markews.data_ingestion.service.CoinDcxMarketResolver;
import com.markews.data_ingestion.service.SpotMarketService;
import com.mongodb.event.CommandFailedEvent;
import com.mongodb.event.CommandSucceededEvent;
import io.micrometer.observation.ObservationRegistry;
import java.math.BigDecimal;
import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.scheduling.support.ScheduledTaskObservationContext;
import org.springframework.web.reactive.function.client.ClientResponse;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class MarketMetricsTest {
    private final PrometheusMeterRegistry registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
    private final MarketMetrics metrics = new MarketMetrics(registry, ObservationRegistry.create(), Set.of("NIFTY50", "invalid"));

    @Test
    void exportsContractAndKeepsMetersBounded() throws Exception {
        new DatabaseMetrics(registry, ObservationRegistry.NOOP);
        var jobs = new ScheduledJobMetrics(registry);
        var context = new ScheduledTaskObservationContext(this, getClass().getDeclaredMethod("exportsContractAndKeepsMetersBounded"));
        jobs.onStart(context);
        assertThat(registry.get("market.job.running").gauge().value()).isOne();
        context.setComplete(true);
        jobs.onStop(context);
        assertThat(registry.get("market.job.running").gauge().value()).isZero();
        assertThat(registry.get("market.job.last.success.timestamp.seconds").gauge().value()).isPositive();
        jobs.onStart(context);
        context.setError(new IllegalStateException());
        jobs.onStop(context);
        assertThat(registry.get("market.job.failures").counter().count()).isOne();

        var feed = metrics.upstox;
        feed.open(4, 5);
        assertThat(gauge("market.active.subscriptions")).isEqualTo(5);
        feed.close();
        feed.close();
        assertThat(gauge("market.active.subscriptions")).isZero();
        feed.open(4, 5);
        assertThat(counter("market.websocket.reconnects", "upstox")).isOne();
        int count = registry.getMeters().size();
        for (int i = 0; i < 1000; i++) {
            metrics.benchmark("test-" + i);
            feed.finish(feed.begin(Instant.now()), i % 2 == 0);
        }
        metrics.benchmark("nifty-50");
        assertThat(registry.getMeters()).hasSize(count);
        assertThat(counter("market.ticks.processed", "upstox")).isEqualTo(500);
        assertThat(counter("market.ticks.dropped", "upstox")).isEqualTo(500);
        assertThat(gauge("market.feed.age.seconds")).isNotNaN();
        assertThat(registry.get("market.tick.processing").tag("provider", "upstox").timer().count()).isEqualTo(1000);
        assertThat(registry.get("market.benchmark.age.seconds").gauges()).hasSize(1);
        var scrape = registry.scrape();
        assertThat(scrape).doesNotContain("test-", "invalid", "symbol=", "pair=");
        var samples = scrape.lines().filter(line -> !line.startsWith("#"))
                .map(line -> line.split("[{ ]", 2)[0].replaceFirst("_(count|sum|max)$", ""))
                .collect(Collectors.toSet());
        assertThat(samples).contains(
                "market_ticks_received_total",
                "market_ticks_processed_total",
                "market_ticks_dropped_total",
                "market_ticks_duplicate_total",
                "market_ticks_out_of_order_total",
                "market_tick_processing_seconds",
                "market_feed_age_seconds",
                "market_feed_last_received_timestamp_seconds",
                "market_feed_latency_seconds",
                "market_active_subscriptions",
                "market_instruments_tracked",
                "market_websocket_connected",
                "market_websocket_connections_total",
                "market_websocket_disconnects_total",
                "market_websocket_reconnects_total",
                "market_websocket_messages_received_total",
                "market_websocket_messages_sent_total",
                "market_websocket_errors_total",
                "market_websocket_active_clients",
                "market_sse_active_connections",
                "market_broadcast_duration_seconds",
                "market_pending_messages",
                "market_provider_requests_total",
                "market_provider_errors_total",
                "market_provider_latency_seconds",
                "market_provider_rate_limit_total",
                "market_provider_timeouts_total",
                "market_provider_retries_total",
                "market_provider_available",
                "market_candles_generated_total",
                "market_candles_updated_total",
                "market_candles_missing_total",
                "market_candles_backfilled_total",
                "market_candle_generation_seconds",
                "market_candle_last_update_timestamp_seconds",
                "market_option_chain_refresh_seconds",
                "market_option_chain_age_seconds",
                "market_option_chain_refresh_total",
                "market_option_chain_errors_total",
                "market_option_chain_strikes",
                "market_greeks_calculation_seconds",
                "market_pcr_calculation_seconds",
                "market_indicator_calculation_seconds",
                "market_indicator_calculations_total",
                "market_indicator_errors_total",
                "market_database_operation_seconds",
                "market_database_errors_total",
                "market_cache_hits_total",
                "market_cache_misses_total",
                "market_cache_evictions_total",
                "market_cache_entries",
                "market_batch_write_seconds",
                "market_job_execution_seconds",
                "market_job_executions_total",
                "market_job_failures_total",
                "market_job_last_success_timestamp_seconds",
                "market_job_running",
                "market_news_received_total",
                "market_news_duplicates_total",
                "market_news_ingestion_seconds",
                "market_ipo_refresh_seconds",
                "market_rhp_download_total",
                "market_rhp_processing_seconds",
                "market_rhp_processing_errors_total");
    }

    @Test
    void measuresEachSubscriptionAndPreservesProviderStateOnCancel() {
        var filter = metrics.alpacaApi.filter();
        var success = filter.filter(null, req -> Mono.just(ClientResponse.create(HttpStatus.OK).build()));
        assertThat(counter("market.provider.requests", "alpaca")).isZero();
        success.block();
        success.block();
        assertThat(registry.get("market.provider.available").tag("provider", "alpaca").gauge().value()).isOne();
        filter.filter(null, req -> Mono.never()).subscribe().dispose();
        assertThat(registry.get("market.provider.available").tag("provider", "alpaca").gauge().value()).isOne();
        assertThat(registry.get("market.provider.latency").tags("provider", "alpaca", "status", "cancelled")
                .timer().count()).isOne();
        filter.filter(null, req -> Mono.just(ClientResponse.create(HttpStatus.TOO_MANY_REQUESTS).build())).block();
        assertThat(registry.get("market.provider.available").tag("provider", "alpaca").gauge().value()).isZero();
        assertThatThrownBy(() -> filter.filter(null, req -> Mono.error(new TimeoutException())).block())
                .hasCauseInstanceOf(TimeoutException.class);
        assertThat(counter("market.provider.timeouts", "alpaca")).isOne();
        assertThat(counter("market.provider.errors", "alpaca")).isEqualTo(2);
        assertThat(counter("market.provider.rate.limit", "alpaca")).isOne();
        assertThat(counter("market.provider.requests", "alpaca")).isEqualTo(5);
    }

    @Test
    void reactiveDurationsStopOnceForAllTerminalSignals() {
        var error = new IllegalArgumentException();
        metrics.batch(Mono.empty()).block();
        metrics.batch(Mono.never()).subscribe().dispose();
        assertThatThrownBy(() -> metrics.batch(Mono.error(error)).block()).isSameAs(error);
        assertThat(metrics.batchWrite.count()).isEqualTo(3);
        metrics.alpacaApi.pagination(Flux.just(1, 2)).blockLast();
        metrics.alpacaApi.pagination(Flux.never()).subscribe().dispose();
        assertThatThrownBy(() -> metrics.alpacaApi.pagination(Flux.error(error)).blockLast()).isSameAs(error);
        assertThat(registry.get("market.provider.pagination").tag("provider", "alpaca").timer().count()).isEqualTo(3);
    }

    @Test
    void realSpotUpdatesCountRejectedTicksWithoutChangingPrices() {
        var config = mock(CoinDcxProperties.class);
        when(config.spot()).thenReturn(new CoinDcxProperties.Spot(List.of(), List.of(), 90000));
        var rest = mock(CoinDcxRestClient.class);
        var resolver = new CoinDcxMarketResolver(rest, config);
        var service = new SpotMarketService(resolver, rest, mock(BitcoinMarketStreamService.class), config);
        ReflectionTestUtils.setField(service, "telemetry", metrics);
        var instrument = new CoinDcxMarket("BTCINR", "I-BTC_INR", true);
        var now = Instant.now();
        service.connection(true);
        service.socketPrice(instrument, BigDecimal.ONE, now, now);
        service.socketPrice(instrument, BigDecimal.TEN, now, now);
        service.socketPrice(instrument, BigDecimal.TEN, now.minusSeconds(1), now);
        assertThat(service.snapshot(instrument).quote().lastPrice()).isEqualTo(BigDecimal.ONE);
        assertThat(counter("market.ticks.received", "coindcx")).isEqualTo(3);
        assertThat(counter("market.ticks.processed", "coindcx")).isOne();
        assertThat(counter("market.ticks.duplicate", "coindcx")).isOne();
        assertThat(counter("market.ticks.out.of.order", "coindcx")).isOne();
        assertThat(counter("market.ticks.dropped", "coindcx")).isEqualTo(2);
    }

    @Test
    void usesOnlyKnownMongoCommandsAndKeepsDurationsOnFailure() {
        var listener = new DatabaseMetrics(registry, ObservationRegistry.NOOP);
        var success = mock(CommandSucceededEvent.class);
        when(success.getCommandName()).thenReturn("find");
        when(success.getElapsedTime(TimeUnit.NANOSECONDS)).thenReturn(300L);
        listener.commandSucceeded(success);
        var error = mock(CommandFailedEvent.class);
        when(error.getCommandName()).thenReturn("unknown-command");
        when(error.getElapsedTime(TimeUnit.NANOSECONDS)).thenReturn(900L);
        listener.commandFailed(error);
        assertThat(registry.get("market.database.operation").tag("operation", "find").timer()
                .totalTime(TimeUnit.NANOSECONDS)).isEqualTo(300);
        assertThat(registry.get("market.database.operation").tag("operation", "other").timer().count()).isOne();
        assertThat(registry.get("market.database.errors").tag("operation", "other").counter().count()).isOne();
        assertThat(registry.scrape()).doesNotContain("unknown-command");
    }

    @Test
    void failedRefreshKeepsLastUsableStrikeCount() {
        metrics.upstoxOptions.record(System.nanoTime(), 24);
        metrics.upstoxOptions.record(System.nanoTime(), -1);
        assertThat(gauge("market.option.chain.strikes")).isEqualTo(24);
        assertThat(counter("market.option.chain.errors", "upstox")).isOne();
        assertThat(gauge("market.option.chain.age.seconds")).isNotNaN();
        assertThatThrownBy(() -> metrics.technicals(() -> { throw new IllegalArgumentException(); }))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(registry.get("market.indicator.errors").counter().count()).isOne();
        assertThat(registry.get("market.indicator.calculation").timer().count()).isOne();
    }

    @Test
    void limitsCandleIntervalsAndReportsSessionAndLastSuccess() {
        int size = registry.getMeters().size();
        for (int i = 0; i < 1000; i++) metrics.candle(System.nanoTime(), true, "unknown-" + i);
        assertThat(registry.getMeters()).hasSize(size);
        assertThat(registry.get("market.candles.generated").tag("interval", "other").counter().count()).isEqualTo(1000);
        metrics.session(MarketMetrics.Session.NSE, () -> 1);
        assertThat(registry.get("market.session.open").tag("exchange", "NSE").gauge().value()).isOne();
        var last = registry.get("market.provider.last.success.timestamp.seconds").tag("provider", "alpaca").gauge();
        assertThat(last.value()).isNaN();
        metrics.alpacaApi.filter().filter(null, req -> Mono.just(ClientResponse.create(HttpStatus.OK).build())).block();
        double success = last.value();
        assertThat(success).isPositive();
        metrics.alpacaApi.filter().filter(null, req -> Mono.error(new TimeoutException())).onErrorComplete().block();
        assertThat(last.value()).isEqualTo(success);
    }

    private double gauge(String name) {
        return registry.get(name).tag("provider", "upstox").gauge().value();
    }

    private double counter(String name, String provider) {
        return registry.get(name).tag("provider", provider).counter().count();
    }
}
