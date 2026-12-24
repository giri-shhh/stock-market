# Alpaca US equity market data

## Start and verify

Trading uses Java 21, Spring MVC and MongoDB. Alpaca uses WebClient, ReactiveMongoTemplate, the JDK WebSocket client used by the Upstox integration and the existing MVC SSE transport. Other Trading controllers and synchronous MongoDB repositories remain in place.

1. Start MongoDB. In `trading`, set `$env:SPRING_PROFILES_ACTIVE='dev'` and run `.\gradlew.bat bootRun`. The existing dev import reads `~/.market-pulse/indmoney.properties`. Credentials are `ALPACA_API_KEY` and `ALPACA_API_SECRET`. Environment variables with the same names override the file. Keep this file outside the checkout.
2. In `order-flow`, run `npm.cmd run dev:web`. Vite and the production Node server forward `/api/v1/market/us/` to Trading. Set `TRADING_API_TARGET` for another upstream. Disable buffering for SSE at any additional reverse proxy.
3. Open `/stocks/us/aapl` and `/stocks/us/nvda`. Global search and the Stocks search field use the stored US catalog. Overview offers watchlist tickers in its chart picker. Select 1m, 5m or 1D and drag left for earlier history. Switch between IST, ET and UTC. Daily and longer bars keep the exchange trading date. The extended hours checkbox applies to intraday bars. Split adjustment suppresses live overlays.
4. Open `/api/v1/market/us/provider/status`. Check the feed, error, last event and acknowledged subscription count. Opening the same ticker twice should consume one slot. During a regular session check the current bar and the next completed minute. A successful subscription alone does not verify trade delivery.
5. The following read-only check compares repeated history reads. On a new install, wait for the requested windows to complete before comparing. To check offline reads, restart with `ALPACA_ENABLED=false` against the same database.

```powershell
$base = 'http://localhost:8080/api/v1/market/us'
$to = [DateTime]::UtcNow
$from = $to.AddDays(-7)
foreach ($ticker in 'AAPL','NVDA') {
  $url = "$base/stocks/$ticker/history?interval=1m&from=$($from.ToString('o'))&to=$($to.ToString('o'))"
  $history = Invoke-RestMethod $url
  $history.syncStatus
  $history.candles.Count
  ($history.candles.start | Sort-Object -Unique).Count
}
```

## Routes

All paths below share `/api/v1/market/us`. Historical responses use epoch **milliseconds** in `candles[].start`, matching Market Pulse. TradingView converts them to seconds in the existing chart renderer.

| Method | Path | Inputs |
| --- | --- | --- |
| GET | `/instruments`, `/instruments/search` | Optional q, page and size up to 200 |
| GET | `/watchlist` | Configured US dashboard tickers |
| GET | `/stocks/{symbol}/history` | interval, from and to as ISO instants, optional extended and adjustment (raw or split) |
| GET | `/stocks/{symbol}/snapshot` | Single normalized quote |
| GET | `/stocks/snapshots` | symbols, comma separated up to 100 |
| GET | `/stream` | SSE with symbols, priority, interval and extended |
| GET | `/market-status`, `/provider/status` | Session, health and queue information |
| GET | `/sync/status`, `/sync/status/{symbol}` | Optional page, 100 checkpoints per page |
| POST | `/sync/{symbol}` | Queue a refresh with optional adjustment |

The sync routes require the existing unlocked portfolio session in `X-Portfolio-Session`. Never pass the token in the URL. There are no broker write operations. The upstream client supports bars, latest bars, latest trades, latest quotes, snapshots, the active US equity catalog and the exchange calendar.

## Configuration

All entries take the `alpaca.` prefix. Use Spring property overrides or the corresponding environment variables. Restart after changing credentials, feed or entitlement.

| Properties | Defaults |
| --- | --- |
| enabled, feed, timeout | true, iex, 20s |
| data-base-url, account-base-url | https://data.alpaca.markets and https://paper-api.alpaca.markets |
| websocket-url | wss://stream.data.alpaca.markets/v2/ followed by the configured feed |
| symbols, watchlist | 30 default equities and ETFs in AlpacaProperties, existing Twelve Data US watchlist |
| websocket.max-symbols, websocket.unsubscribe-grace-period | 30, 30s |
| websocket.reconnect-enabled, websocket.reconnect-initial-delay, websocket.reconnect-max-delay | true, 2s, 60s |
| history.enabled, history.minute-days, history.five-minute-days, history.daily-years | true, 90, 365, 10 |
| history.page-size, history.requests-per-minute, history.max-concurrency, history.adjustment | 10000, 180, 3, raw |
| sync.enabled, sync.startup-enabled, sync.reconciliation-enabled | true, true, true |
| sync.maintenance-cron, sync.reconcile-cron, sync.close-cron | 03:10 daily, every 15 minutes during the weekday extended session, and 10 minutes past 13, 16 and 20 on weekdays, in New York |
| sync.poll-delay, sync.retry-delay | 2s for checking due snapshots and 5m for retrying failed or interrupted windows |

IEX is a single venue. Its prices and volume can differ from consolidated data. Select SIP only with the relevant entitlement and a matching stream URL. Data authentication or permission rejection suspends data requests until restart. An account metadata failure leaves market data available. The calendar falls back to its cached copy, then to weekday hours if the calendar has never been available. Early closes and holidays require calendar coverage.

## Storage and recovery

- `us_stock_candles` is a regular MongoDB collection with one unique ascending compound index on instrumentId, provider, feed, timeframe, adjustment and timestamp. The equality prefix and timestamp support range reads. No TTL. Native 1m, 5m and 1D bars are stored separately. Derived intervals are computed on reads.
- `us_stock_sync` uses deterministic window IDs and indexes on symbol plus descending lastAttempt and on feed, status and lease. Window duration is 7, 28 or 365 days by base interval. The through checkpoint advances only after all pages have persisted, including successful empty ranges. Windows can begin before the configured lookback because their boundaries are aligned. Overlapping writers compete for a six-minute lease. There is no destructive migration.
- `us_stock_instruments` uses US-prefixed IDs and a unique symbol index. Metadata upserts preserve unrelated fields. `market_session_calendars` stores the exchange schedule under the US ID.
- The service reads US ticker IDs from `portfolio_scopes` and confirmed `portfolio_imports`. Valuations are a presentation overlay using quantity, per-unit cost, previous close and the existing USD/INR quote. Broker snapshots and saved portfolio history are unchanged. Holdings without a supported exchange-prefixed ticker retain their broker valuation.
- History reads return local data first and queue missing coverage. A single request spans at most 16 days for 1m or 3m, 70 days for 5m through 4h and 3700 days for longer intervals. The UI pages left and refreshes syncing windows. Corrected minute bars replace earlier values. Rolling five-minute overlays use recent minute data, and scheduled REST reconciliation refreshes native bars. Split histories have independent checkpoints and daily refreshes.
- One streaming connection per Trading process uses acknowledged trades, quotes, bars, corrected bars, daily bars and status subscriptions. Active charts precede portfolios, watchlists, widgets and recently released symbols. Visible overflow refreshes by REST about every 20 seconds, background holdings about every minute and closed markets about every 15 minutes. The stream is sampled for browser updates. Micrometer counters and gauges use the alpaca prefix.
- Run one Trading market data process per Alpaca account. Mongo leases coordinate history writes. WebSocket ownership, live quote state and rate budgets are process-local. Horizontal replication would require a shared stream owner and fan-out.

## Change map

Trading additions under `src/main/java/com/markews/data_ingestion/alpaca/` are AlpacaProperties, AlpacaClient, AlpacaStore, AlpacaHistory, UsMarket, UsInstruments, AlpacaSubscriptions, AlpacaPrices, AlpacaSocket and UsMarketController. The matching test package adds AlpacaTest and AlpacaSmokeTest. Trading also updates build.gradle.kts, .gitignore and twelvedata/TwelveDataMarkets.java.

Order Flow adds market-pulse/usMarket.ts and portfolio/usValuation.ts with colocated tests. It updates vite.config.ts, server/index.mjs and these files under src.

- components/market-pulse — MarketLists.tsx, NiftyCandlestickChart.tsx and NiftyChartPanel.tsx
- features/market-pulse — CommoditiesPage.tsx, ForexPage.tsx, IndexAnalysis.tsx, MarketPulsePage.tsx, StockScreener.tsx, Stocks.tsx, chartWorkspace.ts, indexModel.ts, indicators/niftyCandles.ts, marketSearchData.ts, overviewChartData.ts, useWatchlist.ts and watchlistDataService.ts
- features/portfolio — PortfolioPage.tsx, PortfolioTables.tsx and portfolioApi.ts

Screenshots are in `order-flow/docs/alpaca/light.png` and `dark.png`. The light preview uses the light page theme with the existing dark chart canvas.

## Checks

Run `.\gradlew.bat build` in Trading. For the separate opt-in smoke test, start local MongoDB and set `$env:RUN_ALPACA_SMOKE='true'` for `.\gradlew.bat test --tests '*AlpacaSmokeTest' --rerun-tasks`. It reads the private file, calls Alpaca for AAPL and NVDA, repeats historical writes and removes only its own random temporary database. Clear the opt-in setting afterward. Normal tests use mock provider responses.

Run `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run build` and `npm.cmd audit` in Order Flow. The separate Node provider checker covers the derivatives board. Alpaca runs within Trading and has no MF_PROVIDER setting.

