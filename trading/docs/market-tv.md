# Market TV

The dashboard and `/market-tv` read Trading's MongoDB catalog through the Vite or Node proxy at `/api/youtube/`. Forward that prefix to Trading when deploying a separate frontend. The YouTube IFrame Player API loads on first play. The browser also requests thumbnails from YouTube. Allow those assets and frames in deployment CSP and preserve an origin referrer for embeds.

## Setup

- Run MongoDB and start Trading with the dev profile. The existing private `~/.market-pulse/indmoney.properties` import supplies `YOUTUBE_API_KEY`. Other profiles can supply that variable through the deployment secret store. The client uses an HTTPS request header and never returns upstream exception details.
- Set `YOUTUBE_ENABLED=false` to stop synchronization. A missing key also disables ingestion. Existing eligible data remains readable until it expires.
- To enable administration, configure `YOUTUBE_ADMIN_OWNERS` as comma-separated non-demo portfolio owner IDs. The default empty list denies access. Use the application's existing `X-Portfolio-Session` header. No new sign-in system is required.
- Each entry under `youtube.channels` in `application.yaml` has a canonical handle, pinned channel ID, language fallback, category, priority and enabled flag. To disable a channel, set its `enabled` property to false. Check new publishers independently before adding their handles and IDs. A mismatched resolution removes that source's cached records. Revisit pinned identities when a publisher changes handles.
- Restart Trading after configuration changes. Run `npm run dev:web` in Order Flow. New channels appear as the first sync completes. Watch Later is a browser-local list of up to 100 IDs, independent of the viewer's YouTube account.

## Scheduling and budget

The first tick is after 15 seconds and later ticks run every minute. A shared Mongo lease allows one worker, including manual runs. Work times out after 270 seconds and an abandoned lease expires after 300 seconds. A failed job retries on a later tick. Exhausted buckets pause until midnight in America/Los_Angeles. Limits apply per shared Mongo database. Separate deployments or tools using the same Google project must coordinate budgets.

| Spring property | Default | Work |
| --- | --- | --- |
| `youtube.metadata` | 24h | Resolve enabled handles and uploads playlists |
| `youtube.uploads` | 15m | Fetch up to two pages, stopping at recently known IDs |
| `youtube.education` | 12h | Same operation for learning channels |
| `youtube.live` | 5m | Refresh up to three batches of active and scheduled videos |
| `youtube.discovery` | 30m | Rotate one global search slot among channels without known financial streams |
| `youtube.statistics` | 6h | Refresh the oldest eligible recordings in up to 20 batches |
| `youtube.requests-per-minute` | 120 | Space requests, including retries |
| `youtube.connect-timeout` / `youtube.response-timeout` | 5s / 15s | Bound each provider call |

A batch contains at most 50 IDs. With 17 regular and four educational channels, the conservative daily projection is **7,573 general units**. This includes 21 channel lookups, 6,560 playlist and detail requests, 864 live refresh calls, 80 statistics calls and 48 discovery detail calls. One upload page per poll and one live batch per refresh would use about 3,717 general units. Search uses at most 48 scheduled calls on a normal day. Video uploads use zero. Manual runs and retries are additional and charged before dispatch. Actual usage is available through the quota API.

The [YouTube quota calculator](https://developers.google.com/youtube/v3/determine_quota_cost) documents 10,000 other units and independent 100-call search and insert buckets. Override `youtube.other-limit`, `youtube.search-limit` and `youtube.insert-limit` to match the project. The service reserves 10%, scales sync intervals to the projected workload and caps requests atomically.

## Storage and reads

| Collection | Indexes and lifecycle |
| --- | --- |
| `youtube_channels` | Unique channelId, enabled + priority, lastSyncedAt TTL |
| `youtube_videos` | Unique videoId, descending publishedAt + videoId, descending viewsSort + videoId, each of channelId, categories, relatedSymbols and liveBroadcastContent paired with descending publishedAt, lastSyncedAt TTL |
| `youtube_sync_status` | Unique Mongo _id per job and channel, plus the shared scheduler lease |
| `youtube_quota_usage` | Unique Mongo _id per Pacific calendar day and bucket, total requests and units, per-endpoint counters |

Only metadata is synchronized. Records absent from a successful video lookup, private videos and non-embeddable videos are removed. Refresh or expire channel and video metadata after 29 days, within [YouTube's storage limits](https://developers.google.com/youtube/terms/developer-policies). Reads exclude expired data even before TTL cleanup. Dashboard results are cached for 30 seconds in each Trading instance.

Application labels use `youtube.financial-terms`, `youtube.keywords`, `youtube.aliases` and the configured NSE watchlist. Browse results prioritize finance-related titles and specialist channels. Symbol, saved-ID and text searches also check stored metadata outside that selection. These labels are estimates. The original title and description stay intact.

## Endpoints relative to /api/youtube

| Method and path | Result |
| --- | --- |
| GET `/dashboard` | Per-channel rotation of live broadcasts and a recent page, plus categories |
| GET `/videos` | Filter by category, channelId, symbol, language, live, since (ISO instant), ids (up to 100), sort (latest or views), size (1–50) and cursor |
| GET `/live`, `/videos/symbol/{ticker}`, `/search?q=nifty` | Filtered pages with the same pagination contract |
| GET `/videos/{videoId}` | Single stored video |
| GET `/channels`, `/categories` | Filter choices |
| POST `/sync` | Admin request for an immediate sync subject to lease and budgets |
| GET `/sync/status`, `/quota` | Admin checkpoints, daily counters, budgets and projections |

Pass the opaque nextCursor with the same filters. A missing or null cursor means the end. Monitor request rates, latency, failures, usage, cache hits and sync freshness in Grafana's **12 - Market TV** dashboard with the observability profile.

## Verification

Run `./gradlew.bat test --tests "*YoutubeTest"` from Trading. Set `YOUTUBE_TEST_MONGO=true` to include the isolated local Mongo integration test. It uses mocked YouTube responses and drops only its randomly named test database. From Order Flow run `npm test -- market-tv`, `npm run build` and `node scripts/marketTv.browser.mjs`. The browser check uses fixtures unless `TV_PREVIEW` points at a local Trading origin. Preview mode captures both themes under the workspace verification directory.

## Implementation files

Java paths below are relative to the `com.markews.data_ingestion` package in Trading's main or test source tree.

| Area | Created | Updated |
| --- | --- | --- |
| Trading | `youtube/YoutubeProperties.java`, `YoutubeApiClient.java`, `YoutubeQuotaService.java`, `YoutubeClassifier.java`, `YoutubeStore.java`, `YoutubeSyncService.java`, `YoutubeController.java`, `YoutubeAdminController.java`, `youtube/YoutubeTest.java`, `docs/market-tv.md` | `src/main/resources/application.yaml`, `portfolio/PortfolioAccess.java` |
| API contract | | `mutualfunds/MutualFundController.java` (documentation only), `OpenApiContractTest.java` (check unique operations by HTTP method and path) |
| Order Flow | Under `src/features/market-tv/`, added `youtube.ts`, `MarketTvSection.tsx`, `MarketTvPage.tsx`, `YoutubeVideoCard.tsx`, `YoutubePlayer.tsx` and `MarketTv.test.tsx`. Also added `src/styles/market-tv.css` and `scripts/marketTv.browser.mjs` | `vite.config.ts`, `server/index.mjs` and, in `src/features/market-pulse/`, `MarketPulsePage.tsx`, `MarketPulseRoutes.tsx`, `MarketPulsePage.test.tsx`, `MarketPulseRoutes.test.tsx`, `TradingViewChartPage.test.tsx` |
| Monitoring | `monitoring/grafana/dashboards/12-market-tv.json` | |
