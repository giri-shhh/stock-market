# Market Pulse Trade Journal

Open `/trade-journal` and use the portfolio PIN. Refreshing retains the URL's account, date and trade selection and requires unlocking again. Portfolio owners without broker connections can use the Manual scope. Configured connections also have separate journals. Adding an execution only updates journal data.

## Groww activity

Daily Review opens the first configured Groww account when no account or trade is specified. Select Manual to return to manual entries. Configure credentials as described in [Connect Groww](portfolio.md#connect-groww). The journal reads CASH and FNO positions every 15 seconds while the activity panel is open. It hides zero balances. The selected date applies to executions only.

Groww's [order list](https://groww.in/trade-api/docs/curl/orders) covers today. The server reads each filled order's individual trades and saves them in MongoDB collection `groww_executions` by owner, account, IST day, segment, order and trade ID. Today's panel refreshes every minute. Trading also captures the session at 15:45 IST on weekdays while running. Set `portfolio.groww.journal-cron` to override the schedule or use `-` to disable it.

The archive is separate from manually matched journal trades. A daily fill may close an earlier position and the feed lacks itemised charges. For earlier history or journal analytics, use Trade Log > Import CSV with the displayed journal header and GROWW as broker. Review units, times and charges before confirming.

## Deployment

Use the [portfolio setup](portfolio.md), MongoDB and Java 21. The portfolio owner must have a PIN. The application uses the existing `TRADING_API_TARGET` proxy and `X-Portfolio-Session` header. A separate host must forward GET and JSON POST requests below `/api/v1/portfolio/journal/` without caching private responses. No new runtime packages or credentials are required. Upstox history needs the existing [market data configuration](upstox.md) and appropriate data access.

The first write creates indexes in `journal_records`. Grant the service permission to create indexes. Each document has an owner fingerprint, account scope, kind, key and optimistic version. Kinds include trade, review, strategy and preferences. Trade records include the reflection and an immutable history of signed fills in a JSON payload. New executions can be appended to an open position. Review records contain notes, status and checklist snapshot. Preferences supply the initial checklist until a review saves its own snapshot.

| Index fields in order | Purpose |
| --- | --- |
| owner, account, kind, key | Unique logical record per scope, including one review per date |
| owner, account, kind, dates | Multikey lookup by session dates |
| owner, account, kind, executions | Unique multikey index for trades only, using broker-qualified fill IDs |

## HTTP interface

All operations below use the portfolio journal prefix. The optional `account` query parameter defaults to `Manual`. Use the exact value returned by accounts. Pass dates as YYYY-MM-DD and months as YYYY-MM.

| Method | Suffix | Input |
| --- | --- | --- |
| GET | accounts | Current owner's scopes |
| GET | calendar | month |
| GET | daily | date |
| GET | candles | key, date |
| GET | trades | from, to, page, size, q, outcome, reviewed, sort, desc, broker, symbol, strategy |
| GET | analytics | from, to |
| GET | book | kind (review or strategy), from, to |
| POST | import | Array of positions and reflection fields, up to 500 groups |
| POST | execution | key, version, fill |
| POST | reflection, review, preferences, strategy | key, version, fields. Use null version when creating a record. |

The responses use the existing Spring MVC conventions. A stale version returns HTTP 409. Reload the journal to retrieve the latest record before retrying.

## Entering and importing trades

Use **Add trade** or choose **Trade Log → Import CSV**. Export CSV produces the filtered position report. Execution import takes a different, fill-level format.

```csv
position,id,symbol,broker,exchange,segment,key,underlying,expiry,time,units,price,brokerage,taxes,other
```

- Use UTF-8 and the exact header above. Separate values with commas and omit embedded commas. Use a stable execution ID per broker and account. The position column groups rows for one instrument. Use the configured broker name for a broker scope.
- Use ISO timestamps with an explicit offset, whole signed underlying units and INR prices. Buys are positive and sells negative. Convert lots to units before import. Supply costs per fill and use zero only for known zero charges. An omitted cost leaves realized net P&L unavailable.
- Use the exact Upstox instrument key. For derivatives include expiry and for expired options also include the underlying instrument key. Preserve the original unsuffixed FO key. The expired-option lookup matches the expiry-qualified identifier in the provider catalog. An unavailable contract has no chart.
- Review the preview before confirming. The server sorts neither malformed nor out-of-order direct API input. The CSV client sorts by execution time. The matcher splits positions at zero and apportions reversal costs. A repeated execution ID skips the conflicting position. Use the detail drawer to add later fills to open positions. Batch inserts are independent and can be retried with the original IDs.

## Accounting and limitations

The ledger uses FIFO in underlying units and allocates entry costs proportionally on exit. Realized amounts are assigned to the Asia/Kolkata exit date. Partial exits contribute realized amounts before the position closes. Win rate uses closed trades with known net results. R uses recorded risk only. A missing stop or zero risk yields no R. The multi-day log shows whole positions touched by the selected range. Daily review and the daily analytics series show realization-date amounts.

The repository's portfolio readers expose holdings and positions. This module does not infer fills from those snapshots. It has no automated execution sync, broker fee lookup, currency conversion or attachment upload. Option metadata is supplied by the user. NSE holiday navigation uses reviewed market events and weekends. Other exchange calendars and special weekend sessions need manual selection. MFE and MAE are estimates for two-fill trades with continuous one-minute coverage. Dates without executions have no trade history overlay.

The server aggregates and filters bounded date ranges in application memory before paging the response. Large histories need profiling and database-side pagination. The current association between playbook entries and trades uses strategy names. Changes to the name do not rewrite historical trades. No general trade deletion or execution correction endpoint is exposed.

## Files

New frontend files in `order-flow/src/features/trade-journal/` are `TradeJournalPage.tsx`, `DailyReview.tsx`, `TradeEntry.tsx`, `JournalTradeChart.tsx`, `JournalTradeOverlay.ts`, `Review.tsx`, `Secondary.tsx`, `journal.ts`, `journal.css`, `journal.test.tsx` and `review.test.tsx`.

Modified frontend and host files in `order-flow/` are `src/components/chrome/ViewNavigation.tsx`, `src/components/chrome/ViewNavigation.test.tsx`, `src/features/market-pulse/MarketPulseRoutes.tsx`, `src/components/market-pulse/NiftyCandlestickChart.tsx` and `server/index.mjs`.

New Java files under `trading/src/main/java/com/markews/data_ingestion/` are `journal/JournalController.java`, `journal/JournalStore.java`, `journal/ExecutionMatcher.java`, `journal/JournalMath.java`, `journal/JournalAnalytics.java` and `upstox/JournalHistory.java`. The integration changes touch `portfolio/PortfolioAccess.java` and `marketevents/MarketEventRepository.java`. Tests in the matching test package are `JournalMathTest.java` and `JournalControllerTest.java`. This guide is `trading/docs/trade-journal.md`.
