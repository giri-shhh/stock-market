# Twelve Data in Market Pulse

Set `TWELVE_DATA_API_KEY` in the Trading process environment and restart Trading. With an empty key, the watchlist endpoint reports demo mode. The key stays in Trading. The Vite dev and preview servers and the Order Flow Node server proxy requests to Trading using `TRADING_API_TARGET`. Static deployments need equivalent same-origin routing for `/api/v1/market/watchlist` and its history paths.

Data provided by [Twelve Data](https://twelvedata.com). Confirm display, caching, and redistribution rights before serving this feed externally. Follow the provider's [attribution guidelines](https://support.twelvedata.com/en/articles/12647398-attribution-guidelines-for-using-twelve-data) when displaying the data downstream.

## Global indices

The service registers S&P 500 (`spx`), Nasdaq-100 (`ndx`), FTSE 100 (`ftse`), DAX (`dax`), Nikkei 225 (`nikkei-225`), and the GIFT Nifty futures row (`gift-nifty`). Verify the instrument, `/quote` and `/time_series` access, expected delay, and display rights with the intended subscription. Set `TWELVE_DATA_INDEX_MAPPINGS` to a comma-separated list in the form `id=symbol:exchange:delayMinutes`. Leave the exchange field empty if the provider symbol is unambiguous. Leave unverified rows unmapped. The dashboard displays those rows as unavailable in provider mode.

## Forex

The Forex page uses Twelve Data spot FX with the same API key and shared credit budgets. `TWELVE_DATA_FOREX_PAIRS` defaults to `USD/INR,EUR/USD,GBP/USD,USD/JPY,GBP/INR,EUR/INR,USD/CHF,AUD/USD`. Enter canonical base/quote symbols and verify their access with your subscription. The server polls Forex quotes while the page is in use and fetches native candles on demand. Intraday candles are cached for one minute and daily candles for 30 minutes. Daily candles also supply the seven-day trends and chart pivots. Forward `/api/v1/market/forex` and `/api/v1/market/forex/{id}/candles` to Trading when deploying the frontend separately.

The daily change and range use Twelve Data's daily quote. Bid, ask, and volume display only when the provider supplies them. Upstox can supply a timestamped USD/INR reference rate through its existing quote stream when Twelve Data has no USD/INR quote.

## Credit budget

| Setting | Default | Behavior |
| --- | --- | --- |
| `TWELVE_DATA_REFRESH_MS` | `60000` | Delay between checks for symbols due for a refresh. |
| `TWELVE_DATA_QUOTE_REFRESH_SECONDS` | `900` | Per-symbol refresh interval. By default, closed markets refresh every 20 minutes. |
| `TWELVE_DATA_MINUTE_BUDGET` | `8` | Maximum estimated credits per UTC minute, per Trading process. Quote batches rotate when the watchlist exceeds the batch budget. |
| `TWELVE_DATA_DAILY_BUDGET` | `800` | Optional UTC daily cap, with zero disabling the cap. |

The defaults fit the Basic plan. The initial nine-stock watchlist fills across two quote polls, roughly one minute apart. For a paid plan, adjust the minute budget to your available credits, set the daily budget to `0`, and lower the per-symbol refresh interval as needed. Allocate budget across replicas and other consumers of the same API key. Quote polling and history share the budget. History is loaded on demand, cached for five minutes for intraday charts and one hour for longer ranges. The first release uses up to five years of monthly bars for the dashboard's `ALL` selection.
