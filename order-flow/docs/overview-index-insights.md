# Overview · Index selection and the honeycomb

**Proposed behavior** · The instrument picker above the Overview chart controls the entire insights row. Selecting Sensex replaces the movement tiles, breadth counts and futures contracts together. Keep the current layout and one instrument picker.

## What the user sees

| Selection | Honeycomb and breadth | Futures Market Depth |
| --- | --- | --- |
| Sensex | **Sensex Movement** with one tile per BSE constituent. The breadth badge reads **Sensex · 1D**. | Select the nearest active Sensex future. Offer only Sensex expiries. |
| Bank Nifty or NIFTY 50 | Use the selected index's official roster, quotes and period. | Use BANKNIFTY or NIFTY futures respectively. |
| Equity index with constituents only | Show its members and breadth normally. | Show “Futures depth unavailable for {index}.” Hide the expiry control. |
| Index with no supported roster, including a quote-only global index | Keep the selected name. Show “Constituent data unavailable for {index}.” Use dashes for breadth. | Resolve depth independently if supported. |
| Stock, crypto, FX or another non-index | Proposed default: retain the last selected index and label it as the comparison index. Start with NIFTY 50 if no index has been selected. | Keep the comparison index's contract. |

The chart interval still controls candles. **1D / 1W / 1M** and the date slider control both the honeycomb and breadth. Grouping only rearranges tiles. When browsing history, put the date range in the breadth badge and label depth **Latest** with its timestamp. A historical order book is outside this change.

**Example with illustrative data** · If 16 Sensex members rise, 12 fall, one is flat and one has no return, draw 30 tiles, including one gray tile marked “—”. Show **29 of 30 available**, **+4** net advances and **1.33** A/D. Divide the bar by 29. A missing return never counts as unchanged. When no returns are available, show dashes and an empty bar. When no members decline, show a dash for A/D.

## Selection and rendering

1. In `MarketPulsePage.tsx`, resolve the index from `dashboardInstrument` and the directory by stable ID. This covers the picker, quote tiles, active inline chart and existing option-underlying resolution. Treat `nifty`, `index` and `global-snapshot` as index selections, including unsupported ones. While a requested instrument is still resolving, show loading instead of accepting the chart's temporary default. Keep comparison state only for non-index selections.
2. Replace `NiftyInsights` with `IndexInsights` keyed by index ID. Pass its label, capabilities, matching quote state and the shared quote array. Keep the preferred period above the keyed component and retain the existing grouping preference. Clear the custom range, focused tile, zoom, old contract and outstanding timers on an index change. If history is unsupported use 1D and disable historical controls with an explanation.
3. Parameterize `useNiftyMovement` with the index. Keep `movementStocks` and the existing layout. Return one view with the visible stocks, period or dates, loading, coverage and error. Select `rangeStocks` for a committed range and `stocks` otherwise. Both `NiftyMovement` and `MarketBreadth` consume that view. Today only the honeycomb switches to range returns. Include the selected label in headings, accessible names, errors and retry messages.
4. Pass the index ID to `FuturesMarketDepth` and `useFuturesDepth`. Use the same ID for contract discovery, REST and server-sent events. Key the book by index and contract. Accept only matching events. On rollover select the next active contract using exchange session times. Changing expiry must leave the constituent view untouched.
5. Reuse `useIndexResource` for path-scoped cancellation and polling. Pass a null path for unsupported requests. Unsubscribe the old stream on switch. Clear old values immediately, then load constituents and futures independently. A depth failure leaves the other panels working. Allow retry for a failed request and show the last snapshot time if using cached data from this same selection.

## Trading contract

### US daily heatmaps

Overview reads `/api/global-indices?constituents={id}` from the Order Flow Node server or Vite middleware. The supported IDs are `nasdaq-100` (also used for `ndx`), `spx` and `dow-jones`. Membership comes from the [Nasdaq list](https://api.nasdaq.com/api/quote/list-type/nasdaq100) and the [S&P 500](https://en.wikipedia.org/wiki/List_of_S%26P_500_companies) and [Dow Jones](https://en.wikipedia.org/wiki/List_of_Dow_Jones_Industrial_Average_companies) component tables. The server caches validated lists for four hours and can reuse one for up to a day during an outage.

The client refreshes [Trading's Alpaca snapshots](../../trading/docs/alpaca.md) every minute in batches of up to 100 tickers. A regular-session trade or the daily close is compared with the previous close. Missing returns stay visible and are excluded from breadth. The US integration supplies 1D movement only. Separately hosted frontends must route both the global index endpoint and `/api/v1/market/us/`.

### Indian index capabilities

Each entry in `GET /api/v1/market/upstox/indices` carries optional `insights` flags. The client parses them in `indexDataService.ts` separately from navigation tabs. For older servers it assumes existing NIFTY 50 support only.

```json
{
  "insights": {
    "constituents": true,
    "history": true,
    "futuresDepth": true,
    "depthStream": true
  }
}
```

Reuse the existing GET routes under `/api/v1/market/upstox/indices/{id}`. No extra breadth endpoint or per-tile quote requests are needed.

| Suffix | Data and behavior |
| --- | --- |
| `/constituents` | Current roster with exchange-qualified instrument keys, names, sectors, listing IDs where available and nullable quotes. Preserve missing quotes. |
| `/constituent-history` and `/constituent-movement?start=…&end=…` | Closes and cumulative returns keyed by the same instruments. Use the current roster for past dates and disclose this in the UI. |
| `/futures` | Contracts for the exact underlying, ordered by active expiry. An empty list hides the contract selector. |
| `/depth?contract=…` and `/depth/stream?contract=…` | Validated snapshot and optional live updates for that contract. Use snapshot polling when the stream is unavailable. |

### Provider work

- In `UpstoxIndices.java`, replace the NIFTY-only guards on these routes with capability checks against configured index IDs. Preserve option and stock behavior. Update the controller descriptions and the directory. Cache rosters by index, invalidate member-price batches on a roster change and reuse shared quotes by exact exchange key. Batch missing quotes. Derive cash status from the selected index instead of looking up NIFTY 50.
- Use the existing NIFTY 50 roster and the [Nifty Bank constituent download](https://www.niftyindices.com/indices/equity/sectoral-indices/nifty-bank) for Bank Nifty. Map other configured NSE equity indices to their own validated rosters. Never infer membership from the dashboard watchlist or from the number in an index name.
- For Sensex, ingest the full [BSE Sensex constituents](https://www.bseindices.com/indices-details/code/16/) through a verified feed or dated, reviewed import. Resolve BSE codes against the [Upstox instrument master](https://upstox.com/developer/api-documentation/instruments/). Validate completeness and uniqueness before replacing the previous roster. Keep BSE quotes and closes on BSE keys. The existing screener archive is NSE-only, so enable Sensex history once matching BSE closes are available.
- Use `UpstoxClient.cashMaster(exchange)` to discover futures. Require a matching underlying key, exchange segment, FUT type and active expiry for snapshot and stream. Reject a NIFTY contract passed to Sensex. In `UpstoxMarkets.flushDerivativeStreams`, evaluate each derivatives segment independently. Verify BSE depth delivery with the configured provider before enabling the stream flag.
- In the client, accept valid BSE equity keys and BSE futures keys in the relevant parsers. Keep option validation scoped to its supported segments. Remove the unconditional NSE listing fallback for BSE rows in `niftyMovementModel.ts`. Use a verified listing for details and company groupings, or keep the tile under **No data**. Avoid exchange substitution.

## Acceptance checks

- Switch NIFTY 50 → Sensex → Bank Nifty before earlier responses finish. Check that late roster, range and depth updates cannot change the active panels. Repeat through an inline chart and quote tile.
- Check the 29-of-30 example above, all-flat, all-up, missing history and empty feeds. Grouping must preserve totals. Moving the slider must change both tiles and breadth while depth stays current.
- Test a supported roster without futures, an unsupported index, a non-index, market close, reconnect and contract expiry. Confirm disabled requests never start. Verify both themes and a narrow viewport.
- Add frontend cases to `MarketPulsePage.test.tsx`, `NiftyMovement.test.tsx`, `FuturesMarketDepth.test.tsx` and the movement model tests. Run `npm test -- src/features/market-pulse src/components/market-pulse` and `npm run build` from `order-flow`.
- Add Trading fixtures for roster refresh, NSE/BSE identity, matching historical closes, invalid underlying, expired contracts and independent stream states. Run `.\gradlew.bat test --tests '*upstox*'` from `trading`.
