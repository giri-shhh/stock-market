# Upstox in Market Pulse

Market Pulse shows Upstox quotes for the Indian and global indices, the Indian Stock Heatmap, USD/INR, and Oil (WTI). Quick Tickers shares the Nifty 50 and USD/INR quotes with their panels. The Nifty 50 chart plots provider one-minute closes for the active IST session or the latest completed session available from history. A recent bar can be provisional until Upstox REST confirms it. The chart shows the session date and the quote's source time separately.

## Order Book indicator

In the chart indicator picker, choose **Order Book** on a supported cash equity, NIFTY option or MCX futures chart. Spot indices do not have a tradable order book. Preferences are local to each layout and slot. The wall threshold is the minimum percentage of that side's displayed quantity at one price. The chart labels the largest qualifying visible level per side. Totals and imbalance use the returned levels only. A one-sided book can reach +1 or −1. No imbalance is plotted for an empty book.

Forward both GET routes below to Trading. The browser receives named `snapshot` and `depth` events via SSE. Disable buffering. Trading uses its existing Upstox WebSocket in full mode and releases dynamic subscriptions when the last viewer leaves.

- `/api/v1/market/upstox/order-book/stream?stock=nse-reliance`
- `/api/v1/market/upstox/order-book/history?stock=nse-reliance&from=START_MS&through=END_MS&seconds=15`

Use the exchange-qualified stock ID for equities. For derivatives, supply the underlying `stock` or `index` and the listed `contract` key. Add `expiry` (YYYY-MM-DD) for options. MCX needs only `contract` and `expiry`. URL-encode instrument keys.

Trading records live, timestamped depth while a depth viewer is subscribed. The MongoDB time-series collection `upstox_depth` is created on first use. Configure `UPSTOX_DEPTH_BUCKET_SECONDS` (default 5, range 1–3600) and `UPSTOX_DEPTH_RETENTION_DAYS` (default 14, range 1–3650) before starting Trading. MongoDB must permit time-series collection creation and retention changes. The bounded write buffer retries during storage outages and drops the oldest pending bucket after 10,000 entries. History returns the last observed snapshot per bucket, up to the latest 6,000 buckets. Choosing a finer chart interval cannot recover discarded samples. The heatmap uses recorded and live buckets, and OBI uses the latest sample in each chart candle. Missing observations remain gaps. REST snapshots can populate the panel outside trading hours and never seed historical depth.

Run `.\gradlew.bat test --tests "*upstox*"` with Java 21. Set `DEPTH_TEST_MONGO_URI` to a test MongoDB server to exercise time-series TTL, aggregation and readback in an isolated temporary database. In Order Flow run `npm test -- orderBook`.

## Run locally

Generate a free [Upstox Analytics Token](https://upstox.com/developer/api-documentation/analytics-token/) in Developer Apps. Set it in the Trading backend's environment. In PowerShell, use a masked prompt to keep the token out of command history.

```powershell
Set-Location trading
$env:SPRING_PROFILES_ACTIVE = 'dev'
$upstoxSecret = Read-Host 'Upstox Analytics Token' -AsSecureString
$env:UPSTOX_ANALYTICS_TOKEN = [System.Net.NetworkCredential]::new('', $upstoxSecret).Password
.\gradlew.bat bootRun
```

With the `dev` profile, you can also set `UPSTOX_ANALYTICS_TOKEN` in the private `~/.market-pulse/indmoney.properties` file and restart Trading. This works when launching from an IDE.

In a second terminal, run `npm.cmd run dev:web` from `order-flow/` and open the Vite root URL printed by the command. The same-origin proxy defaults to Trading at `http://127.0.0.1:8080`. Set `TRADING_API_TARGET` if Trading runs elsewhere. For a separately hosted dashboard, forward `/api/v1/market/upstox` and its `/nifty-50/candles`, `/usd-inr/candles`, `/wti/candles`, `/stocks/{id}/history`, and `/stream` routes to Trading. Stream SSE without proxy buffering.

## IPO Market

See [IPO prospectus storage and backfill](ipo-documents.md) for background downloads, version history, verification and administrator setup.

Open `/ipos` in Market Pulse. Set the current `UPSTOX_ACCESS_TOKEN` from the [Upstox OAuth login](https://upstox.com/developer/api-documentation/authentication/) in the **Trading** service environment. The same variable is used by the Order Flow Node provider. When it is set in `order-flow/.env`, supply it to Trading as well. The Analytics Token is used for market data feeds. When the OAuth token expires, renew it through Upstox and restart Trading with the new token.

My Applications uses the existing portfolio PIN and owner configuration. Add an `UPSTOX` entry to the owner's `PORTFOLIO_OWNERS_JSON` accounts with a local account ID and `tokenEnv` pointing to that account's current OAuth token in Trading. See [Portfolio setup](portfolio.md). The tracker connection and the signed-in owner's application connection are configured independently.

| Market Pulse endpoint | Purpose |
| --- | --- |
| `GET /api/v1/market/ipos` | Search or browse by `status` (default `open`, or `all`), `issueType` (`regular` or `sme`), `search`, `page` and `records` (up to 30). |
| `GET /api/v1/market/ipos/{id}` | Issuer terms, timeline and registrar details. Use the ID from the tracker. |
| `GET /api/v1/portfolio/ipo-accounts` | Upstox connections configured for the current portfolio session. |
| `GET /api/v1/portfolio/ipo-applications` | Private results for the selected `account`, with `page` and `records`. |

Both portfolio reads require `X-Portfolio-Session` and disable response caching. Vite development and preview and the Node production host forward these paths to Trading. When hosting separately, route the same API paths to Trading on the dashboard origin.

[Upstox IPO list](https://upstox.com/developer/api-documentation/get-ipos/) · [IPO details](https://upstox.com/developer/api-documentation/get-ipo-details/) · [IPO orders](https://upstox.com/developer/api-documentation/get-ipo-orders/)

## Verify during a trading session

1. Open Market Pulse during the regular NSE session, for example between 10:00 and 14:00 IST on a trading day. Check India VIX in Indian Indices and Nifty 50 in both Indian Indices and Quick Tickers. In the Indian Stock Heatmap, select a tile and change the dashboard range to verify that its chart follows the selection. [NSE market timings](https://betanseapi.nseindia.com/static/market-data/market-timings)
2. Select 1D and check the session date and most recent minute in the chart. For a direct check, read `/api/v1/market/upstox/nifty-50/candles` on the dashboard origin. Bar starts should be unique and ascending.
3. Open another tab. Each tab should have one browser EventSource request to `/api/v1/market/upstox/stream`. Trading should log one successful Upstox feed connection for both tabs. Scope this check to one Trading process.
4. Toggle the browser offline and back online while Trading continues running. The browser should refresh snapshots and resume streaming. To verify upstream recovery separately, briefly interrupt Trading's connection to Upstox. Trading should reconnect, resubscribe, and backfill any missed Nifty minutes. Confirm recovered bars remain unique.
5. Outside the session, check for `Market closed` and the timestamp of the last quote. Run Trading without the token to check that the Upstox rows show `Unavailable` while CoinDCX and the calendar continue to render.

## NIFTY intraday indicators

On Overview, open **Indicators** on the intraday chart and select **NIFTY intraday**. The preset selects 15m, puts six studies on the price pane, and adds MACD, ATR, and RSI below. The chart saves the selected studies and pane sizes in the browser. Use the chart’s instrument selector to use the same layout with an NSE equity.

NIFTY 50 spot has no verified traded volume. Volume and Session VWAP stay selected and display a dash on the index. NSE equities use the historical candle’s volume or the live one-minute OHLC volume. A missing field stays missing, an explicitly provided zero stays zero, and cumulative session volume (`vtt`) never feeds a candle. Session VWAP uses HLC3 and traded volume from the selected interval, resets at the exchange session, and waits for complete minute coverage from the regular session open after a midday load or reconnect. [Historical candle contract](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/) · [Market Data Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/)

Supertrend starts bearish on the first bar with a seeded Wilder ATR. It carries forward both final bands and reverses on a close strictly beyond the active band. A close equal to that band retains the previous direction. An open candle previews the result from the last committed bar.

Add **Pivot Points Standard** from the same picker. The default shows three Traditional pivot sets. Auto selects Daily through 15m, Weekly for longer intraday charts, and Monthly on daily charts. `/api/v1/market/upstox/pivot-history` supplies the previous completed Upstox candle in the selected resolution and recent NSE calendar bounds. Missing source candles leave their dependent sets empty. Earlier intraday price bars come from the chart’s existing 28-day minute history. [Upstox candle history](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/) · [NSE timings via Upstox](https://upstox.com/developer/api-documentation/get-market-timings/)

## GIFT Nifty and USD/INR

- **GIFT NIFTY** uses `GLOBAL_INDEX|SGX NIFTY` and displays index points. On 23 November 2026, the authenticated Full Market Quotes V3 batch returned GIFT Nifty and all four domestic quotes. Standard Feed V3 `ltpc` delivered several distinct GIFT Nifty source timestamps.
- **USD INR** uses `GLOBAL_INDICATOR|USDINR` and displays INR per USD. The standard Feed V3 returned a timestamped `ltpc` quote before and after resubscription. Its source time stayed unchanged during the after-hours probe. Full Market Quotes V2 returned `UDAPI1087`. Full Market Quotes V3 and LTP V3 returned `UDAPI100095`. Check for successive USD/INR ticks during an active FX session.

The Global Instruments file leaves `price_quote_unit` blank for these entries and lists update cadences of 120 seconds for GIFT Nifty and 20 seconds for USD/INR. [Global Instruments file](https://assets.upstox.com/market-quote/instruments/exchange/global.json.gz) · [Catalog documentation](https://upstox.com/developer/api-documentation/instruments/#global-instruments) · [NSE IX specifications](https://www.nseix.com/markets/about-our-products/equity-derivatives-updated) · [RBI exchange-rate convention](https://www.rbi.org.in/home.aspx)

GIFT Nifty takes a REST snapshot at startup and after reconnect. It refreshes in the background when there is no fresh feed quote. A current REST quote displays as `Snapshot`. USD/INR uses the shared WebSocket and shows `Unavailable` until a usable quote arrives. Upstox rejects the REST quote batch when it includes the USD/INR key.

Global freshness uses the quote's source time, `last_trade_time` for REST and `ltt` for the feed. GIFT Nifty becomes stale after five minutes and USD/INR after three. Stale rows retain their value and source timestamp. Poll time, socket heartbeats, and NSE/BSE market status leave that source time intact.

Trading serves USD/INR one-minute closes at `/api/v1/market/upstox/usd-inr/candles` and loads the latest available session from historical candles when intraday data is unavailable.

## Watchlist and transport

The `upstox.watchlist` entries in `application.yaml` map stable dashboard IDs to instrument keys and units. Trading makes one batched Full Market Quotes V3 request for the REST-capable entries at startup and after reconnect. The shared V3 feed uses `full` for Nifty 50 and `ltpc` for the other instruments. Missing rows in a successful quote response leave the rest of the batch usable. Set `UPSTOX_GLOBAL_REFRESH_INTERVAL` between `20s` and `5m` to control the fallback quote batch and WTI candle refresh. The default is `60s`. [Instrument catalog](https://assets.upstox.com/market-quote/instruments/exchange/global.json.gz) · [Full Market Quotes V3](https://upstox.com/developer/api-documentation/get-full-market-quote-v3/) · [Market Data Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/)

## MCX metals

Market Pulse resolves standard Gold, Silver and Copper futures from the Upstox MCX instrument master. The stable dashboard IDs are `gold`, `silver` and `copper`. The shared Upstox quote and SSE payloads include the selected instrument key, master trading symbol, expiry, quote unit, lot size, and freshness. After hours, Trading can verify the baseline with the selected contract's daily candle for the MCX trading date preceding the last trade. [Upstox MCX instrument master](https://assets.upstox.com/market-quote/instruments/exchange/MCX.json.gz)

Set `UPSTOX_MCX_ROLL_TRADING_DAYS` to a value between `0` and `5`. The default of `0` keeps the nearest eligible contract through its MCX expiry session. A value of `1` rolls during the trading date before expiry. The calendar counts any partial MCX session as a trading date and skips dates with no MCX session. If future timings are temporarily unavailable, Trading uses the default expiry rule until it can verify the configured cutoff. [Upstox market timings](https://upstox.com/developer/api-documentation/get-market-timings/) · [MCX trading hours](https://www.mcxindia.com/market-operations)

Gold is quoted in INR per 10 g and Silver and Copper in INR per kg. The dashboard's 1D sparklines use minute candle closes for the selected contract and quote session. A row can display a quote while its candles are unavailable. [MCX Gold](https://www.mcxindia.com/products/bullion/gold) · [Silver contract details](https://upstox.com/commodity-market-trading/mcx-silver-price/) · [Copper contract details](https://upstox.com/commodity-market-trading/mcx-copper-price/)

The Commodities page at `/commodities` uses the same roll rule for standard Gold, Silver, Crude Oil, Natural Gas, Copper, Zinc and Aluminium. The futures table and chart picker can select other eligible expiries. When Market Pulse is hosted separately, forward `/api/v1/market/upstox/mcx/` to Trading and disable buffering for its `/stream` endpoint. History and stream requests use both `instrumentKey` and `expiry` from the contract catalog.

## Stocks screener

Market Pulse screens Indian equities at `/stocks`. Nifty 50 and Nifty 500 use the official NSE Indices rosters. All Stocks and global search also include configured equities and company listings from the [Upstox NSE instrument master](https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz). Discovery accepts NSE_EQ keys with INE ISINs, a symbol and name, and series EQ, BE, BZ, SM or ST. BSE coverage remains limited to configured listings. Screen state lives in the browser URL. [Nifty 50 roster](https://archives.nseindia.com/content/indices/ind_nifty50list.csv) · [Nifty 500 roster](https://archives.nseindia.com/content/indices/ind_nifty500list.csv)

Trading refreshes the master and parsed catalog on demand using hourly caches. A failed refresh can reuse cached data for up to a day. Once global search has requested stocks, it reloads the catalog hourly while the tab remains open. To investigate a missing symbol, compare the master with `GET /api/v1/market/upstox/stocks/catalog` and check the response's `partial` flag. An IPO can appear in the IPO feed before Upstox publishes a cash listing. New listings can be searched before their first quote or historical candle is available.

`GET /api/v1/market/upstox/stocks/screener` accepts a universe, scan, grouping, sort, direction, search, filters, and a zero-based page with up to 100 rows. It returns the page, full result count and group totals, and coverage for the selected universe. Trading combines the existing quote cache with batched Full Market Quotes V3 snapshots. Most Active uses session volume multiplied by the provider's average trade price where available and falls back to session volume as the ranking field when there is no traded value coverage. [Full Market Quotes V3](https://upstox.com/developer/api-documentation/get-full-market-quote-v3/)

Pass an optional listing ID such as `selectedId=nse-reliance` to check whether a preview still belongs to the filtered results. The boolean `selectedMatches` covers every page and is false when the ID is omitted. It replaces the full `matchingIds` array. Apply this flag only to the selection sent with that request.

The first request per universe starts a background load. Subsequent requests share the last completed snapshot and trigger one refresh when it reaches 25 seconds. While `refreshing` is true, retry after one second. If `coverage.universeSize` is also zero, wait for the first usable snapshot before interpreting counts or clearing the selection. Trading stops serving snapshots after 100 seconds and returns 503 if a refresh fails without a usable snapshot. Market Pulse polls every 25 seconds when the snapshot is ready.

Trading loads NSE final cash-market files in the background for five completed-session closes and the 20 completed sessions before the quote session. Volume Breakout uses current session volume divided by that daily average. Missing and zero baselines are excluded. A new 52-week high or low requires a matching current session extreme and corroboration from the previous session. The screener offers sector data from the rosters. Market-cap buckets and finer industry classifications remain unavailable. [NSE cash-market reports](https://www.nseindia.com/all-reports)

The screener and stock fundamentals share the [NSE market capitalization report](https://nsearchives.nseindia.com/content/circulars/CMTR60423.pdf) from the daily [press archive](https://nsearchives.nseindia.com/content/circulars/CMTR70563.pdf). Trading looks back up to seven calendar days from the 18:00 IST cutoff and matches NSE equity symbols. The screener returns closing values in rupees as `marketCap`, with the report date in `coverage.marketCapDate`. Hover over a value for the amount in crore and the closing date. Missing values sort last in both directions. A refresh failure can reuse a cached report for up to four days.

## Stock detail

A detail URL looks like `/stocks/nse-reliance?tab=technicals&interval=15m`. Existing watchlist listings keep their exchange-qualified IDs. Additional NSE listings use `nse-isin-{isin}` IDs and resolve through `/{id}/listing`. Trading validates configured cash keys against the Upstox instrument master and checks their F&O eligibility against contracts for that underlying.

Forward `/api/v1/market/upstox/stocks` and its subpaths to Trading. Each listing exposes `quote`, `stats`, `minute`, `daily`, `depth`, `stream`, `fundamentals`, `financials`, `corporate-actions`, and `news`. Eligible listings also expose `expiries`, `chain`, `futures`, and `contract-depth`. The existing heatmap sparkline uses the original watchlist ID, for example `/api/v1/market/upstox/stocks/reliance/history?range=1D`.

- The header reads the shared quote cache. Session statistics and the 52-week range come from Full Market Quotes V3. The chart uses historical and streamed OHLCV. The VWAP estimate needs continuous minute coverage with volume from the session open. [Full Market Quotes V3](https://upstox.com/developer/api-documentation/get-full-market-quote-v3/)
- Forward SSE without buffering. A chart viewer can upgrade a subscribed equity to `full` on the shared Upstox connection. Viewers share that upgrade, and the last disconnect restores the configured mode. Other roster equities use REST quotes. Standard `full` supplies up to five levels on each side. Depth has its own Upstox frame or REST response time. [Market Data Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/) · [Analytics Token](https://upstox.com/developer/api-documentation/analytics-token/)
- Company data uses Upstox key ratios, consolidated quarterly income statements, and corporate actions by ISIN. The panel shows the reporting period or date when supplied. [Key ratios](https://upstox.com/developer/api-documentation/get-key-ratios/) · [Income statement](https://upstox.com/developer/api-documentation/get-income-statement/) · [Corporate actions](https://upstox.com/developer/api-documentation/get-corporate-actions/)
- News prefers recent stored articles matched by an exchange-qualified company tag. Upstox instrument-key news supplies articles when the stored feed has no matches. The F&O view uses the selected equity's contracts, and basis requires same-session quotes within 90 seconds. [Instrument news](https://upstox.com/developer/api-documentation/get-news/) · [Option chain](https://upstox.com/developer/api-documentation/get-pc-option-chain/)

## Brent crude oil

Brent uses `GLOBAL_INDICATOR|BZUSD` on the shared Upstox Feed V3 in `ltpc` mode. Upstox lists a 20-second provider refresh. The configured Analytics Token accepted the Brent WebSocket subscription and candle requests on 24 November 2026. Full Quote V3 and LTP V3 returned HTTP 400 for this key. Trading isolates commodity quote batches, retries rejected keys at a longer interval, and can use the latest completed provider one-minute candle when direct quotes and the feed are unavailable. The quote exposes this fallback as `REST_POLLING` and `CANDLE_CLOSE`. Its source timestamp is the opening timestamp of that one-minute bar. [Global Instruments](https://upstox.com/developer/api-documentation/announcements/global-instruments/) · [Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/) · [Intraday candles](https://upstox.com/developer/api-documentation/v3/get-intra-day-candle-data/)

Trading reads the published global schedule in Asia/Kolkata and reports `CLOSED` outside the weekly window. The weekly schedule opens Sunday at 03:30 and closes Saturday at 02:35 IST. Inside the window, the service reports `UNKNOWN` until it has current Upstox market status. Session OHLC comes from the provider's quote or candles. Previous close comes from the provider's quote or feed when present. Zero placeholders for unsupported volume and open interest become null. [Instrument catalog](https://assets.upstox.com/market-quote/instruments/exchange/global.json.gz) · [Historical Candle V3](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/)

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `UPSTOX_ANALYTICS_TOKEN` | empty | Trading process credential |
| `UPSTOX_BRENT_ENABLED` | `true` | Enable the configured commodity |
| `UPSTOX_BRENT_TRANSPORT` | `WEBSOCKET` | Set `REST_POLLING` to use REST for Brent |
| `UPSTOX_BRENT_REST_FALLBACK_ENABLED` | `true` | Allow REST quote ingestion during WebSocket interruptions |
| `UPSTOX_BRENT_REFRESH_INTERVAL` | `20s` | Polling cadence, configurable up to five minutes |
| `UPSTOX_BRENT_STALE_THRESHOLD` | `90s` | Source-age threshold for stale quotes |
| `UPSTOX_BRENT_BACKFILL_DAYS` | `90` | Daily archive startup window |
| `UPSTOX_BRENT_RETENTION_DAYS` | `400` | Maximum retention in MongoDB |

Add another indicator under `upstox.commodities` with its own instrument key, symbol, display name, currency, unit, and provider refresh interval. To move WTI to this configuration, remove its existing `upstox.watchlist` entry and migrate the WTI card to the commodity API. Instrument keys are unique across both sets.

Trading reuses `market_quotes` and `market_candles` with provider-specific unique indexes and TTL fields. `market_candle_coverage` tracks completed history requests, including retry windows for empty responses. Trading restores the latest quote, incrementally fills missing archive windows within the Upstox date limits, and reconciles the provider's in-progress candles. Set retention and access for your permitted Upstox data usage. EIA daily spot reference prices are available through their own routes. [EIA reference data](eia-brent.md)

### Verify Brent with a real token

1. Start MongoDB and follow [Run locally](#run-locally) to set the Analytics Token and start Trading. Open Market Pulse and check the single Brent row for USD/bbl, source timestamp, session state, and data freshness.
2. Read `/api/v1/market/commodities/brent/status` to check `providerStatus`, `websocketConnected`, `storageAvailable`, and the quote's actual transport. Compare the quote's `sourceTimestamp`, `receivedAt`, `lastSuccessfulFetchAt`, and `lastPriceChangeAt` during a series of updates.
3. Open the Brent chart and try a short and a long range. The candle API is `/api/v1/market/commodities/brent/candles?interval=5m&range=1D`. Supported intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `1d`, `1w`, and `1mo`. Supported ranges are `1D`, `5D`, `1M`, `3M`, `6M`, and `1Y`. A missing history range returns available bars with a `pending` or `partial` flag while Trading fills it.
4. Read `/api/v1/market/upstox/stream` and look for the initial `market-quote-status` event and subsequent `MARKET_QUOTE_UPDATED` events. An unchanged price can advance its timestamp via status events. Follow the shared stream before and after reconnecting the browser.
5. Set `UPSTOX_BRENT_TRANSPORT=REST_POLLING` and restart Trading to verify fallback on demand. Restart without the token after persistence has run to confirm the stored quote remains readable.
6. Read `/api/v1/market/commodities/brent/metrics` for timestamp-aligned one-hour, 24-hour and seven-day returns, session change, direction, and distances from session extremes. Missing comparisons return null. These metrics can be combined with USD/INR, GIFT Nifty, global indices, and India VIX in a downstream sentiment model.

Actuator exposes the `upstox.global.api.request` timer with request counts and latency by operation and outcome, plus `upstox.global.api.errors`, `upstox.global.rate.limits`, `upstox.global.websocket.connected`, `upstox.global.ingestion.last.success`, `upstox.global.quote.age.seconds`, `upstox.global.backfill.failures`, and `upstox.global.storage.errors`.

### Global quote verification, 24 November 2026 IST

| Dashboard benchmark | Exact key | Full Market Quotes V3 | Feed V3 |
| --- | --- | --- | --- |
| S&P | `GLOBAL_INDEX\|^GSPC` | Returned in batch | Successive timestamps |
| US Tech 100 | `GLOBAL_INDEX\|IXIX` | Returned in batch | Successive timestamps |
| FTSE 100 | `GLOBAL_INDEX\|^FTSE` | Returned in batch | Timestamped quote received |
| DAX | `GLOBAL_INDEX\|^GDAXI` | Returned in batch | Timestamped quote received |
| Nikkei 225 | `GLOBAL_INDEX\|^N225` | Returned in batch | Timestamped quote received |
| Oil (WTI) | `GLOBAL_INDICATOR\|CLUSD` | HTTP 400, `UDAPI100095` | Successive timestamps |

The WTI Intraday Candle V3 request returned 52 valid one-minute bars for the 1D sparkline. Global rows use their own source timestamps and freshness thresholds. Their session state stays unknown because the connector has no verified per-instrument session calendar.

### Nifty 50 backfill

The 24 November after-hours probe returned zero from Intraday Candle V3 and zero for 23 November in Historical Candle V3. The most recent historical date returned was 20 November with 375 bars. Trading can start a chart session with two distinct feed minutes when candle REST is delayed. It saves the chart in MongoDB and reloads the latest saved session after restart. REST can confirm provisional candles and fill missing minutes as the archive becomes available. Trading retains saved sessions for 28 days. [Intraday candles](https://upstox.com/developer/api-documentation/v3/get-intra-day-candle-data/) · [Historical candles](https://upstox.com/developer/api-documentation/v3/get-historical-candle-data/)

Set `LOGGING_LEVEL_COM_MARKEWS_DATA_INGESTION_UPSTOX=DEBUG` to trace quote keys and source timestamps, and candle counts from the upstream response through the API.

The quote API includes the domestic quote's IST session. The candle API includes the chart session, first and last candle starts, and the previous close when available for that session. If the quote is newer than the candles, Market Pulse shows that quote in the headline and labels the chart with its session date. Trading polls open domestic indices alongside the global fallback batch when their individual stream quotes stop updating. Market Pulse labels a fresh quote `Snapshot` when it receives that quote over HTTP during a stream interruption.

## Index terminal

Market Pulse opens the configured directory at `/indices` and an index at `/indices/:indexId`. The detail route accepts `tab` in its query string and defaults to Terminal. Serve these browser routes through the Market Pulse `index.html` and proxy `/api/v1/market/upstox/indices` and its subroutes to Trading. The existing quote SSE and Nifty minute candle cache serve the dashboard and terminal.

The index directory exposes `insights` flags for constituents, history, futures depth and depth streaming. The Overview picker uses these independently of the index detail tabs. Each route below is relative to `/api/v1/market/upstox/indices/{id}`.

- `constituents` uses [NSE Indices](https://www.niftyindices.com/indices/equity/sectoral-indices/nifty-bank) rosters for configured NSE equity indices and [BSE Sensex membership](https://www.bseindices.com/indices-details/code/16/) matched by scrip code to the BSE instrument master. Trading batches missing quotes. A missing return is excluded from breadth.
- `constituent-history` and `constituent-movement` use the current roster and NSE closes. Sensex supports daily returns only. The historical slider changes breadth and movement together.
- `futures`, `depth?contract=…` and `depth/stream?contract=…` support Nifty 50, Bank Nifty, Fin Nifty, Nifty Next 50 and Sensex subject to active contracts. Lookup requires the exact underlying and exchange. Depth remains current when past returns are selected. Option depth also requires expiry.
- The chart loads the latest session first. Nifty 50 and equity charts request `warmup=true` on their existing candle routes to display the preceding 28 calendar days without an indicator. Other indices load preceding sessions with `minute?before=YYYY-MM-DD`. Each minute page covers up to 28 calendar days.
- On the 1D index chart, pan left to load earlier daily bars with `daily?before=YYYY-MM-DD`. Both endpoints exclude the supplied IST date. Omitting `before` keeps the original snapshot behavior for statistics and other panels.

The dashboard card and Options tab read the same Trading snapshot for a given expiry. `GET /api/v1/market/upstox/indices/nifty-50/chain` defaults to the nearest active expiry. Trading discovers contracts from Upstox and uses NFO session timings for rollover, with 15:30 IST as the standard cutoff for an expiring index contract. The read-only Analytics Token supports the option contracts and chain APIs. [Option contracts](https://upstox.com/developer/api-documentation/get-option-contracts/) · [Option chain](https://upstox.com/developer/api-documentation/get-pc-option-chain/) · [Market timings](https://upstox.com/developer/api-documentation/get-market-timings/) · [NSE expiry-day timings](https://nsearchives.nseindia.com/web/mediaattachment/2026-11/FAQs_for_CM_and_FO_FOR_CAS_2.0_20261109152618.pdf) · [Analytics Token](https://upstox.com/developer/api-documentation/analytics-token/)

The browser polls every 25 seconds and marks snapshots stale at 90 seconds of age. Trading refreshes a requested expiry at most once every 20 seconds during the session and every two minutes outside a confirmed session. It refreshes the contract catalog at most every five minutes during normal operation. HTTP 429 shares the connector's `Retry-After` backoff with a 60-second minimum. A failed refresh serves the last available snapshot as stale when one exists. The published limits for standard APIs are 50 requests per second, 500 per minute, and 2,000 per 30 minutes per API per user. [Rate limits](https://upstox.com/developer/api-documentation/rate-limiting/)

The dashboard and Options tab receive live last traded prices and open interest through `/api/v1/market/upstox/indices/nifty-50/chain/stream?expiry=YYYY-MM-DD`. Trading shares full-mode subscriptions on its existing Upstox socket and prioritizes nearer expiries within the shared `UPSTOX_OPTION_STREAM_KEYS` budget. The default is 500 keys. Set it to `0` to use snapshots only. Live open interest updates the displayed PCR. REST snapshots supply IV, Greeks, the five-minute PCR trend, and fallback prices and open interest. Forward the stream route to Trading with proxy buffering disabled. [Market Data Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/)

Trading uses Upstox's `oi` and `prev_oi` quantities as supplied. The API example's previous OI values match the NSE bhavcopy quantities for the same contract keys and 75-unit lot size. Trading keeps optional provider as-of time separate from its fetch time. OI PCR divides total known put OI by total known call OI across the expiry. Each side needs OI for at least 80% of its listed contracts for an incomplete result to qualify as Partial. Zero OI counts toward coverage. A five-minute change needs identical listed and OI-covered contract keys within 30 seconds of the target and in the same verified session. With a market-hours token, verify expiry rollover and the five-minute comparison across successive polls. [Option chain example](https://upstox.com/developer/api-documentation/get-pc-option-chain/) · [NSE F&O bhavcopy, 11 February 2025](https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_20250211_F_0000.csv.zip)

Market Pulse requires signed-in broker account authorization before it can show personal orders. Upstox documents read-only Orders under its static-IP requirements. [Analytics Token](https://upstox.com/developer/api-documentation/analytics-token/)
