# FRED U.S. Treasury yields

The **U.S. Treasury Yields** tile sits beside Global Indices in Market Pulse. It shows the latest daily observations for the 10-year yield, 2-year yield, and 10-year minus 2-year spread. [DGS10](https://fred.stlouisfed.org/series/DGS10) · [DGS2](https://fred.stlouisfed.org/series/DGS2) · [T10Y2Y](https://fred.stlouisfed.org/series/T10Y2Y)

Set these variables in the **Trading** server environment and restart it. The dashboard uses the existing Trading API origin and proxy.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FRED_ENABLED` | `false` | Set to `true` to run FRED ingestion. |
| `FRED_API_KEY` | empty | Required when enabled. Use a [FRED API key](https://fred.stlouisfed.org/docs/api/api_key.html). |
| `FRED_CRON` | `0 0 19 * * *` | Spring cron in `America/New_York`, daily at 7 p.m. Eastern by default. Spring's `-` value suspends both the startup sync and the schedule. |
| `FRED_BACKFILL_MONTHS` | `12` | Months of history to request for each series with an empty store. |
| `FRED_OVERLAP_DAYS` | `7` | Calendar days to reread before each series' latest stored date. |

The dedicated RestClient sends the key in the query string, disables HTTP observations, and strips request details from errors. Keep raw transport and egress URL logging disabled or redact the `api_key` query parameter in infrastructure logs. The `fred.treasury.sync` timer records the duration and count of attempts by series and outcome. [FRED observations API](https://fred.stlouisfed.org/docs/api/fred/series_observations.html)

## Stored snapshot

`GET /api/v1/market/treasury-yields` returns one row per series from MongoDB. Route this path to Trading when deploying the frontend separately. Each row includes its own latest and previous observation with ISO calendar dates, source, unit, change in basis points, and recent history for the sparkline. A `PERCENTAGE_POINTS` spread of `-0.08` displays as `−8 bps`. The change is `(latest - previous) × 100` and is null with fewer than two values. History covers 30 calendar days ending at the latest observation and leaves unpublished days as gaps.

The sync writes observations by provider, series, and date. Each observation carries its own ingestion timestamp, and the series tracks the most recent successful sync separately. Each series keeps its saved values during an outage, and a successful check with no new value keeps the series ready. The API reports `DELAYED` for saved data after a failed or disabled sync, or when a scheduled sync is over an hour overdue. An empty store returns `UNAVAILABLE` for that series.

## Checks

Run `./gradlew.bat test --tests "com.markews.data_ingestion.fred.*"` from `trading/`. Set `FRED_TEST_MONGODB_URI` to run the persistence test against a temporary database on that MongoDB server. The tests mock FRED responses and use a synthetic key.
