# Order Flow and Trading Project Reference

`order-flow/` is an Indian equities and index futures and options dashboard with its own Node API. `trading/` is a Spring Boot ingestion service for CoinDCX spot data, market news, and WhatsApp. The checked-in Order Flow client and default Vite proxy point to the Node API. Work on either project can start in its own directory.

## Market Pulse (markews)

Run `npm run dev:web` from `order-flow/` and open the Vite root URL. Start or restart `trading/` with `./gradlew.bat bootRun` under the appropriate Spring profile. Crypto displays twelve USD quotes by default. Top News displays the five most recently published articles stored by Trading. The existing Order Flow board is available at `/order-flow.html`.

- `src/markews.tsx` mounts `src/features/market-pulse/MarketPulsePage.tsx`. Reusable panels are in `src/components/market-pulse/` and dashboard styles are in `src/styles/market-pulse.css`.
- `/cryptos` uses the same `OverviewChart` as Overview. It uses CoinDCX for the displayed spot pairs, quotes and candles, and CoinGecko for USD asset market caps. Only tracked pairs are selectable. Configure `BTCUSDT` as a tracked pair to use BTC/USDT as the default. Use the full-history configuration for streaming candles and backfill.
- `cryptoDataService.ts` discovers tracked assets from `/api/v1/market/spot` and fetches their USD prices and 24-hour changes from CoinGecko's public API. The default list uses CoinGecko coin IDs. Additional assets use CoinGecko's highest-ranked match for the symbol. `useCryptoMarket.ts` refreshes prices every minute. TradingView uses the CoinDCX catalog and pair history. `dashboardDataService.ts` supplies the demo snapshot through `useDashboard.ts`.
- Crypto selections open the Delta India derivatives card through `DeltaDerivatives.tsx` and `deltaDataService.ts`. Trading's `delta/` package serves the catalog at `/api/v1/market/delta/{underlying}/catalog` and delivers option chains, futures quotes, and futures chart history and updates over the corresponding `/stream` routes. Vite and Node forward these paths to Trading. If hosting separately, forward `/api/v1/market/delta/` and disable buffering for SSE. The public Delta feed requires no API keys. Run `npm test -- src/features/market-pulse` and `./gradlew.bat test --tests '*delta*'` for focused checks.
- `marketNewsDataService.ts` reads `/api/market-news/latest?size=5` on dashboard load and refresh. Vite dev and preview plus the Node production server forward the crypto and news paths to `http://127.0.0.1:8080` by default. Set `TRADING_API_TARGET` to override the upstream. For static hosting, route the same paths to Trading on the dashboard origin and stream SSE without buffering.
- `marketEventsDataService.ts` reads `/api/market-events` for Upcoming Events and `/api/market-events/range` for the Month, Week and Agenda views at `/calendar`. Trading's `marketevents/` package stores reviewed schedules, daily BLS releases and Upstox futures expiries in MongoDB. `npm run dev:calendar` starts the credential-free calendar demo. See [calendar setup and CSV import](trading/docs/market-events.md).
- The US Stock Heatmap uses Twelve Data when Trading has `TWELVE_DATA_API_KEY`. Tiles open `/stocks/us/{id}` for quote details and price history. Trading serves the quote cache at `/api/v1/market/watchlist` and chart points at `/api/v1/market/watchlist/{id}/history?range=DAY`. Route both paths to Trading when deploying the frontend separately. See [Twelve Data setup](trading/docs/twelve-data.md).
- `/forex` uses the same `OverviewChart` as Overview. Trading serves Twelve Data spot quotes at `/api/v1/market/forex` and OHLC at `/api/v1/market/forex/{id}/candles`. The page uses the existing Upstox quote stream if it displays the USD/INR reference rate. Forward the Forex paths to Trading for separately hosted frontends. See [Forex setup](trading/docs/twelve-data.md#forex).
- The Consolidated Portfolio at `/portfolio` lives in `src/features/portfolio/`. Vite and the Node host proxy `/api/v1/portfolio/` to Trading's `portfolio/` package. See [portfolio setup, CSV format, and API](trading/docs/portfolio.md).
- Market Pulse AI opens from the floating chat button on the dashboard. It uses the owner's existing portfolio PIN session. Vite and the Node host forward `POST /api/ai/chat` to Trading. For separate hosting, forward that route and `/api/v1/portfolio/unlock` on the dashboard origin and disable buffering for the chat response.
- The IPO market at `/ipos` lives in `src/features/ipos/`. Trading serves the tracker at `/api/v1/market/ipos` and uses the existing portfolio session for private applications under `/api/v1/portfolio/`. See [Upstox IPO setup and API](trading/docs/upstox.md#ipo-market).
- Mutual Funds at `/mutual-funds` and `/mutual-funds/{schemeCode}` lives in `src/features/mutual-funds/`. Vite and Node forward `/api/v1/market/mutual-funds`, `/categories`, `/{schemeCode}` and `/{schemeCode}/holdings` beneath that API to Trading's `mutualfunds/` package. Forward those paths when hosting the frontend separately.
- Holdings load independently after scheme detail. Trading checks Groww's public search and portfolio responses against AMFI codes and caches dated portfolios for 12 hours in `mutual_fund_holdings`. Regular and IDCW selections can use a unique Direct Growth match with the same fund name, house, category and subcategory in the local catalog. The panel identifies that source plan. A missing match returns 404. A provider failure returns the previous dated portfolio or 503 when none is cached.
- Trading starts the first mutual fund sync five seconds after startup when MongoDB is available. It imports the latest seven calendar days, the provider category catalog, and historical daily snapshots around the one-year anniversaries for screener returns. Later syncs run every two hours by default, revisit the last seven days, and backfill from the MongoDB checkpoint. Scheme detail and full NAV history are cached on demand. `MFNAV_SYNC_ENABLED=false` disables scheduling while preserving cache reads. `MFNAV_REQUESTS_PER_MINUTE` controls the request rate shared by sync and interactive requests in each Trading instance (100 by default, capped at 120). Instances sharing an outbound IP share the provider's 120-request budget. See the [mfnav.in API documentation](https://mfnav.in/api-docs).
- Mutual fund returns use the last published NAV on or before the applicable anniversary, with up to 14 calendar days of lookback. Growth CAGR uses actual elapsed days, and IDCW performance measures NAV change. One-year risk uses the standard deviation of daily NAV changes scaled by √252 and peak-to-trough drawdown. The peer median requires five other active schemes with cached risk for the same subcategory, plan, option, and period. Run `npm test -- src/features/mutual-funds` and `./gradlew.bat test --tests '*mutualfunds*'` for focused checks.
- The Commodities panel lists WTI and Brent above MCX gold, silver, and copper. It reads the Brent quote at `/api/v1/market/commodities/brent` and receives updates through the shared Upstox SSE stream. The Brent 1D sparkline uses five-minute closes from the latest available IST trading date in `/api/v1/market/commodities/brent/candles?interval=5m&range=5D`. See [Upstox setup and verification](trading/docs/upstox.md#brent-crude-oil) and [EIA reference data](trading/docs/eia-brent.md).
- The U.S. Treasury Yields tile beside Global Indices reads `/api/v1/market/treasury-yields` through the Trading proxy on dashboard load and refresh. Trading stores daily FRED observations and their sync status in MongoDB. See [FRED Treasury setup and API](trading/docs/fred-treasury.md).
- Trading's `upstox/` package serves the Indian and global indices, the Indian Stock Heatmap, USD/INR, Oil (WTI), and Nifty 50 and commodity charts when the Analytics Token is configured. Market Pulse uses `upstoxDataService.ts` and `useUpstoxMarket.ts` to share the existing SSE connection. Stock charts load on demand from `/api/v1/market/upstox/stocks/{id}/history`. `UpstoxCommodities` runs inside the existing ingestion workers and `UpstoxCommodityStore` writes provider-scoped quotes and candles to MongoDB. See [Upstox setup and verification](trading/docs/upstox.md).
- Run `npm test -- src/features/market-pulse` for focused checks and `npm run build` to type-check and build both frontends. Run `./gradlew.bat test` in `trading/` for spot ticker, routing and quote freshness checks.

### Market Pulse AI setup

Run MongoDB and set the OpenAI key and a model available to that key in Trading's environment. Existing portfolio owners can use their PIN. This PowerShell example configures a local owner with no broker accounts.

```powershell
$env:PORTFOLIO_OWNERS_JSON = '{"local-chat":{"pinEnv":"MARKET_CHAT_LOCAL_PIN"}}'
$env:MARKET_CHAT_LOCAL_PIN = '<four digits>'
$env:MARKET_CHAT_MODEL_ID = '<OpenAI chat model ID>'
# Supply OPENAI_API_KEY in the same private environment.
.\gradlew.bat bootRun
```

Run `npm run dev:web` from `order-flow/`, open the Vite root URL, and unlock the chat popover with the PIN. Set `MONGODB_URI` or `TRADING_API_TARGET` if using a different MongoDB or Trading address.

| Trading property | Environment variable | Default |
| --- | --- | --- |
| `market-pulse.ai.models.market-chat.provider` | `MARKET_CHAT_PROVIDER` | `openai` |
| `market-pulse.ai.models.market-chat.model-id` | `MARKET_CHAT_MODEL_ID` | Empty |
| `market-pulse.ai.models.market-chat.timeout` | `MARKET_CHAT_TIMEOUT` | `PT45S` (ISO-8601 duration, up to five minutes) |
| `market-pulse.ai.openai.api-key` | `OPENAI_API_KEY` | Empty |
| `market-pulse.ai.openai.base-url` | `MARKET_CHAT_OPENAI_BASE_URL` | `https://api.openai.com/v1` |

With the current Spring configuration, restart Trading or redeploy it to apply model changes. Keep the dashboard tab open and enter the same PIN when prompted after the restart. MongoDB retains the conversation by ID and owner. Each turn resolves the `market-chat` alias once and sends up to eight recent completed exchanges within a 24,000-character context budget, including the new message. Chat stores up to 20 completed exchanges per conversation.

The request body contains `message` and an optional `conversationId`, with the existing `X-Portfolio-Session` header. The response sends named SSE events with JSON data. `start` contains `conversationId`, `delta` contains `text`, `done` confirms the completed exchange was saved, and `error` contains `code` and `message`. Stop and interrupted replies remain visible in the popover and stay out of saved conversation context. Run the chat checks with `npm test -- marketChatApi MarketChat` and `.\gradlew.bat test --tests '*ChatControllerTest'`.

### NIFTY 50 Movement grouping

`NiftyMovement.tsx` owns the grouping preference and uses the movement dataset from `useNiftyMovement.ts`. The sector labels are from `/api/v1/market/upstox/indices/nifty-50/constituents`. Sector mapping uses the current NSE constituent roster for historical dates because the roster has no dated sector history. Companies with a blank or missing sector appear under **Unclassified**.

The equity screener has no company-fundamental classifications. The named rules in `niftyMovementGrouping.ts` use the existing Trading endpoints under `/api/v1/market/upstox/stocks/{id}`. Each metric grouping retains incomplete rows under **No data**. Ratios use the latest Upstox figures as reported. Their fiscal reporting period is unspecified when Upstox omits it. Quarterly financials have period ends but no publication dates or point-in-time revisions, so both live and historical movement use the latest available company snapshot. The card displays the provider ratio fetch dates or the date Trading's quarterly data was retrieved. These dates describe the metric snapshot and can differ from the selected movement dates.

| Mode | Source and classification rule |
| --- | --- |
| Growth | `financials` consolidated revenue, latest reported fiscal quarter against the immediately preceding quarter. At least 10% growth with a positive prior-quarter comparison goes into **Revenue growth ≥10%**. |
| Strong Fundamentals | `fundamentals` latest reported ROE of at least 15% and positive reported P/E. |
| Strong Earnings | `financials` consolidated net profit, latest reported fiscal quarter against the immediately preceding quarter. Both quarters must be profitable and net profit must grow at least 10%. |
| Dividend Yield | `fundamentals` latest reported dividend yield of at least 2% separates the higher-yield group. The option stays unavailable when Trading supplies no valid yields across the roster. |

Run `npm test -- src/components/market-pulse/NiftyMovement.test.tsx src/features/market-pulse/niftyMovement` for focused grouping, viewport, and movement checks.

### Market Wars

`/market-wars` opens Live. Select **Replay** or open `/market-wars?mode=replay` to run the 86-second deterministic fixture, including the gap at 09:15:07 IST. Replay requires Trading and works without an Upstox token. The restart button opens a fresh replay.

- `src/features/market-wars/` contains the page, Canvas arena, and one-minute Lightweight Charts view. Live uses the shared NIFTY candle cache, NIFTY constituent quotes and India VIX. The Trading SSE route `/api/v1/market/market-wars/stream` sends `snapshot` followed by ordered `battle` events. Forward the route without buffering when hosting Market Pulse separately.
- `MarketWarsLive` listens to NIFTY 50 observations from Trading's shared Upstox socket. It uses the Upstox NSE timings and market status, with reviewed exchange holidays as a calendar fallback. Upstox daily historical bars supply the official close. `MarketWarsEngine` finalizes one-second buckets with a 250 ms late-tick allowance and stores live checkpoints in MongoDB's `market_wars_sessions` collection. Set `market-wars.strike-points`, `market-wars.heavy-points` or `market-wars.late-tick-ms` in Spring configuration to adjust the defaults.
- Run `npm test -- src/features/market-wars` and `./gradlew.bat test --tests "*MarketWars*"` for focused checks.

<details>
<summary>Arena backdrop generation prompt</summary>

The built-in ImageGen output is saved as [market-wars-arena.jpg](order-flow/src/assets/market-wars-arena.jpg).

> Stylized concept environment for the background of a premium financial arcade game dashboard. Create a cinematic ultra-wide empty esports stadium viewed straight on, exactly symmetric perspective with a low, broad elliptical disc platform occupying the bottom quarter. Emerald-green rim lights on the left, crimson-red on the right, icy cobalt architecture and stadium rigging in the rest of the scene. Dark, textured futuristic metal, tiny audience silhouettes at the extreme left and right, atmospheric blue haze, a very subtle dark candlestick market display across the rear wall behind the platform. Rich cinematic materials, realistic 3D game environment, high polish. Composition will be heavily cropped into a panoramic rectangle: concentrate the scene between 37% and 83% of image height, platform top surface at 74%, empty dark center for separately animated figures, dark top for numbers. Keep contrast low around center and vivid at the flanking sides. The image is strictly a clean background plate. No people or fighters on the platform, no typography, no logos, no interface, no symbols, no giant collision flash. Landscape.

</details>

## Order Flow

`npm run dev` uses `scripts/dev.mjs` to launch Vite (5195) and the Node server (8787). Open `/order-flow.html` for the Order Flow board. Vite proxies `/api` to Node. `npm run build` generates `dist/`, which Node serves with the API when started with `npm start`. The browser uses relative API URLs unless `VITE_API_BASE` is set.

### Market data from provider to board

1. `public/underlyings.json` supplies the symbol registry to the server and, through `src/lib/underlyings.ts`, to the browser. `server/providers/index.mjs` selects `demo`, `archive`, `recorded`, `http`, or `upstox` via `MF_PROVIDER` or a replay flag. Providers implement `expiries`, `optionChain`, and `futures`, with optional initialization and replay clock hooks. Prices are in rupees, open interest and volume in units, and candles use ascending epoch-millisecond start times. Session dates use IST. See [provider contract](order-flow/server/providers/types.mjs) and [adapter guide](order-flow/PROVIDERS.md).
2. `server/index.mjs` caches expiry ladders per session and polls the nearest live option expiry for each symbol. It serves `/api/status`, `/api/market`, current-session snapshots at `/api/market/<date>/<HHMM>`, and on-demand `/api/futures/<symbol>?session=<date>`. Minute files and their index live under the provider-specific directory inside `MF_DATA_DIR` (default `server/data`). The server and browser share `src/lib/marketSession.ts` for IST session and expiry rules.
3. `server/marketFile.mjs` writes schema 1 with positional option-leg rows. `src/features/options-scanner/contractScanModel.ts` parses it. When changing the payload, inspect the encoder, parser, and `server/marketFile.test.ts` together. `options-scanner/futuresModel.ts` stitches futures months and measures price and open-interest changes across windows.
4. `src/main.tsx` initializes the theme and mounts `App.tsx`, which renders `MarketFlowPage`. In `src/features/market-flow/`, `feed.ts` polls the market file and fetches futures by symbol. `useMarketFlow.ts` prioritizes NIFTY and the biggest spot movers, then batches model updates as futures arrive. The day view can initially use spot change. `marketFlowModel.ts` computes rankings, build-up, levels, and conviction. `FlowBoard.tsx`, `FlowChart.tsx`, `FlowDiagram.tsx`, and `FlowPopup.tsx` handle presentation.

### Common changes

| Change | Start here |
| --- | --- |
| Market hours, holidays, expiry, or freshness | `src/lib/marketSession.ts`, `feed.ts`, `dataAge.ts`, and `server/index.mjs` |
| Ranking, futures roll, time windows, or open-interest levels | `marketFlowModel.ts` and `options-scanner/futuresModel.ts` |
| Chart geometry, labels, or drill-down | `flowChartModel.ts`, `flowLayout.ts`, `diagramModel.ts`, and the corresponding components in `market-flow/` |
| Board layout, theme, or responsive styles | `MarketFlowPage.tsx`, `FlowBoard.tsx`, `market-flow.css`, and CSS import order in `src/main.tsx` |
| Replay inputs or clock | `server/providers/recorded.mjs`, `scripts/fetch-nse-archive.mjs`, `scripts/record-session.mjs`, and `data/archive/` or `data/recorded/` |

Archive replay uses exchange end-of-day figures and reconstructs the one-minute futures path between them. Recorded replay uses captured session data. Choose the replay mode accordingly when checking intraday behavior.

Run `npm test -- <file>` for focused Vitest checks, `npm test` for the full suite, and `npm run build` for TypeScript and production bundling. Use `npm run check:provider` for adapter changes. `npm run dev`, `npm run dev:archive`, and `npm run dev:recorded` provide demo and replay modes without broker credentials. On Windows, `npm.cmd` also works when PowerShell blocks `npm.ps1`.

## Trading

See the [backend architecture diagrams](trading/docs/backend-architecture.md) for the request paths, ingestion workers, streaming feeds, storage and owner access controls.

Java packages below are relative to `trading/src/main/java/com/markews/data_ingestion/`. `DataIngestionApplication` starts Spring Boot. `config/AppConfig.java` enables scheduling and binds provider properties. `src/main/resources/application.yaml` defines the port (8080 by default) and integration settings. Use `SPRING_PROFILES_ACTIVE=dev` for the local MongoDB configuration. The `prod` profile reads `MONGODB_URI` from the environment.

Spring Boot uses Java 21 virtual threads for Tomcat requests, its default async executor, and scheduling. Fixed-delay jobs share one scheduler thread. The service's own worker pools still enforce their queue and concurrency limits. Embedded Tomcat serves cleartext HTTP/2 (`h2c`) and accepts HTTP/1.1 on port 8080. To serve HTTP/2 to browsers, enable it on the HTTPS reverse proxy or configure TLS on Trading directly. The Vite and Node proxies can continue to use HTTP/1.1 upstream. Set `SPRING_THREADS_VIRTUAL_ENABLED=false` or `SERVER_HTTP2_ENABLED=false` to disable either Spring Boot setting independently.

### CoinDCX spot ingestion and history

- `service/MarketDataInitializer.java` starts the socket and warms caches independently on `ApplicationReadyEvent`. Recovery initializes MongoDB indexes and backfills configured pairs. `CoinDcxMarketResolver` maps configured symbols to exchange pairs. `client/CoinDcxRestClient.java` supplies snapshots and historical candles.
- `client/CoinDcxSocketClient.java` handles live quote, trade, and candle events. It updates `BitcoinMarketCache`, publishes events through `BitcoinMarketStreamService`, and queues Mongo writes through `MarketDataPersistenceQueue`. `controller/BitcoinMarketController.java` exposes `/api/v1/market/btc` with quote, trades, candles, history, status, coverage, and `/stream` for server-sent events. `BitcoinMarketService` handles market reads and fallbacks. `MarketStorageService` reports storage status and history coverage.
- `CoinDcxMarketResolver` caches the active spot catalog. `COINDCX_SPOT_ADDITIONAL_MARKETS` overrides the ten default quote-only INR markets. `COINDCX_SPOT_FULL_HISTORY_MARKETS` controls quotes, live trades and candles, and candle backfill alongside BTC/INR. Both accept comma-separated exchange symbols or pair IDs. Restart Trading to apply configuration changes. BTC/INR and ETH/INR have full history by default. Include `ETHINR` in an explicit full-history list to keep collecting it.
- Under `/api/v1/market/spot`, all tracked pairs expose `/{symbolOrPair}/quote`, `/{symbolOrPair}/history`, and `/{symbolOrPair}/stream`. The combined `/stream` sends quotes. Full-history pairs also stream trades and candles and expose `/history/coverage`, `/trades`, `/trades/history`, and `/storage/status` beneath the pair path. The BTC and ETH routes remain available for existing clients.
- `COINDCX_ETH_SYMBOL` optionally overrides the ETH market selected in BTC's quote currency. The `/api/v1/market/eth` routes serve the shared service's ETH snapshot. Shared quote polling and freshness default to 30000 ms and 90000 ms and can be set with `COINDCX_SPOT_REFRESH_MS` and `COINDCX_SPOT_FRESHNESS_MS`. The legacy ETH settings act as defaults for these settings.
- `persistence/MarketPersistenceService.java` owns MongoDB indexes and writes. Candles are upserted by exchange, market type, pair, interval, and open time. Trades without an exchange ID are append-only and expire by TTL. `CoinDcxHistoricalDataService` syncs incrementally with overlap, and `MarketDataRecoveryService` reconciles periodically after gaps or storage outages. Live collection can continue while storage is degraded. See [market data persistence notes](trading/docs/market-data-persistence.md).

### Market news and WhatsApp

- **Market news.** Start in `marketnews/controller/` for `/api/market-news` and `/api/market-news/providers/newsdata`. Marketaux and NewsData.io have separate clients, mappers, and scheduled ingestion. Both write through `MarketNewsDeduplicationService` to `MarketNewsRepository`. Start in `MarketNewsQueryService` for stored news queries and in `NewsDataNewsService` and `NewsDataQuotaService` for provider polling, pagination, caching, or quota changes.
- **WhatsApp.** `/api/v1/whatsapp/messages` uses `WhatsAppController`, `WhatsAppService`, and `MetaWhatsAppClient` for outbound messages. `/api/v1/whatsapp/webhook` uses `WhatsAppWebhookController` to verify subscriptions and validate POST signatures before passing events to `WhatsAppWebhookProcessor`. `WhatsAppMessageService` and `WhatsAppMessageRepository` store message and delivery state.
- **API access.** Trading endpoints are reachable without HTTP authentication or Spring Security's CSRF filter. WhatsApp webhook signature verification is implemented in `webhook/WhatsAppWebhookController.java`.

Run `.\gradlew.bat test` or `.\gradlew.bat build` from `trading/` with a Java 21 toolchain. Gradle uses JUnit Platform. New tests belong under `src/test/java/` in the matching package. For startup or integration changes, check the relevant Spring profile and provider settings before running `bootRun`.
