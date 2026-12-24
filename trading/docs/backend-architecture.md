# Trading backend architecture

[Open the six-page PDF](../../output/pdf/trading-backend-architecture.pdf) · [Project reference](../../PROJECT-REFERENCE.md#trading)

This map describes the source and configuration on 17 December 2026. It shows available integrations. Profiles, credentials and feature flags determine which ones run in a given deployment.

## 1. System context

[![Market Pulse and direct clients reach a single Spring Boot process backed by MongoDB and external data providers.](architecture/01-system.svg)](architecture/01-system.svg)

[DataIngestionApplication](../src/main/java/com/markews/data_ingestion/DataIngestionApplication.java) starts the Java 21 process. [AppConfig](../src/main/java/com/markews/data_ingestion/config/AppConfig.java) enables scheduling. The [build](../build.gradle.kts) includes Spring MVC, Spring AI, WebFlux and both MongoDB drivers. Tomcat serves HTTP requests, including the reactive responses from the Alpaca package.

- **Routing** — [Vite](../../order-flow/vite.config.ts) and the [Node host](../../order-flow/server/index.mjs) forward selected Market Pulse requests to `TRADING_API_TARGET`, defaulting to `http://127.0.0.1:8080`. Keep SSE responses unbuffered. The Order Flow board's market files, replay providers and futures routes belong to Node.
- **Runtime** — [application.yaml](../src/main/resources/application.yaml) enables virtual threads and HTTP/2. The default listener accepts HTTP/1.1 and cleartext HTTP/2. Browser HTTP/2 needs TLS at the edge or in Trading. The [dev profile](../src/main/resources/application-dev.yaml) imports optional local properties. The [prod profile](../src/main/resources/application-prod.yaml) requires `MONGODB_URI`.
- **State** — MongoDB retains business records and recovery checkpoints. Socket ownership, client subscriptions, queues, PIN sessions and many provider budgets live in the running process. A restart requires a new unlock and new stream subscriptions. The [Alpaca deployment guide](alpaca.md#storage-and-recovery) calls for one market data process per account.
- **Access** — Trading has no global Spring Security filter chain. Specific controllers check owner sessions or webhook signatures. The [OpenAPI definition](../src/main/java/com/markews/data_ingestion/config/OpenApiConfig.java) describes the session header. Direct news ingestion and outbound WhatsApp calls can have external effects.

## 2. CoinDCX spot data

[![CoinDCX REST and socket events feed snapshots, SSE clients, the persistence queue and historical reconciliation.](architecture/02-spot.svg)](architecture/02-spot.svg)

[SpotMarketController](../src/main/java/com/markews/data_ingestion/controller/SpotMarketController.java) exposes tracked pairs under `/api/v1/market/spot`. [BitcoinMarketController](../src/main/java/com/markews/data_ingestion/controller/BitcoinMarketController.java) and [EthereumMarketController](../src/main/java/com/markews/data_ingestion/controller/EthereumMarketController.java) preserve the older BTC and ETH routes.

The [socket handler](../src/main/java/com/markews/data_ingestion/client/CoinDcxSocketClient.java) publishes live events and queues writes independently. [BitcoinMarketService](../src/main/java/com/markews/data_ingestion/service/BitcoinMarketService.java) first looks for stored candle history. On page zero, it can use recent cached bars for an unbounded request or fetch missing bars from REST. [Historical sync](../src/main/java/com/markews/data_ingestion/service/CoinDcxHistoricalDataService.java) advances a separate checkpoint for each pair and interval. A candle backfill cannot reconstruct all missed trades. See [persistence and retention](market-data-persistence.md).

## 3. Streaming markets

[![Upstox, Market Wars, Alpaca and Delta India follow distinct ingestion and browser delivery paths.](architecture/03-streams.svg)](architecture/03-streams.svg)

Paths in this table start with `/api/v1/market`.

| Routes | Controllers | Data source and behavior |
| --- | --- | --- |
| `/upstox`, `/upstox/indices`, `/upstox/stocks` | [Market](../src/main/java/com/markews/data_ingestion/upstox/UpstoxMarketController.java), [index](../src/main/java/com/markews/data_ingestion/upstox/UpstoxIndexController.java), [stocks](../src/main/java/com/markews/data_ingestion/upstox/UpstoxStocksController.java) | [Upstox](upstox.md) shares one feed across quotes and chart viewers. REST supplies history and reference data. |
| `/upstox/mcx`, `/commodities/{id}`, `/upstox/pivot-history` | [MCX](../src/main/java/com/markews/data_ingestion/upstox/UpstoxMcxController.java), [commodities](../src/main/java/com/markews/data_ingestion/upstox/UpstoxCommodityController.java), [pivot history](../src/main/java/com/markews/data_ingestion/upstox/UpstoxPivotController.java) | MCX contracts, live Brent and historical pivot inputs. [Commodity storage](../src/main/java/com/markews/data_ingestion/upstox/UpstoxCommodityStore.java) scopes shared quote and candle collections by provider. |
| `/market-wars/stream` | [Market Wars](../src/main/java/com/markews/data_ingestion/upstox/MarketWarsController.java) | [Live observations](../src/main/java/com/markews/data_ingestion/upstox/MarketWarsLive.java) and a [replay fixture](../src/main/java/com/markews/data_ingestion/upstox/MarketWarsReplay.java) use the same engine. Replay works without an Upstox token. |
| `/us` | [US market](../src/main/java/com/markews/data_ingestion/alpaca/UsMarketController.java), [explorer](../src/main/java/com/markews/data_ingestion/alpaca/UsExplorerController.java) | [Alpaca](alpaca.md) supplies the catalog, snapshots, bars and stream. Sync routes check the portfolio session. Favorites use a browser-specific `X-Watchlist` identifier. |
| `/delta/{underlying}` | [Delta](../src/main/java/com/markews/data_ingestion/delta/DeltaController.java) | [DeltaStream](../src/main/java/com/markews/data_ingestion/delta/DeltaStream.java) combines public REST snapshots with subscriptions for options and futures. |

## 4. Scheduled and on-demand data

[![Scheduled inputs, Spring workers, MongoDB collections or local caches, and corresponding query APIs.](architecture/04-scheduled.svg)](architecture/04-scheduled.svg)

| Domain | HTTP entry points | Details |
| --- | --- | --- |
| News | [Stored news](../src/main/java/com/markews/data_ingestion/marketnews/controller/MarketNewsController.java), [NewsData.io](../src/main/java/com/markews/data_ingestion/marketnews/controller/NewsDataController.java) | Both ingestors use [shared deduplication](../src/main/java/com/markews/data_ingestion/marketnews/service/MarketNewsDeduplicationService.java). Only the latest-news endpoint is forwarded by the dashboard host. |
| Events | [Market events](../src/main/java/com/markews/data_ingestion/marketevents/MarketEventsController.java) | [Calendar setup](market-events.md) includes the separate [CSV importer](../src/main/java/com/markews/tools/ImportIndiaCalendar.java). |
| Funds | [Mutual funds](../src/main/java/com/markews/data_ingestion/mutualfunds/MutualFundController.java) | [Sync](../src/main/java/com/markews/data_ingestion/mutualfunds/MutualFundSync.java) and interactive reads use the same [mfnav.in client](../src/main/java/com/markews/data_ingestion/mutualfunds/MfNavClient.java). |
| Watchlist and FX | [Watchlist](../src/main/java/com/markews/data_ingestion/twelvedata/TwelveDataController.java), [forex](../src/main/java/com/markews/data_ingestion/twelvedata/ForexController.java) | [Twelve Data](twelve-data.md) serves cached quotes and history. The [dashboard](../../order-flow/src/features/market-pulse/watchlistDataService.ts) also fetches Alpaca watchlist symbols. |
| Daily reference series | [Treasury yields](../src/main/java/com/markews/data_ingestion/fred/FredTreasuryController.java), [Brent](../src/main/java/com/markews/data_ingestion/eia/EiaBrentController.java) | [FRED](fred-treasury.md) and [EIA](eia-brent.md) serve stored data even when their sync jobs are disabled. |

## 5. Portfolio and journal

[![PIN sessions authorize broker reads, statement imports, portfolio views, IPO applications, journal access, US sync and chat.](architecture/05-owner.svg)](architecture/05-owner.svg)

- [Session controller](../src/main/java/com/markews/data_ingestion/portfolio/PortfolioSessionController.java) and [PortfolioAccess](../src/main/java/com/markews/data_ingestion/portfolio/PortfolioAccess.java) handle unlock, expiry and revocation. The [portfolio controller](../src/main/java/com/markews/data_ingestion/portfolio/PortfolioController.java) exposes owner data and imports. [INDmoney OAuth](../src/main/java/com/markews/data_ingestion/portfolio/IndmoneyOAuthController.java) ties the callback to the owner using one-time state. See [portfolio setup](portfolio.md).
- [Public IPO listings](../src/main/java/com/markews/data_ingestion/upstox/IpoController.java) and [private IPO applications](../src/main/java/com/markews/data_ingestion/portfolio/IpoApplicationsController.java) use different access rules.
- [JournalController](../src/main/java/com/markews/data_ingestion/journal/JournalController.java) keeps owner-entered trades and reviews in `journal_records`. [GrowwJournalController](../src/main/java/com/markews/data_ingestion/portfolio/GrowwJournalController.java) maintains the separate `groww_executions` archive. See [trade journal accounting](trade-journal.md).

**Production routing gap.** [GrowwTrades](../../order-flow/src/features/trade-journal/GrowwTrades.tsx) requests `GET /api/v1/portfolio/journal/groww/positions` and `POST /api/v1/portfolio/journal/groww/history`. Vite forwards the portfolio prefix. The [Node host](../../order-flow/server/index.mjs) checks a narrower allowlist and returns 404 for both paths before contacting Trading.

## 6. Chat and WhatsApp

[![The chat sequence commits completed turns before sending done. WhatsApp submission and signed delivery callbacks follow separate requests.](architecture/06-messaging.svg)](architecture/06-messaging.svg)

Solid arrows show requests and writes. Dashed arrows show responses and streamed events.

- [ChatController](../src/main/java/com/markews/data_ingestion/chat/ChatController.java) authenticates a portfolio session. [ChatService](../src/main/java/com/markews/data_ingestion/chat/ChatService.java) resolves the model alias, builds conversation context and streams through [Spring AI](../src/main/java/com/markews/data_ingestion/chat/OpenAiChatProvider.java). [ChatStore](../src/main/java/com/markews/data_ingestion/chat/ChatStore.java) checks owner and revision when appending an exchange. See [chat setup](../../PROJECT-REFERENCE.md#market-pulse-ai-setup).
- [WhatsAppController](../src/main/java/com/markews/data_ingestion/controller/WhatsAppController.java) submits messages to Meta. [WhatsAppWebhookController](../src/main/java/com/markews/data_ingestion/webhook/WhatsAppWebhookController.java) verifies callbacks before parsing JSON. [WhatsAppMessageService](../src/main/java/com/markews/data_ingestion/service/WhatsAppMessageService.java) updates recognized delivery states and records inbound text identifiers.
