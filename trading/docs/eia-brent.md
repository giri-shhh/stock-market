# EIA Brent spot prices

EIA's RBRTE series is a daily Brent spot reference. Market Pulse uses [Upstox Brent](upstox.md#brent-crude-oil) for the dashboard quote and chart.

To refresh the reference series, register for an [EIA API key](https://www.eia.gov/opendata/register.php) and set `EIA_API_KEY` and `EIA_BRENT_SYNC_ENABLED=true` in the Trading process environment. Use the existing MongoDB configuration for the active Spring profile. With sync enabled, Trading checks EIA on startup and after each six-hour delay by default. `EIA_BRENT_REFRESH_MS` overrides the delay in milliseconds.

The first successful sync fetches five years of daily observations. Each subsequent sync starts 30 calendar days before the last successful check, up to five years back, to pick up corrections and observations published during an outage. The `eia_spot_prices` collection stores observations by date under series `RBRTE` with the last successful sync time. A failed refresh keeps the previous data available.

| Trading route | Response |
| --- | --- |
| `GET /api/v1/market/crude/brent` | Latest and previous date-only observations in USD/bbl, source, series, last successful sync time, and `READY`, `DELAYED`, or `UNAVAILABLE` status |
| `GET /api/v1/market/crude/brent/history?range=1M` | Ascending daily observations, anchored to the latest stored date. Supports `1D`, `1W`, `1M`, `3M`, `1Y`, and `ALL` (five years). |

The scheduler is disabled by default and requires an API key when enabled. An empty store reports `UNAVAILABLE`. The reference APIs continue to serve previously stored observations.

Vite dev and preview and the Order Flow Node server use `TRADING_API_TARGET` for both routes. After enabling sync, compare the API's latest observations with the dates and prices in the [published Brent series](https://www.eia.gov/dnav/pet/hist/RBRTED.htm).
