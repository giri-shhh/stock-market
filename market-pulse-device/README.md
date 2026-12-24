# Market Pulse Clock

The standalone 8∶3 clock runs on a Windows desktop with no device hardware. The clock and display settings work even if the feed is unavailable. **MOCK** is the default. It needs no backend and always shows DEMO. **LIVE** uses the authenticated Trading service and never substitutes simulated prices.

## Start the display

Use Node.js 22.18 or later, npm and Chromium. From the repository root run

```powershell
cd market-pulse-device
npm ci
npm run dev
```

Open [the clock](http://127.0.0.1:5196/) or [the simulator](http://127.0.0.1:5196/simulator). Use `npm.cmd` if PowerShell blocks npm scripts. The bare screen fills 1920 × 720, 1280 × 480 and 2560 × 960. Other viewports center it with black margins. All fonts, including the rupee glyph, and icons ship locally.

## Start Trading for live mode

Use JDK 21, the included Gradle wrapper and the existing MongoDB configuration. Start **one** instance of the updated Trading service. If port 8080 is already serving an older build, restart that instance with its original environment when safe. Running a second production ingestion process would duplicate broker connections.

Set `UPSTOX_ANALYTICS_TOKEN` in the backend environment as described in [Upstox setup](../trading/docs/upstox.md). Use an existing [Market Pulse owner](../trading/docs/portfolio.md), or configure a development owner without broker accounts. The following example uses a new shell for local development. Keep any existing owner configuration when using an established environment.

```powershell
cd trading
$env:SPRING_PROFILES_ACTIVE = 'dev'
$env:PORTFOLIO_OWNERS_JSON = '{"clock":{"pinEnv":"CLOCK_OWNER_PIN"}}'
$env:CLOCK_OWNER_PIN = [System.Net.NetworkCredential]::new('', (Read-Host 'Four digit owner PIN' -AsSecureString)).Password
$env:UPSTOX_ANALYTICS_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Upstox Analytics token' -AsSecureString)).Password
.\gradlew.bat bootRun
```

In the simulator open **Controls → Data mode → LIVE**. For the bare screen set `VITE_MARKET_DATA_MODE=LIVE` in `.env.local` and restart Vite. Enter the owner PIN in the clock header when LOCKED appears. The session uses the existing PIN validation, attempt limits, revocation and eight-hour lifetime. A Trading restart invalidates in-memory sessions. Renew the session if prompted. The browser does not persist the PIN or read the session token in JavaScript.

Use HTTPS and a same-origin reverse proxy outside loopback. Forward `/api/v1/device/` to Trading, preserve the cookie path and host, disable SSE buffering and allow long-lived connections. The UI rejects cross-origin endpoints and non-loopback HTTP. Do not place credentials in Vite configuration or query strings. Verify account entitlements and redistribution rights before deploying outside the authorized account.

## Read the screen

Select a live-mode sparkline to see the previous close, absolute change, last exchange time in IST, session state and freshness. Select again to restore the chart. The main price flashes for 350 ms based on the preceding tick. The percentage and sparkline use the previous trading close. A dash means that input is missing. MCX FUT denotes standard exchange-traded futures. These are not retail bullion prices.

**LIVE** requires a healthy device stream, a connected provider and fresh active instruments. Closed venues can coexist with live ones. **MARKET CLOSED** means all available venues are closed or on holiday. PRE_OPEN, HALTED and UNKNOWN never count as real-time trading. PARTIAL, STALE, DELAYED, CACHED and UNAVAILABLE identify degraded data. The header icon represents feed state. It does not measure Wi-Fi.

The simulator exposes backend and provider state, latest quote, SSE activity, counts, subscriptions, contract keys, expiries, freshness and snapshot round-trip time. SSE is one-way, so this timing measures REST latency. Refresh the snapshot, reload history or clear the local cache from the panel. Simulated network loss affects only this tab. Switching modes closes the previous provider. Mode changes are temporary until reload. Brightness changes preview opacity only.

| Key | Action |
| --- | --- |
| F | Toggle fullscreen on either route |
| S | Toggle simulator controls |
| Space | Pause or resume mock quotes |
| ↑ / ↓ | Adjust simulator brightness |
| R | Restore the seeded mock history |

Shortcuts yield to form controls. Click outside a control to restore them. Motion follows the OS reduced-motion setting. The timezone, time format, motion preference, theme, date, timezone visibility and mock tick interval share a validated settings entry. Reset settings after changing saved defaults.

## Data sources and architecture

Trading uses Spring Boot MVC with virtual threads and SSE. The device endpoints use the same architecture. The WebFlux client dependency does not change the servlet server. The device layer opens no broker connections and creates no MongoDB collections.

| Symbol | Existing lookup | Price and history |
| --- | --- | --- |
| NIFTY50 | `nifty-50` in `UpstoxWatchlist`, NSE_INDEX | Shared quote, one-minute state and existing candle checkpoint recovery |
| SENSEX | `sensex` in `UpstoxWatchlist`, BSE_INDEX | Shared quote and cached `UpstoxIndices.minute` |
| GOLD | `gold` in the MCX master | Standard GOLD FUT, lot 1, INR per 10 g |
| SILVER | `silver` in the MCX master | Standard SILVER FUT, lot 30, INR per kg |

`UpstoxMarkets` owns the socket, quote fallback, calendar refresh, master refresh, subscription replacement and commodity candles. `UpstoxMcxContracts` filters by segment, instrument type, exact underlying, trading symbol and lot size. The device also verifies expiry and normalized quote unit. Mini, petal, guinea and micro products are excluded. The hourly master refresh and exchange calendar select the nearest eligible contract through its expiry session. `UPSTOX_MCX_ROLL_TRADING_DAYS` accepts 0–5, default 0. When future dates cannot be verified, the shared resolver falls back to expiry-day rollover.

`DeviceMarketService` reads selection and price together under the shared state lock. Contract key and expiry isolate the baseline and chart. A new selection clears incompatible data even when its first quote is pending. Financial calculations use BigDecimal and HALF_UP for the two-decimal percentage. A missing or nonpositive close yields null changes. Market state combines exchange-specific status with the shared Upstox timings, including split sessions, early closes and holidays. Missing timings fall back to exchange status or UNKNOWN, with weekends closed when status is unknown.

`DeviceMarketHistory` sorts and deduplicates real one-minute closes, excludes other dates and out-of-session points when timings exist, and preserves first, last and bucket extrema. Shared results cache for 25 seconds or five seconds for empty results. Only candles from the quote's IST date and exact contract can appear. The clock shows **History pending** until it has at least two matching minute points. It retries pending symbols every 30 seconds, even after close, and refreshes all rows every five minutes.

The existing 30-second Upstox checkpoint worker stores changed sessions for NIFTY, on-demand SENSEX and the selected GOLD and SILVER futures in `upstox_candle_sessions`. Futures keys include both the instrument key and expiry. After midnight the SENSEX intraday lookup checks the most recent closed quote's trading date. If the provider has already cleared intraday data, restored candles can bridge the archive delay. A first run without matching saved data must wait for the provider to publish it.

`DeviceMarketStream` shares one in-memory frame per second across sockets and REST. A slow client can have only one write in flight. It skips intermediate updates and receives the latest batch when writable. Each write revalidates the owner session. Completion, errors and timeouts release subscriber capacity. Micrometer exposes `device.market.*` counts, timings and gauges through the existing observability configuration.

## API

The base path is `/api/v1/device`. A successful `POST /unlock` with the `X-Portfolio-Pin` header returns 204 and a path-scoped HttpOnly SameSite=Strict cookie. The three GET routes also accept an existing `X-Portfolio-Session` header. Invalid authorization yields 401. Use a dedicated owner for a shared clock.

| GET route | Purpose |
| --- | --- |
| `/market/snapshot` | Ordered quotes, process epoch, sequence, server time and provider health |
| `/market/history` | Session and contract matched price points. Optional `points` ranges from 4 to 150, default 120 |
| `/market/stream` | Named SSE events. Initial SNAPSHOT, then MARKET_UPDATE, MARKET_STATUS, PROVIDER_STATUS, DATA_STATUS, CONTRACT_CHANGED or HEARTBEAT |

All three accept an optional comma-separated `symbols` subset of NIFTY50,SENSEX,GOLD,SILVER. Unknown and duplicate symbols yield 400. The server returns configured order. Example requests using a session already held by the caller follow.

```powershell
$base = 'http://127.0.0.1:8080/api/v1/device/market'
$headers = @{ 'X-Portfolio-Session' = $env:MARKET_PULSE_SESSION }
Invoke-RestMethod "$base/snapshot?symbols=NIFTY50,GOLD" -Headers $headers
Invoke-RestMethod "$base/history?symbols=NIFTY50&points=120" -Headers $headers
```

Illustrative shortened snapshot and SSE payload

```json
{
  "epoch": "process-a", "sequence": 42, "serverTime": "2026-12-24T10:30:00+05:30",
  "timezone": "Asia/Kolkata", "providerStatus": "CONNECTED",
  "instruments": [{
    "symbol": "NIFTY50", "displayName": "NIFTY 50", "exchange": "NSE", "instrumentType": "INDEX",
    "currentPrice": 25842.30, "previousClose": 25683.06, "change": 159.24, "changePercent": 0.62,
    "decimalPlaces": 2, "marketStatus": "OPEN", "dataStatus": "FRESH", "source": "UPSTOX",
    "sessionDate": "2026-12-24", "lastUpdated": "2026-12-24T10:29:59+05:30",
    "receivedAt": "2026-12-24T10:29:59.100+05:30", "staleAfterMs": 90000
  }]
}
```

Illustrative shortened history

```json
{"epoch":"process-a","sequence":42,"instruments":[{"symbol":"NIFTY50","sessionDate":"2026-12-24","interval":"1m","points":[{"timestamp":1798088280000,"price":25841.15}]}]}
```

Futures include `contract.instrumentKey`, `tradingSymbol`, `expiry`, `lotSize` and `quoteUnit`. SSE IDs use `epoch:sequence`. Every event carries a complete selected batch without candle arrays. Heartbeats arrive after about ten quiet seconds. A closed or malformed stream triggers recovery. A transport authorization failure prompts unlock instead of continuous retries. Provider AUTH_REQUIRED keeps the device session separate.

## Settings and resilience

Copy `.env.example` to `.env.local` for overrides. Restart Vite or rebuild. All VITE values are public.

| Variable | Default | Use |
| --- | --- | --- |
| VITE_DEVICE_MODE | SIMULATOR | DEVICE disables the enclosure. The root route always shows the bare clock |
| VITE_MARKET_DATA_MODE | MOCK | LIVE uses Trading. No replay mode is exposed |
| VITE_API_BASE_URL | /api/v1/device | Same-origin API base |
| VITE_MARKET_STREAM_URL | /api/v1/device/market/stream | Same-origin SSE path |
| TRADING_API_TARGET | http://127.0.0.1:8080 | Vite development proxy target only |
| VITE_MARKET_HISTORY_POINTS | 120 | Live chart bound, 4–150 |
| VITE_MARKET_CACHE_INTERVAL_MS | 30000 | Dirty cache write interval, 30–300 seconds |
| VITE_RECONNECT_MAX_DELAY_MS | 30000 | Retry cap in milliseconds |
| VITE_DISPLAY_WIDTH / VITE_DISPLAY_HEIGHT | 1920 / 720 | Simulator resolution, 8∶3 |
| VITE_DEFAULT_TIMEZONE | Asia/Kolkata | Clock timezone. Financial sessions use IST |
| VITE_MARKET_UPDATE_INTERVAL_MS | 1000 | Mock tick interval |
| VITE_SPARKLINE_INTERVAL_MS | 10000 | Mock history sampling interval |

Trading binds `device.market.max-connections` (64) and `device.market.stale-after` (90s). Override via Spring configuration or environment, for example `DEVICE_MARKET_MAXCONNECTIONS` and `DEVICE_MARKET_STALEAFTER`. A per-instrument Spring configuration example follows.

```yaml
device:
  market:
    instruments:
      nifty50:
        stale-after: 30s
      gold:
        display-name: GOLD
        decimal-places: 0
        stale-after: 90s
        delayed: false
```

Thresholds range from 1s to 24h. Set delayed to true where the account receives a delayed feed. A recent REST quote is marked DELAYED. Stream freshness uses exchange time and provider status, independent of price movement. Closed sessions retain their values. An invalid previous close never produces a zero percentage.

`LiveMarketDataProvider` starts the SSE and REST snapshot together. A process epoch and increasing sequence prevent late REST results overwriting newer events. A disconnected attempt aborts its stream and HTTP requests. Reconnection uses exponential delays with jitter, rechecks the snapshot and reloads history. A 25-second silence triggers recovery. The retry counter resets after a stable 30 seconds. Network events never control clock animation.

`MarketDataCacheService` uses the existing localStorage pattern with a separate versioned live key for the configured API. It stores at most four validated quotes and 150 points per row. Mock mode never writes to this key. Offline startup displays original timestamps with cached indicators. The local site or static server must still be reachable to load the application. Cached quotes remain on the device until cleared or replaced. Clear the cache in simulator controls before handing over the device. Session credentials are excluded.

## Verification and troubleshooting

```powershell
# From trading
.\gradlew.bat test --tests "*DeviceMarket*" --tests "*UpstoxMcxMarketsTest"
.\gradlew.bat build

# From market-pulse-device with default MOCK mode
npm run typecheck
npm run lint
npm test
npx playwright install chromium
npm run test:e2e
npm audit
npm run build
npm run preview
```

Playwright builds the app and opens an isolated preview on port 5197. Tests use deterministic HTTP and SSE fixtures, including delayed snapshots, split frames, provider failure, mixed exchange hours, rollover, cache restoration, five-minute outages and backend restart. Run them outside market hours. Screenshots in `screenshots/` with `fixture` in their names show synthetic scenarios. A green indicator in a fixture does not establish live entitlement.

- **404 or reconnecting** — Check the updated Trading build, proxy target, TLS, cookie path and SSE buffering. Test the snapshot route first. A protected endpoint should return 401 before login.
- **LOCKED** — Enter the configured owner PIN. Check the existing unlock rate limit after failed attempts. A restart or expired owner session can require another unlock.
- **AUTH_REQUIRED or DISABLED** — Check the backend Analytics Token. Renew it via the existing Upstox workflow and restart Trading with the new environment. Keep the clock open to reconnect.
- **PARTIAL or History pending** — Check entitlement, selected master contract and expiry, exchange status, last exchange time and history session date. A valid closing quote can arrive before its candles. Recovery is automatic. Reload history requests an immediate refresh.
- **Late updates** — Compare the displayed exchange timestamp with backend receipt and SSE activity. A connected transport alone does not establish fresh quotes.

A Windows headless Chromium check observed 61 animation callbacks in one second at 1920 × 720. This is a short desktop observation, not a Raspberry Pi frame-rate or endurance measurement. The production build bundles local assets in `dist/`. Serve them from the site root with an index fallback and proxy the device routes. On target hardware verify the clock source, zoom, rendering load and extended offline recovery. No hardware service or installation script is included.
