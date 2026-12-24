# Consolidated Portfolio

Market Pulse serves the dashboard at `/portfolio`. The `tab` query parameter accepts `overview`, `holdings`, `positions`, and `connections`. The overview also accepts `range=1W`, `1M`, `3M`, or `1Y`.

## Run the demo

With MongoDB running, start Trading from `trading/` in PowerShell.

```powershell
$env:SPRING_PROFILES_ACTIVE = 'dev'
$env:PORTFOLIO_DEMO = 'true'
$env:PORTFOLIO_DEMO_PIN = '0724'
$env:MONGODB_URI = 'mongodb://127.0.0.1:27017/market_pulse_portfolio_demo'
.\gradlew.bat bootRun
```

From `order-flow/`, run `npm.cmd run dev:web`, open `http://localhost:5195/portfolio`, and unlock with the value of `PORTFOLIO_DEMO_PIN`. The dev-only demo seeds four synthetic broker accounts and one year of valuation history. It uses a dedicated demo owner. The service rejects demo mode with the `prod` profile.

When Trading runs on another port, set `TRADING_API_TARGET` before starting Vite or the Node server. For separate static hosting, forward `/api/v1/portfolio/*` to Trading on the dashboard origin. Forward the `X-Portfolio-Pin` and `X-Portfolio-Session` headers and the CSV request body. Keep credential headers out of proxy logs.

## Live configuration

Each owner unlocks their portfolio with a distinct, randomly chosen four-digit PIN. Trading exchanges the PIN for an eight-hour session token, which the browser keeps in memory. **Lock portfolio** revokes the current session. Leading zeros are supported. Five incorrect four-digit PINs within 15 minutes block further unlocks until the oldest failure leaves that window. Existing sessions continue to work. Sessions and the shared attempt limit are in memory and reset when Trading restarts.

Keep the live portfolio and Trading endpoint on a private network or behind an authenticated gateway, and use HTTPS for remote access. A four-digit PIN has 10,000 possible values.

For a single local INDmoney account, use the `dev,portfolio-indmoney` Spring profiles. The INDmoney profile turns off demo mode and configures owner `local` with custody account `INDMONEY:primary`. Set `INDSTOCKS_TOKEN` to the broker token and `PORTFOLIO_ACCESS_PIN` to the new PIN in Trading's environment. Unlock Market Pulse with that PIN and use **Connections → INDmoney / INDstocks → Refresh account**.

The `dev` profile also loads `.market-pulse/indmoney.properties` from your user home when present. Keep `INDSTOCKS_TOKEN` and `PORTFOLIO_ACCESS_PIN` in that private file or in Trading's environment. If you supply `portfolio.owners-json` in the file, use the format below. Restart Trading after changing the PIN or the broker token.

For other accounts or multiple owners, use the general configuration below.

Set `PORTFOLIO_OWNERS_JSON` to a JSON object keyed by a stable internal owner identifier. Each owner entry references a private server setting through `pinEnv` and can include a list of accounts. To migrate an existing owner, replace `sha256` with `pinEnv` and keep the same owner ID and accounts. Set `tokenEnv` and `secretEnv` to the names of server settings holding the provider credentials. Match each provider token or key with its custody account. Set demo mode to false for live operation.

```json
{
  "owner-a": {
    "pinEnv": "PORTFOLIO_PIN_OWNER_A",
    "accounts": [
      {"provider": "UPSTOX", "accountId": "primary", "tokenEnv": "PORTFOLIO_UPSTOX_OWNER_A"},
      {"provider": "COINDCX", "accountId": "spot", "tokenEnv": "PORTFOLIO_COIN_KEY_OWNER_A", "secretEnv": "PORTFOLIO_COIN_SECRET_OWNER_A"}
    ]
  }
}
```

| Provider | Implemented scopes | Data and entitlement details |
| --- | --- | --- |
| Upstox | Indian equities, mutual funds, open positions, funds and margin | Use an entitled account token. The Funds V3 endpoint supplies collateral and buying power. Cash ledger balance and MTF principal remain unavailable from that response. Position details use the instrument master when available. |
| Groww | Indian demat stock holdings, NSE/BSE CASH and F&O positions | Requires Trading API access. Holdings use the shared watchlist and batched Upstox quotes by ISIN, with BSE fallback. Positions show signed net quantity, net average price and reported realized P&L. |
| INDmoney / INDstocks | Indian equity holdings and consenting INDmoney US stock holdings | Indian equities use an INDstocks token. US equities use a separate INDmoney read-only authorization. Configured Twelve Data and USD/INR caches can enrich recognized US tickers. |
| CoinDCX | Private spot balances, INR wallet balance, paginated futures positions | Requires both an account API key and secret. The public CoinDCX cache prices supported INR pairs and supplies USDT/INR where available. The position endpoint reports reference marks timed to position updates. |

Provider schemas are based on the published APIs. Private-account mappings and entitlements require verification with representative authorized accounts. [Upstox holdings](https://upstox.com/developer/api-documentation/get-holdings/) · [Upstox mutual funds](https://upstox.com/developer/api-documentation/get-mutual-fund-holdings/) · [Upstox positions](https://upstox.com/developer/api-documentation/get-positions/) · [Upstox funds](https://upstox.com/developer/api-documentation/get-funds-and-margin-v3/) · [Groww Portfolio](https://groww.in/trade-api/docs/curl/portfolio) · [INDstocks Portfolio](https://api-docs.indstocks.com/portfolio_funds/) · [CoinDCX API](https://docs.coindcx.com/)

## Connect Groww

The configured `local` portfolio owner gets custody account `GROWW:primary` with `dev` or `dev,portfolio-indmoney`. Set the credentials in Trading's environment or the private `.market-pulse/indmoney.properties` file loaded by `dev`. Restart Trading, unlock Market Pulse, and select **Connections → Groww → Refresh account**.

| `GROWW_AUTH_MODE` | Groww credential | Private settings | Approval |
| --- | --- | --- | --- |
| `TOTP` | **Generate TOTP token** | `GROWW_TOTP_TOKEN` and `GROWW_TOTP_SECRET` (the Base32 secret from Groww) | Trading generates the current code and exchanges it for a bearer token. Groww's SDK guide describes TOTP credentials as having no expiry. Its REST guide lists daily approval. Verify on your account. |
| `API_KEY` | **Generate API key** | `GROWW_API_KEY` and `GROWW_API_SECRET` | Approve the key daily in Groww Cloud. Trading obtains the bearer token on the next refresh. |
| `ACCESS_TOKEN` (default) | **Generate API keys → Access Token** | `GROWW_ACCESS_TOKEN` | Replace the token and restart Trading when it expires. Groww documents expiry at 06:00. |

[Groww API keys](https://groww.in/trade-api/api-keys) · [REST authentication and limits](https://groww.in/trade-api/docs/curl) · [Python SDK authentication](https://groww.in/trade-api/docs/python-sdk)

For accounts explicitly listed in `PORTFOLIO_OWNERS_JSON`, set `growwAuth` on the Groww account. Use `tokenEnv` and `secretEnv` to select alternate private settings. Give each Groww account a distinct token or API key. Existing account definitions with no `growwAuth` use `ACCESS_TOKEN`.

For scheduled portfolio refresh, set `portfolio.groww.sync-cron` to a six-field Spring cron expression in Asia/Kolkata. For example, `0 */15 9-15 * * MON-FRI` runs every 15 minutes from 09:00 to 15:45 on weekdays. The default `-` disables scheduled refresh. Both manual and scheduled refresh obtain a bearer token on demand in `API_KEY` and `TOTP` modes. Trading caches the token in memory until expiry or rejection. If the exchange fails because of credentials or approval, the dashboard shows **Groww authorization required** and allows retry. Rejected pasted tokens show **Reconnect required** until the token changes. Rate limits defer refresh through Groww's `Retry-After` window.

Holdings and positions have separate sync timestamps and MongoDB snapshots. Each retains its last successful result if its next refresh fails. Positions capture both CASH and F&O before replacing the positions snapshot. Position reference prices and derivatives notional depend on an instrument match and coverage in the existing quote cache. Groww mutual funds, US securities, and unsupported trading segments have no live coverage through this connector. [Groww portfolio endpoints](https://groww.in/trade-api/docs/curl/portfolio)

## Connect INDmoney US stocks

Register the Market Pulse callback with INDmoney's OAuth server for the `portfolio:read` scope. Trading reads `PORTFOLIO_INDMONEY_OAUTH_CLIENT_ID`, `PORTFOLIO_INDMONEY_OAUTH_CLIENT_SECRET`, and `PORTFOLIO_INDMONEY_OAUTH_KEY` from private server settings. The encryption key is a base64url-encoded random 32-byte key and protects the stored grant. The development callback is `http://localhost:5195/api/v1/portfolio/connections/indmoney/callback`. Set `PORTFOLIO_INDMONEY_OAUTH_CALLBACK_URI` when using another registered dashboard origin.

Unlock Market Pulse and go to **Connections → INDmoney / INDstocks → Connect US stocks → Continue on INDmoney**. Approve portfolio access on the INDmoney site. Return to Market Pulse and select **Refresh account**. This reads the US holdings under your INDmoney account. The Indian-equities connection continues to use its own token. [INDmoney MCP](https://www.indmoney.com/mcp)

## Import holdings

Download the [normalized CSV template](../../order-flow/public/portfolio-holdings-template.csv) or use **Import statement** in Market Pulse. Supported files are UTF-8 CSV up to 512 KB and 2,000 rows. Keep the exact header. Each file must describe one provider custody account at one statement timestamp. Split a consolidated statement into a CSV per custody account. Raw CAS PDFs and broker exports require normalization first.

- Use provider IDs `GROWW`, `INDMONEY`, `COINDCX`, or `UPSTOX`. For `account_id`, use the Connections tab’s custody value for a matching broker account. For statement-only custody, choose a stable code using letters, numbers, hyphens or underscores. Reuse that same code for future imports.
- Use asset classes `INDIAN_STOCK`, `MUTUAL_FUND`, `US_STOCK`, `CRYPTO_SPOT`, or `COMMODITY_ETF`. Use the ISIN for Indian securities and funds. Use an exchange-qualified identifier such as `NASDAQ:NVDA` for US stocks, or `CRYPTO:BTC` for a CoinDCX-tracked spot asset. For mutual funds use the statement folio. For mutual fund units held in demat, enter a stable custody identifier prefixed with `DEMAT-`.
- Enter a positive decimal quantity without digit group separators. Use ISO 8601 timestamps with a time zone for `as_of`, `price_at`, and `fx_at`. For NAV dates, use the statement’s local date with its time-zone offset. `price` and `fx_rate` each travel with their timestamp. Enter `fx_rate` as INR per native currency unit. Leave both cells blank if a price or FX rate is unavailable. `cost` is the native average unit cost. `day_pnl` is a reliable native day change amount for the position as a whole. Leave unavailable values blank.
- Include all holdings in each represented scope. Indian stocks and commodity ETFs share the equities scope. A newer complete snapshot replaces earlier membership in that scope for matching custody. To declare a complete empty scope, fill only `provider`, `account_id`, `as_of`, `asset_class`, and `quantity=0`. Omitted scopes retain their previous coverage.
- Preview shows results by row. Invalid rows block confirmation. The preview expires after one hour. Confirming a preview twice or uploading the same confirmed CSV returns a duplicate result.

## API and accounting

All routes below share the base `/api/v1/portfolio`. Portfolio data and writes use the owner bound to `X-Portfolio-Session`. OpenAPI describes the routes and session header at `/v3/api-docs`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/unlock` | Exchange the `X-Portfolio-Pin` header for a session token and expiration interval |
| POST | `/lock` | Revoke the supplied session token |
| GET | `/dashboard` | Combined summary, allocation, holdings, positions and connections |
| GET | `/summary`, `/allocation`, `/holdings`, `/positions`, `/connections` | Individual read models |
| GET | `/history?range=3M` | Recorded INR equity valuations, with partial coverage flags |
| POST | `/refresh?account=UPSTOX:primary` | Refresh one account, or all configured accounts when omitted |
| POST | `/connections/indmoney/connect?account=INDMONEY:primary` | Request an owner-bound INDmoney authorization URL |
| GET | `/connections/indmoney/callback` | Complete consent using the one-time state issued at connection start |
| POST | `/imports/preview` | Validate and stage a `text/csv` request body |
| POST | `/imports/{id}/confirm` | Publish a valid preview and return a receipt |

Financial values are decimal strings on the wire and stored as MongoDB Decimal128. The read model uses canonical IDs for holdings and preserves custody quantities. Mutual fund folios are reconciled by scheme ISIN and folio, with demat holdings scoped to custody. The latest dated NAV can apply to all folios of the same scheme. A successful empty broker snapshot carries its own timestamp. Failed refreshes retain the last complete scope.

Equity sums the priced owned holdings and known cash, then subtracts known MTF principal. Collateral and buying power are shown separately. Gross open exposure sums absolute futures and perpetual notional and option underlying notional where known. Option premium value and cash position market value have separate totals. Day P&L uses the most recent available quote session across reliably priced holdings and shows its date. Open-position P&L is displayed separately. The value chart includes today's available valuation, and valuations are recorded after successful refresh or import and daily at 18:30 IST. Missing prices, FX, balances and other unavailable coverage leave the corresponding values unknown or totals partial.

To run the MongoDB regression tests against a local server, set `PORTFOLIO_TEST_MONGODB_URI=mongodb://127.0.0.1:27017` and run `.\gradlew.bat test` from `trading/`. These tests use separate, randomly named databases.
