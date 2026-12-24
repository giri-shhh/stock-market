# Market Pulse monitoring

Run Docker Compose with Linux containers from this directory on Docker Desktop or Linux. No .env file is required. To override defaults, copy .env.example to .env before starting. Keep it private.

```sh
docker compose up -d
docker compose ps
docker compose exec -T grafana /probes/busybox cat /run/admin/password
```

Sign in to [Grafana](http://127.0.0.1:3000) as admin (or GF_SECURITY_ADMIN_USER) using that initial password. For an existing volume use the current account password. Replacing the initial secret does not reset an existing user. Open the [Command Center](http://127.0.0.1:3000/d/market-pulse/01-market-pulse-command-center).

```text
Grafana :3000 ─┬─ Prometheus :9090 ──┬─ Trading :9091 /actuator/prometheus
               │                     └─ MongoDB exporter :9216 (mongo profile)
               ├─ Loki :3100  <── logs ──┐
               └─ Tempo :3200 <── traces ┴─ Alloy :12345 <── OTLP :4317 / :4318
```

The one-shot init container creates two independent random secrets on first start. GF_SECURITY_ADMIN_PASSWORD sets Grafana's initial password only. Change it in Grafana after initial setup. MARKET_METRICS_TOKEN overrides the generated scrape token. Use a random hex token of at least 32 characters. The Docker volumes retain data and credentials through `docker compose down`. Protect Docker access. All published ports bind to IPv4 loopback. Keep the Docker network private and use TLS and an authenticated proxy for remote access. No Docker socket is mounted.

## Trading

In PowerShell from monitoring, use the same token in Trading and Prometheus.

```powershell
$env:MARKET_METRICS_TOKEN = docker compose exec -T prometheus /probes/busybox cat /scrape/token
$env:SPRING_PROFILES_ACTIVE = "dev,observability"
Set-Location ../trading
.\gradlew.bat bootRun
```

On Linux use `export MARKET_METRICS_TOKEN="$(docker compose exec -T prometheus /probes/busybox cat /scrape/token)"`, then `cd ../trading && SPRING_PROFILES_ACTIVE=dev,observability ./gradlew bootRun`. Keep the existing MongoDB and provider settings. In IntelliJ add observability alongside dev or prod and set MARKET_METRICS_TOKEN in the private run configuration. Do not share the token in logs. The regular API remains on its existing port.

Prometheus uses host.docker.internal via host-gateway by default. Allow port 9091 only from the Docker bridge in the host firewall. For an already containerized Trading service, join the external network market-pulse_monitoring in its Compose file, keep 9091 unpublished and set MARKET_TARGET=trading:9091 in monitoring/.env using the actual service name. After changing a target or token, run `docker compose up -d --force-recreate` and restart Trading with the matching token. Check [targets](http://127.0.0.1:9090/targets). A down target is expected when Trading or the profile is off.

For server metrics, set MONGODB_EXPORTER_URI to a separate least-privilege monitoring URI reachable from Docker, then use `docker compose --profile mongo up -d`. Never reuse application credentials. Set COMPOSE_PROFILES=mongo to persist the choice. The URI enables Prometheus discovery and the profile starts the exporter. To disable both, remove both variables and recreate the stack. Inspect `mongodb_up` for database connectivity.

Retention defaults are PROMETHEUS_RETENTION=15d, LOKI_RETENTION=168h (whole days, minimum 24h) and TEMPO_RETENTION=72h. These are single-node local stores. Monitor disk space and back up volumes. Alloy accepts OTLP over gRPC and HTTP. The Trading profile uses OTLP HTTP for traces and a shared log directory for JSON.

## Application configuration

The existing service uses Spring Boot 4.1.2, Java 21 and Tomcat MVC with synchronous and reactive MongoDB drivers. Its HTTP clients use JDK, Spring and Apache transports. The application has no Reactor Netty server or frontend WebSocket server. The trading API retains its owner sessions and webhook checks. The management context uses its own bearer filter.

| Variable | Default | Purpose |
| --- | --- | --- |
| SPRING_PROFILES_ACTIVE | Existing profiles | Append `observability` to opt in |
| MARKET_MANAGEMENT_PORT | 9091 | Match this port in MARKET_TARGET |
| MARKET_METRICS_TOKEN | Empty | Pass the secret from Prometheus to Trading. Missing or incorrect values return 401 for metrics and info |
| MARKET_ENVIRONMENT | local | Set explicitly per deployment |
| MARKET_SERVICE | trading | Stable service name |
| MARKET_VERSION | Gradle project version | Release label |
| MARKET_METRICS_ENABLED | true | Switch custom market meters on or off within the profile |
| MARKET_BENCHMARKS | NIFTY50,BANKNIFTY,SENSEX | Comma-separated subset of those three names. Empty disables benchmark gauges |
| MARKET_TRACING_ENABLED | true | Enable OpenTelemetry and OTLP trace export |
| MARKET_TRACE_SAMPLE | 0.01 | Sampling probability between 0 and 1 |
| MARKET_OTLP_ENDPOINT | http://127.0.0.1:4318/v1/traces | Full OTLP HTTP endpoint including path |
| MARKET_LOG_DIR | logs | Trading output directory |
| MARKET_LOG_SOURCE | ../trading/logs | Host log directory relative to monitoring Compose |
| MARKET_LOG_SIZE | 50MB | Maximum size per local log segment |
| MARKET_LOG_DAYS | 7 | Daily archive retention |
| MARKET_LOG_CAP | 1GB | Total local archive size limit |
| MARKET_LOG_PER_MINUTE | 12 | Repeated occurrences allowed per template per minute |

With the profile active, `/actuator/health`, `/actuator/health/readiness` and `/actuator/health/liveness` return status without component details. Use `Authorization: Bearer <token>` on `/actuator/info` and `/actuator/prometheus`. No token is needed to start Trading. Without the profile the shared application listener exposes only health and info from Actuator.

## Dashboards

Grafana provisions all 11 dashboards in the Market Pulse folder. The default view covers one hour in Asia/Kolkata and refreshes every 10 seconds. The Market Pulse dropdown carries the current time range and shared selections to the next dashboard. Allow at least two scrapes for rates and up to 30 seconds for dashboard file changes. Restart Grafana after changing data source provisioning.

| Dashboard | Use it to check |
| --- | --- |
| [01 Command Center](http://127.0.0.1:3000/d/market-pulse/01-market-pulse-command-center) | Target health, API rates, feed traffic, latency, incidents and errors |
| [02 JVM and System](http://127.0.0.1:3000/d/mp-jvm/02-jvm-and-system-performance) | CPU, memory, GC, buffers, threads, virtual thread pins and Tomcat |
| [03 API Performance](http://127.0.0.1:3000/d/mp-api/03-api-performance) | Throughput, status codes, latency percentiles, slow routes and HTTP clients |
| [04 Live Market Data](http://127.0.0.1:3000/d/mp-live/04-live-market-data) | Tick quality, benchmark age, latency, subscriptions and regular sessions |
| [05 WebSocket and SSE](http://127.0.0.1:3000/d/mp-sockets/05-websocket-and-sse) | Upstream connections, reconnects, frontend clients, backlog and drops |
| [06 External Providers](http://127.0.0.1:3000/d/mp-providers/06-external-providers) | Availability, latest success, errors, latency, timeouts and throttling |
| [07 MongoDB](http://127.0.0.1:3000/d/mp-mongo/07-mongodb-performance) | Driver command latency, pool usage, cache activity and optional server metrics |
| [08 Options and Candles](http://127.0.0.1:3000/d/mp-options/08-options-and-candle-analytics) | Chain age, Greeks decoding, PCR, candles and indicators |
| [09 Scheduled Jobs](http://127.0.0.1:3000/d/mp-jobs/09-scheduled-jobs) | Running tasks, recent successes, durations, failures and backfill activity |
| [10 Logs and Traces](http://127.0.0.1:3000/d/mp-traces/10-logs-and-distributed-traces) | JSON logs, exceptions, provider errors, slow spans and trace search |
| [11 News and IPO](http://127.0.0.1:3000/d/mp-news/11-news-and-ipo-pipelines) | Ingestion, duplicates, listing page refreshes and RHP extraction |

The application card checks the Prometheus target by instance. It does not test business readiness. API charts exclude Actuator and routes ending in `/stream` because the duration of an SSE connection can dwarf ordinary request latency. Error rate measures HTTP 5xx responses. The alert panels read firing Prometheus `ALERTS` series. No rules or external notifications are enabled here. Missing alert series do not certify health.

Provider selection filters provider-labelled series. Exchange and asset class apply to session status. Interval applies to live candle series. The job staleness selector compares elapsed time against a manual threshold and ignores jobs with no successful execution yet. Jobs shorter than the scrape interval may only appear in the execution counters. Windows does not expose Unix file descriptors. The backend uses Tomcat, so there are no Reactor Netty resource panels. MongoDB server panels need the optional exporter with access to diagnostic data and database statistics. They refer to that exporter, independently of the selected Trading instance.

## Logging and tracing

The observability profile writes newline-delimited JSON to the console and `logs/market.json` relative to Trading's working directory. With IntelliJ set that directory to `trading`, or set `MARKET_LOG_DIR` to the absolute log directory. On Linux create a directory writable by the application and readable by Alloy before starting Compose. Alloy mounts only this directory read-only, tails the active file, saves offsets in its existing volume and labels logs by application, environment and level. Compressed archives are local retention, not a replay queue.

For a containerized backend, use the same host directory on both sides. Here is the relevant part of a Trading Compose service when its Compose file lives in `trading/`. Pass the scrape token separately through your deployment's secret configuration.

```yaml
environment:
  SPRING_PROFILES_ACTIVE: prod,observability
  MARKET_LOG_DIR: /var/log/trading
  MARKET_OTLP_ENDPOINT: http://alloy:4318/v1/traces
volumes:
  - ./logs:/var/log/trading
networks: [monitoring]
# At the top level of the Trading compose file
# networks:
#   monitoring:
#     external: true
#     name: market-pulse_monitoring
```

The log encoder keeps application templates, masks arguments, redacts sensitive patterns and emits only the exception class. Framework messages are reduced to their source and event type. Use parameterized logging and keep sensitive values out of templates, logger names and thread names. Only validated trace, span and correlation IDs are copied from MDC. The trace ID serves as the request correlation ID. Repeated entries are limited per template and minute. A later occurrence reports the suppressed count. Both asynchronous appenders can drop logs under sustained overload to preserve ingestion throughput.

Spring Boot supplies HTTP server, Spring HTTP client and scheduled observations. Custom Micrometer observations cover JDK client calls, connection transitions, batch writes, synchronization, candle merges, option refreshes, indicators, news and IPO work. MongoDB commands use the driver's request context to join parent observations. Standalone tick writes do not start traces. Submission wrappers propagate context to worker pools and virtual threads. Reactor uses automatic propagation. Use the existing Micrometer bridge without a Java agent. The SDK batches OTLP over HTTP to Alloy, which sends traces to Tempo over internal gRPC. Export strips HTTP span names containing paths, non-allowlisted attributes, exception details, links and events.

In Grafana Explore, query Loki with `{job="trading"} | json | traceId != ""`. Expand a sampled log and select **Open trace**. In Tempo open a span for the matching logs or request metrics. Prometheus exemplars on supported histogram series link to the same trace. Unsampled traces and traces outside Tempo retention will not resolve. Temporarily use `MARKET_TRACE_SAMPLE=1` for a short local verification, then restore normal sampling.

## Reading the metrics

The [scrape contract test](../trading/src/test/java/com/markews/data_ingestion/observability/MarketMetricsTest.java) lists the 64 required metric families. Timers produce seconds with `_count`, `_sum`, `_max` and, where configured, `_bucket`. Common labels are application, environment, service and version. Per-instrument legacy series are filtered. Unobserved feed ages and provider availability start at NaN.

| Family | Interpretation |
| --- | --- |
| market_session_open | Regular NSE and BSE status from the existing Upstox market state, unknown until reported. US regular hours use the existing New York calendar with its weekday fallback |
| market_ticks, market_feed | CoinDCX spot prices, Upstox watchlist prices, Alpaca quotes and trades, Delta quote merges. Rejections include unchanged observations and out-of-order events. Feed age measures time since receipt. Latency uses the provider timestamp when available |
| market_websocket, market_sse, market_pending_messages | Upstream socket clients and subscription channels, downstream shared market SSE emitters and queued deliveries. Chat and order streams are outside this count |
| market_provider | HTTP attempts, including retries. Availability reflects the latest completed request. Cancellation leaves the prior state intact. Last success is a Unix timestamp in seconds, unknown before the first success |
| market_candles, market_candle | CoinDCX cache merges, Alpaca minute bars and Delta chart updates. Missing counts shortfalls in CoinDCX history windows. Backfilled counts successful batch rows including overlap |
| market_option_chain, market_pcr, market_greeks | Latest successful chain refresh and strike count per provider. Upstox computes PCR locally. Greeks use `operation="decode"` for provider-supplied fields |
| market_indicator | Calculation of technical indicators as a group per screener history |
| market_database, market_batch_write, market_cache | MongoDB driver commands, selected synchronous and reactive bulk writes, CoinDCX history and Alpaca price caches |
| market_job | Spring scheduled method invocations by class and method. A caught failure or asynchronously dispatched task can finish independently of its scheduling method. Check provider errors alongside job status |
| market_news, market_ipo, market_rhp | Article persistence and duplicates, IPO listing pages, RHP download outcomes and extraction attempts |

For P50, P95 or P99, substitute 0.50, 0.95 or 0.99 in the dashboard latency query.

```promql
histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{job="market-pulse"}[2m])))
```

## Checks

```sh
docker compose --profile mongo config -q
docker compose exec prometheus promtool check config /scrape/prometheus.yml
docker compose exec alloy alloy validate /etc/alloy/config.alloy
node scripts/check-dashboards.mjs
docker compose logs --tail=50
```

Run `.\gradlew.bat test --tests '*observability*'` from trading for the scrape contract, live HTTP access controls, cardinality, scheduling, reactive completion and provider state checks. Use `./gradlew` on Linux.

The Node checker submits all dashboard queries with representative time ranges and All filters. Empty results are allowed. Set GRAFANA_URL and a private GRAFANA_TOKEN with read access to also check provisioned dashboard counts and data source health. After editing the generator, run `node scripts/dashboards.mjs` to refresh the tracked JSON. The running stack does not require Node.

For an OTLP smoke test with the focused Gradle suite, set MARKET_TEST_OTLP=true and run the tests with --rerun-tasks. The test application samples all requests and writes to trading/build/test-logs. Search Tempo for `{ name = "http.client" }` and compare the trace ID to the JSON file. Keep test logs separate from live ingestion. To stop monitoring use `docker compose down` without removing volumes.

## Changed files for milestones 3 through 6

Paths below are relative to this directory or to `trading/src/main/java/com/markews/data_ingestion/` for Java packages. The dashboard list above maps to `grafana/dashboards/overview.json` and the new `02-jvm.json`, `03-api.json`, `04-live.json`, `05-sockets.json`, `06-providers.json`, `07-mongo.json`, `08-options.json`, `09-jobs.json`, `10-traces.json` and `11-news.json`.

| Area | Files |
| --- | --- |
| Monitoring | `README.md`, `.env.example`, `docker-compose.yml`, `alloy/config.alloy`, `grafana/provisioning/datasources/sources.yml`, `grafana/provisioning/plugins/plugins.yml`, `scripts/dashboards.mjs`, `scripts/check-dashboards.mjs` |
| Trading | `.gitignore`, `build.gradle.kts`, `src/main/resources/application-observability.yaml`, `src/main/resources/logback-market.xml` |
| observability | `MarketMetrics.java`, `FeedMetrics.java`, `ProviderMetrics.java`, `DatabaseMetrics.java`, `ObservabilityConfiguration.java`, `MarketLogEncoder.java`, `SafeSpanExporter.java`, `TraceTasks.java` |
| observability tests under src/test | `MarketMetricsTest.java`, `ObservabilityProfileTest.java`, `MarketLogEncoderTest.java`, `SafeSpanExporterTest.java` |
| alpaca, client, delta | `AlpacaHistory.java`, `AlpacaPrices.java`, `UsMarket.java`, `CoinDcxSocketClient.java`, `DeltaStream.java` |
| ipo | `DocumentBackfill.java`, `DocumentDiscovery.java`, `DocumentProcessor.java`, `ExtractionBackfill.java`, `ExtractionProcessor.java` |
| marketnews/service, mutualfunds, persistence | `MarketNewsDeduplicationService.java`, `MutualFundSync.java`, `MarketPersistenceService.java` |
| portfolio | `ChartOrderController.java`, `ChartOrderService.java`, `PortfolioService.java` |
| service | `BitcoinMarketCache.java`, `BitcoinMarketStreamService.java`, `CoinDcxHistoricalDataService.java`, `MarketDataInitializer.java`, `MarketDataPersistenceQueue.java`, `MarketDataRecoveryService.java`, `SpotMarketService.java`, `WhatsAppService.java` |
| upstox | `ScreenSnapshots.java`, `UpstoxIpos.java`, `UpstoxMarkets.java`, `UpstoxOptionChains.java`, `UpstoxScreener.java`, `UpstoxScreenerHistory.java` |
