# Market data persistence notes

The historical candle API in the current CoinDCX Spot documentation supports `1m`, `15m`, `1h`, and `1d`. The Futures interval set is separate; this collector deliberately does not request Spot `5m` or `4h` candles.

CoinDCX's documented public `new-trade` payload has `p`, `q`, `T`, `m`, and `s`, and does not provide a trade ID. The collector stores those messages as retained append-only events. It does not create a synthetic fingerprint or unique index for them, because separate trades can share the same values and timestamp. If an identifier is present in a future payload, its exchange value is used as the Mongo `_id` within the CoinDCX pair scope. Public events delivered more than once without an identifier can therefore appear more than once until the TTL retention period expires.

Use `SPRING_PROFILES_ACTIVE=dev` for local MongoDB, or `SPRING_PROFILES_ACTIVE=prod` with `MONGODB_URI` set by the deployment environment. Indexes are created idempotently during startup.

BTC/INR and ETH/INR receive quotes, live trades and candles, and REST candle backfill by default. To configure the full-history list alongside BTC/INR, set `COINDCX_SPOT_FULL_HISTORY_MARKETS` to comma-separated CoinDCX symbols or pair IDs, for example `ETHINR,SOLUSDT`, and restart Trading. The default quote-only INR pairs are USDT, BNB, USDC, XRP, SOL, TRX, HYPE, ZEC, DOGE, and LINK. Set `COINDCX_SPOT_ADDITIONAL_MARKETS` to override that list.

The spot catalog offers `pricePrecision` and `candleIntervals` for dashboard clients. All tracked pairs can request `/{pair}/history` under `/api/v1/market/spot`. Pairs with `history: true` also receive live candles and background backfill; they expose coverage and trade history. The quote payload includes CoinDCX's 24-hour ticker volume and change with their statistics timestamp.

Historical sync uses a checkpoint for each pair and interval with a configured overlap. Live candle writes can continue during backfill without advancing that checkpoint. Startup, reconnect, and periodic reconciliation share one recovery worker. MongoDB outages leave the process running in degraded mode and reconciliation retries later. CoinDCX REST failures are recorded in `market_sync_state` when MongoDB is available. Historical trades consist of retained trade events and recent trade snapshots collected by the service.
