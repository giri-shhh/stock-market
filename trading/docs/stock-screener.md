# Market Pulse stock screener

Research → Screener uses `/screener`. Run Trading on Java 21 with the usual MongoDB and Upstox configuration in [Upstox setup](upstox.md). Start the frontend with `npm run dev:web` in `order-flow`. The Vite and production Node hosts forward `/api/v1/screener/` to Trading. Static hosts must proxy this prefix, the Upstox stock routes and the portfolio session and holdings routes on the same origin.

## API

All routes below use `/api/v1/screener`. Money is in INR, market cap in INR crore, volume in shares and percentages in percentage points. Timestamps are Unix milliseconds. A missing value is absent from the row. Check `stale`, `timestamp`, `capDate`, `technicalDate` and `fundamentalsAt` separately.

| Method and path | Result |
| --- | --- |
| GET /metrics | Registry of metric IDs, labels, numeric type and filter groups |
| GET /universes | IDs and labels for supported stock lists |
| POST /search | Matching page, total, loading state and bounds across the listing directory |
| POST /visualization | All matches with ID, symbol, company, price, change, cap and requested dimensions |
| POST /export | UTF-8 CSV for every match in sort order |
| GET /stocks/{id} | Metrics, scores and recent closes by existing stock listing ID |
| GET /saved | Current owner's saved configurations |
| POST /saved | Create a screen from name and configuration |
| PUT /saved/{id} | Replace a screen belonging to the current owner |
| DELETE /saved/{id} | Remove a screen belonging to the current owner |

Search, visualization and export accept the same JSON query. Only search uses page and size. Only visualization uses dimensions.

```json
{
  "universe": "nifty-500",
  "search": "",
  "filters": [
    { "metric": "pe", "operator": "BETWEEN", "min": 5, "max": 30 },
    { "metric": "roce", "operator": "GTE", "value": 20 }
  ],
  "sort": [{ "metric": "marketCap", "direction": "DESC" }],
  "dimensions": ["pe", "roce", "revenue", "marketCap", "changePct"],
  "page": 0,
  "size": 100
}
```

Predicates use AND. Supported operators are BETWEEN (inclusive), EQ, GT, GTE, LT, LTE, IN, NOT_IN, IS_NULL and IS_NOT_NULL. IN and NOT_IN take a JSON array in `value`. Nulls sort last and only match IS_NULL. Sort ties resolve by listing ID. The UI requests up to 10,000 matches for a single synchronized local table and chart. The visualization and export endpoints ignore this limit. Retry a cold snapshot when `loading` is true.

The browser supplies listing IDs in `members` for WATCHLIST and Indian equity ISINs for PORTFOLIO. The browser watchlist is local to this origin. Portfolio membership is read through the existing authenticated holdings endpoint. The public filter only intersects supplied IDs with public listings. It cannot retrieve anyone's holdings. All saved operations require an `X-Portfolio-Session` from the existing PIN unlock. The configuration is a JSON string containing UI settings, without PIN, token or portfolio membership.

## Data and refresh

The existing Upstox quote workers merge streaming marks with batched quotes. Trading publishes the merged view at most every five seconds on demand. The client polls every ten seconds, aborts stale queries and retains the last successful matching result on temporary errors. No additional per-stock socket is created. NSE market-cap reports and completed daily archives provide the initial coverage. A completed close used in place of a quote is marked stale.

During active use, a single background worker warms at most five supported listings per batch, prioritizing market cap. It uses the existing provider caches for key ratios, consolidated quarterly income statements and daily bars. Refresh eligibility is 18 hours. Cold startup can take many batches. MongoDB collection `stock_screener_snapshots` uses the listing ID as its unique _id. It retains up to 24 reported quarters and compatible daily history as it accrues. Reads load the cache once per process. Filtering and sorting use in-memory snapshots. The separate `stock_screener_saved` collection has a unique compound index on owner and name created on first authenticated use. No manual migration is needed.

Returns compare completed closes with the last observation on or up to seven days before the calendar anniversary. They exclude dividends. RSI, ATR and ADX use Wilder smoothing over 14 sessions. MACD is EMA12 minus EMA26. Bollinger position is the percentage between the lower and upper two-standard-deviation bands over 20 sessions. Volatility uses 20 daily log returns and annualizes by the square root of 252. YoY growth compares matching quarter ends. QoQ compares consecutive quarters. Revenue CAGR uses trailing four-quarter sums. Nonpositive growth denominators are excluded.

Scores use all classified same-sector listings before filters, with at least five other observations for each factor. Rank from zero, average tied ranks, and multiply by 100 divided by the number of other observations. Invert the percentile for positive P/E (valuation). Quality uses ROE, growth uses revenue YoY, and momentum uses the one-month price return. The UI shows N/A with insufficient peers. These figures describe the latest available data. Provider retrieval time does not establish fiscal period or publication date.

## Checks

Run `npm test -- src/features/screener`, `npm run build`, `npm run lint` and `npm audit` in order-flow. Run `.\gradlew.bat test --tests "*upstox*"` in trading. Set `SCREENER_TEST_MONGODB_URI` to a test MongoDB server to include the isolated ownership test. It creates a unique test database and removes that database afterward.
