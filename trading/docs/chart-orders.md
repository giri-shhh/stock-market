# Market Pulse chart orders

## Start with paper trading

Use Java 21, MongoDB and the existing [portfolio owner configuration](portfolio.md). Keep PINs and provider credentials in the Trading service environment. Paper trading needs fresh market data. It can use the existing Upstox market feed and the **UPSTOX_ANALYTICS_TOKEN** setting. No broker account token is needed to simulate orders.

For a new local installation, configure **PULSE_PIN** privately as a four-digit PIN and set the following in PowerShell. On an existing installation, keep the current owners and accounts.

```powershell
$env:PORTFOLIO_OWNERS_JSON = '{"local":{"pinEnv":"PULSE_PIN"}}'
.\gradlew.bat bootRun
```

Run `npm run dev:web` in `order-flow`. Select a supported NSE or BSE equity or a NIFTY option from the chain. Selected option legs also appear in the chart instrument picker. An underlying spot index has no tradable position. Use **Orders → Portfolio PIN → Unlock orders**. The session starts on **PAPER · Simulator**. Select **New paper order** and review the side, units, order type and price before confirming.

- Hover over a position or focus its controls to add a target or stop. The arrows open reversal review. The close icon opens exit review for positions and cancellation review for orders.
- Drag an eligible order by its text or double-click it. Escape discards the proposed change. A concurrent update invalidates the preview.
- Click a buy or sell marker to see the fills. Matched broker fills link to an existing journal trade by account, instrument, fill ID and time. Otherwise the link opens that day. Simulated trades stay separate.
- Use **Fit orders into visible range** to bring distant levels into view. Display preferences belong to the chart slot. Account selection and authorization remain in memory. Lock ends the workspace session.

## Broker access

For an existing owner named `local`, an example private connection in the owner's `accounts` array is

```json
{"provider":"UPSTOX","accountId":"primary","tokenEnv":"PULSE_PRIMARY_ACCOUNT_TOKEN"}
```

Set the named variable to the owner's account access token obtained through [Upstox authentication](https://upstox.com/developer/api-documentation/authentication/). Give each account a unique token. Use **READ_ONLY · UPSTOX:primary** to verify the account mapping before considering live access. The service reads [positions](https://upstox.com/developer/api-documentation/get-positions/), the [order book](https://upstox.com/developer/api-documentation/get-order-book/) and [day trades](https://upstox.com/developer/api-documentation/get-trade-history/). It uses the [instrument master](https://upstox.com/developer/api-documentation/instruments/) for canonical instrument keys and rules.

**LIVE can change real orders.** Leave `CHART_ORDERS_LIVE_CONNECTIONS` empty to disable it. A server operator may explicitly allow selected connections using a comma-separated list of `owner/UPSTOX:accountId`, for example `local/UPSTOX:primary`. Restart Trading. An unlocked portfolio session for that owner can then select the LIVE account. The existing portfolio PIN session is the authorization boundary. Deploy behind authenticated, access-controlled HTTPS and verify the configured account, token scope, network restrictions and broker behavior in a controlled environment before enabling it.

Only [price modification](https://upstox.com/developer/api-documentation/v3/modify-order/) and [cancellation](https://upstox.com/developer/api-documentation/v3/cancel-order/) are wired for eligible open, unfilled, simple DAY limit orders. Cover orders, disclosed quantities, after-market orders, linked children and unsupported instruments are excluded. An unlinked sell limit stays an ordinary limit. Upstox order-book data cannot establish every external protective relationship. Check other orders explicitly. There is no live entry, exit, reversal, margin simulation or protective-order creation. No live transaction was used for verification.

## API and consistency

All routes are under `/api/v1/portfolio/chart-orders` with the existing `X-Portfolio-Session` header. Vite forwards the portfolio prefix. The production Node proxy permits the named routes. Separate deployments must forward the header and disable SSE buffering.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/accounts` | Authorized account and mode pairs |
| GET | `/instrument?key=...` | Eligible instrument metadata |
| GET | `/snapshot?mode=...&account=...&key=...` | Current book with optional key filter |
| GET | `/stream?mode=...&account=...` | Initial book, then changed collections with previous and current version |
| POST | `/command?mode=...&account=...` | Confirmed command, returning the reconciled book |

A command carries a UUID, book version, action, subject, side, type, quantity, optional limit, trigger and expiry, and explicit confirmation. The subject is the market key for ENTRY, an order ID for MODIFY or CANCEL and a position ID for EXIT, STOP, TARGET or REVERSE. Reverse quantity is the desired new exposure. The server computes the actual transaction size. Quantities are underlying units for these accounts. P&L is gross, before fees. Missing or stale marks do not imply zero P&L.

MongoDB stores versioned account books in `chart_order_books`, scoped by owner, mode and account. A book keeps up to 1,500 observed fills and 2,048 recent command receipts. Closed orders leave the open book. Audit logging and receipts do not constitute a complete broker order archive. Broker accounts reconcile on demand every ten seconds while subscribed and before live changes. An uncertain submission reserves the book until the subject changes at the broker. Check Upstox before issuing another command. Never automatically retry an uncertain submission.

Paper matching samples every three seconds while resting orders exist. Market orders simulate atomic fills at the last fresh mark. Resting limits fill up to one lot per distinct qualifying price observation. Stop limits stay triggered after a gap. Linked exits are capped or cancelled as remaining exposure shrinks. DAY orders lapse at the regular 15:30 IST close. The simulator does not model special sessions, exchange queue priority, every intervening tick, fees, margin, settlement or expiry exercise. Expired instruments are ineligible. Broker state and paper state are separate.

## Verification

From `order-flow`, run `npm run build`, `npm run lint`, `npm test -- --maxWorkers=6`, `npm audit` and `node scripts/chartOrders.browser.mjs`. Install the Playwright Chromium runtime if needed. The browser harness serves the built files through interception and supplies an isolated price feed, paper book and command responses. Screenshots default to `../chart-screenshots` or the directory in `CHART_SCREENSHOTS`. The dashboard retains its dark palette under a light browser preference.

From `trading`, run `.\gradlew.bat test`. To include the MongoDB integration checks set `PORTFOLIO_TEST_MONGODB_URI` to a local test server. These tests create and drop uniquely named databases. Use `--tests '*ChartOrdersTest'` for focused checks.

## Changed files

- New frontend modules in `order-flow/src/features/chart-orders/` include `orders.ts`, `orderPlot.ts`, `ChartOrderOverlay.tsx`, `OrderSession.tsx`, `Floating.tsx`, `OrderControls.tsx`, `OrderEditor.tsx`, `orders.css` and `orders.test.ts`.
- Frontend integration changes cover `OverviewChart.tsx`, `NiftyChartPanel.tsx`, `NiftyCandlestickChart.tsx`, `MarketPulsePage.tsx`, `niftyOptionChart.ts`, `overviewChartData.ts`, `chartWorkspace.ts`, `MarketPulsePage.test.tsx`, `CommoditiesPage.test.tsx`, `server/index.mjs`, `package.json` and `package-lock.json`. The Chromium harness is `scripts/chartOrders.browser.mjs`.
- New Trading files in the portfolio package include `ChartOrders.java`, `OrderMarket.java`, `PaperOrderAdapter.java`, `UpstoxOrderAdapter.java`, `ChartOrderService.java`, `ChartOrderController.java` and the corresponding test `ChartOrdersTest.java`.
- Trading integration changes cover `UpstoxMarkets.java`, `UpstoxOptionStream.java`, `UpstoxPortfolioFeed.java`, `application.yaml` and API documentation annotations in `GrowwJournalController.java`. This guide is `trading/docs/chart-orders.md`.
