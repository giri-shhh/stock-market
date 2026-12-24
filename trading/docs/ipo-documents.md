# IPO Research Engine · Milestone 1

Market Pulse retrieves prospectuses in Trading and presents them in the existing IPO tracker. Both the public details page and the listing remain usable when processing is disabled. [Milestone 2](ipo-extraction.md) adds asynchronous extraction and the Prospectus Explorer.

## Processing flow

```mermaid
flowchart TD
    A[Upstox tracker reads] -->|asynchronous event| B[Discovery]
    C[Scheduled catalog scan] --> B
    D[Portfolio administrator] -->|discover, refresh or backfill| B
    B -->|save schedule and cursor| T[(ipo_document_tracking)]
    T -->|due issuer| B
    B -->|missing URLs| W[Wait for publication]
    B -->|each published RHP or DRHP| Q[(ipo_document_jobs)]
    D -->|retry| Q
    Q -->|atomic priority claim and heartbeat| H[Check HTTPS host and destination IP]
    H --> G[Conditional streaming GET]
    G -->|304| E[Update last check]
    G -->|200| F[Temporary file]
    F --> V[PDFBox validation and SHA-256]
    V -->|same checksum| E
    V -->|new checksum| R[Reserve version in MongoDB]
    R --> S[Publish immutable PDF]
    S --> M[(ipo_documents)]
    E --> M
    M --> P[Switch current ID on leased job]
    P --> U[Reconcile indexed active flags]
    P --> I[Status, version history and native PDF viewer]
    G -->|transient failure| J[Backoff and Retry-After]
    J --> Q
    V -->|invalid| K[Record failure and preserve current PDF]
```

Trading already mapped both URLs in `UpstoxIpos.Detail`. The application had an on-demand Upstox catalog with a short-lived issuer search cache. It had no persistent historical IPO collection or scheduled IPO synchronizer. The new tracking collection stores discovery state and scan positions. Scheduled discovery and historical backfill call the same Upstox client and mapper as the tracker. They use the tracker OAuth token, never the owner's application account credentials. The [Upstox detail example](https://upstox.com/developer/api-documentation/get-ipo-details/) includes an HTTPS DRHP on www.bsesme.com. Production host coverage has not been tested with a live account.

## Setup and configuration

Use Java 21, the repository's existing Spring Boot 4.1.2, MongoDB, and the [Upstox tracker setup](upstox.md#ipo-market). Start Trading from `trading/` using `.\gradlew.bat bootRun` and the UI from `order-flow/` using `npm run dev:web`. Open `/ipos`. Supply a current `UPSTOX_ACCESS_TOKEN` to Trading for discovery. Existing stored PDFs can be served without contacting Upstox. Set `IPO_DOCUMENT_ADMINS` to a comma-separated list of non-demo owner IDs from `PORTFOLIO_OWNERS_JSON`. No owner is granted administrative access by default.

The following properties are relative to `market-pulse.ipo.documents` in [application.yaml](../src/main/resources/application.yaml).

| Properties | Defaults |
| --- | --- |
| enabled, admin-owners | `IPO_DOCUMENTS_ENABLED=true`, `IPO_DOCUMENT_ADMINS` empty |
| storage.provider, storage.base-path, storage.temporary-directory | LOCAL, `IPO_DOCUMENT_PATH=./data/ipo`, .tmp |
| discovery.enabled, upcoming-interval, open-interval, closed-interval, listed-interval, listed-tracking-days | true, 6h, 2h, 24h, 24h, 7 |
| download.max-concurrent, connect-timeout, response-timeout, max-file-size, max-redirects | 3 per instance, 15s, 120s, 150MB, 5 |
| download.allowed-hosts | www.sebi.gov.in, www.bseindia.com, www.bsesme.com, www.nseindia.com, nsearchives.nseindia.com, assets.upstox.com |
| validation.max-pages | 1500 |
| retry.max-attempts, initial-delay, max-delay | 4 including the initial attempt, 2m, 30m |
| processing.enabled, polling-interval, batch-size, lock-duration | true, 15s, 5, 10m |
| backfill.enabled, batch-size, batch-delay | false, 5, 30s |
| cleanup.temporary-file-retention | 24h |

The feature switch disables the document APIs and workers. The discovery switch pauses automatic tracker discovery. Manual discovery and backfill remain available. The processing switch pauses the queue. Restart Trading after changing configuration.

The normal scan walks open and upcoming pages, samples the first page of closed and listed issues, and revisits tracked issuers. Bidding end is used to estimate recency until listing date is available. Opening an older issuer can discover its PDFs. Full historical scanning requires an administrator or explicitly enabled backfill. Scheduled work pauses on Upstox throttling. A download attempt uses a fresh unauthenticated WebClient request, checks every redirect and uses HTTPS port 443 on exact allowed hosts. Only add official hosts that have been independently verified. A 404, 429, 408, server error or network interruption can retry with jitter. Retry-After can extend the configured delay.

Upstox asset links are restricted to PDF paths under `/ipo/documents/`. For SEBI public-issue filing pages the downloader follows the embedded PDF viewer, ignoring nearby abridged prospectus links. Viewer targets must be SEBI PDF attachments under `/sebi_data/`. HTML parsing is capped at 1 MiB. The original link remains available in the tracker.

On rediscovery, jobs from before source revision 1 get one new attempt for previously blocked hosts now on the allowlist and previously invalid SEBI filing or viewer links. The queue records `sourceRevision` in `ipo_document_jobs`. Other permanent failures need a changed URL or an administrative retry.

## Persistence and recovery

The default storage root is `trading/data/ipo/` when launched from Trading. Files use keys such as `acme-ipo/rhp/v1.pdf`. The temporary directory is under the same root. Give Trading exclusive write access, keep the root outside static content, and back up the root and database together. All replicas must mount the same persistent filesystem at their configured base path. There is no Docker deployment manifest in this application. For container deployment mount persistent storage and set `IPO_DOCUMENT_PATH` to that mount.

MongoTemplate creates the following indexes on demand. No replica set or transaction support is required.

| Collection | Indexes beyond the default ID |
| --- | --- |
| ipo_documents | Unique (ipoId, documentType, version), unique (ipoId, documentType, checksum) for nonempty strings, unique (ipoId, documentType) where active is true, (ipoId, active), (downloadStatus, updatedAt), (documentType, discoveredAt) |
| ipo_document_jobs | Unique (ipoId, documentType), (status, nextRetryAt, priority descending), lockedUntil, createdAt descending, partial repairPending |
| ipo_document_tracking | (nextCheck, priority descending) |

Each issuer and type has one reusable queue entry. The jobs API shows its latest run. Document versions have their own immutable IDs. A worker renews a unique lease every third of the lock duration. The next poll can reclaim expired work. Writes to the job require the unexpired lease. The job's documentId is the authoritative pointer even when a refresh fails. The active flags are a repairable projection. A new source observed during a running download is saved for another pass.

The validated version reserves its key before the no-overwrite file publication. A retry can checksum an already stored file and finish publication after a database interruption. A duplicate checksum updates verification metadata and source history. A missing current file suppresses conditional headers on refresh. No successful previous PDF is deleted. The temporary-file sweeper runs hourly. Monitor free space for the temporary directory and PDFBox scratch files.

## REST examples and backfill

The public browser routes share the tracker origin. Vite and Node proxy public reads. Call administrative routes on Trading directly or through an authenticated deployment gateway. In PowerShell set `$ipo` to a real tracker slug and provide a valid owner session from the existing portfolio unlock flow as `PORTFOLIO_SESSION`. Keep tokens out of URLs and logs.

```powershell
$base = 'http://127.0.0.1:8080'
$ipo = 'autofurnish-limited-ipo'
$public = "$base/api/v1/market/ipos"
$docs = "$public/$ipo/documents"
$admin = "$base/api/admin/ipos"
$headers = @{ 'X-Portfolio-Session' = $env:PORTFOLIO_SESSION }

Invoke-RestMethod "$public/documents/summary?ids=$ipo"
Invoke-RestMethod $docs
$status = Invoke-RestMethod "$docs/status"
$status.documents
$status.jobs
Invoke-RestMethod "$docs/latest?type=RHP"
$doc = $status.documents | Where-Object { $_.active -and $_.available } | Select-Object -First 1
if ($doc) {
    Start-Process "$base$($doc.viewUrl)"
    Invoke-WebRequest "$base$($doc.downloadUrl)" -OutFile "$env:TEMP\ipo-check.pdf"
    Get-FileHash "$env:TEMP\ipo-check.pdf" -Algorithm SHA256
}
```

The latest endpoint defaults to RHP. Request DRHP when only a preliminary prospectus exists. A missing document, incorrect issuer or unavailable file returns 404. The view and download routes use `/{documentId}/view` and `/{documentId}/download`. Both support byte ranges. The status response includes current and previous versions, primary type, byte progress, job errors and retry times. Research status follows the extraction state of the preferred available version.

Run only the desired administrative commands. Each successful POST returns 202. An invalid session returns 401. A signed-in owner without a grant receives 403.

```powershell
Invoke-RestMethod "$admin/$ipo/documents/discover" -Headers $headers -Method Post
Invoke-RestMethod "$admin/$ipo/documents/refresh" -Headers $headers -Method Post
$failed = (Invoke-RestMethod "$docs/status").jobs | Where-Object status -eq FAILED | Select-Object -First 1
if ($failed) {
    Invoke-RestMethod "$admin/$ipo/documents/$($failed.id)/retry" -Headers $headers -Method Post
}
Invoke-RestMethod "$admin/documents/jobs?page=1&records=20" -Headers $headers
Invoke-RestMethod "$admin/documents/statistics" -Headers $headers
```

To backfill the entire provider catalog, start one scan and monitor its progress.

```powershell
Invoke-RestMethod "$admin/documents/backfill" -Headers $headers -Method Post
(Invoke-RestMethod "$admin/documents/statistics" -Headers $headers).backfill
```

A second POST during a run leaves its checkpoint intact. The worker walks open, upcoming, closed, then listed pages. It rechecks links and skips unchanged available documents. After a restart the cursor resumes when its lease expires. Stage is zero-based. Counters include visited, queued and failed issuers or downloads. Provider pagination can shift during a scan. Another pass is safe. Total IPOs means tracked issuers. Storage and coverage statistics reflect published metadata, while public availability also checks the local file.

## Verification and Milestone 2

1. Check the tracker for a known issuer and wait for the queued or validating state to become available. When no links exist, expect WAITING_FOR_DOCUMENT. A failed refresh should leave the previous PDF usable.
2. Compare the downloaded SHA-256 with the version record. For example, in the configured MongoDB database run `db.ipo_documents.find({ipoId:"autofurnish-limited-ipo"}, {version:1, documentType:1, checksum:1, totalPages:1, active:1, downloadStatus:1})`. Confirm the checked file size and page count.
3. Request a refresh. Unchanged content retains the version. A distinct verified checksum creates the next version. The original view link still works.
4. Use available MongoDB records as a durable input for extraction. Select downloadStatus AVAILABLE and extractionStatus NOT_STARTED. Atomically claim a version using its ID, checksum and expected extraction state. Read storageKey through IpoDocumentStorage. Each record also carries ipoId, documentType, version, totalPages and downloadedAt. A future worker can use the queue pointer to prioritize current RHPs and deduplicate by document ID and checksum. The [extraction worker](ipo-extraction.md) now uses this durable input and a separate extraction lease.

## Implementation inventory

- New Java files in `src/main/java/com/markews/data_ingestion/ipo/` include IpoDocumentProperties, DocumentsEnabled, IpoDocument, IpoDocumentJob, DocumentStore, DocumentQueue, DocumentProcessor, DocumentFailure, DocumentDiscovery, DocumentBackfill, DocumentVersions, IpoDocumentStorage, LocalIpoDocumentStorage, PdfValidation, ProspectusClient, IpoDocumentController and IpoDocumentAdminController.
- Trading changes cover UpstoxIpos, PortfolioAccess, application.yaml, .gitignore, build.gradle.kts, this guide and upstox.md. The build adds [Apache PDFBox 3.0.8](https://pdfbox.apache.org/download.html), managed Apache HttpClient 5 and HttpCore 5 Reactive for the WebClient connector, and MockWebServer 4.12.0 for tests.
- Java tests include new ProspectusTest and DocumentIntegrationTest plus an authorization check in IpoApplicationsControllerTest. Set `IPO_TEST_MONGODB_URI` to a disposable MongoDB server before running `.\gradlew.bat assemble test --tests '*ipo.*' --tests '*Ipo*'`. The integration suite creates and removes random test databases.
- Order Flow adds Prospectuses.tsx and Prospectuses.test.tsx in `src/features/ipos/`. IpoDetails.tsx, IpoPage.tsx, market-pulse-ipo.css, vite.config.ts, server/index.mjs and server/viteHost.test.ts are updated. Run `npm test -- src/features/ipos server/viteHost.test.ts`, `npm run build`, `npm run lint` and `npm audit`.

## Verification results on 19 December 2026

| Check | Result |
| --- | --- |
| Trading assembly and focused tests | Boot JAR built. All 23 IPO tests passed, including five MongoDB integration tests on an isolated local MongoDB 8.2 process. Docker was unavailable. |
| Full Gradle build | 230 passed, 8 skipped, 1 failed. The existing mutual-fund holdings GET operation has no OpenAPI description. This blocks the global contract test. |
| Frontend IPO and Vite host tests | All 19 passed. A separate Node host check verified status, HEAD, byte ranges and same-origin framing. |
| Frontend build and lint | TypeScript, Vite and ESLint passed. Vite warned about large bundles. |
| Full Vitest run with four workers | 472 passed, 7 failed. The same seven failures reproduced in a separate copy with the IPO UI changes removed. They concern NewsPage, MarketPulseRoutes and TradingViewChartPage. |
| npm audit | Four findings in existing dependencies, two critical, one high and one moderate. No npm dependency changes were made. |
| Browser check | Synthetic data in Chromium, both themes, plus a 390-pixel viewport check. |

No real Upstox credentials, live document downloads, production backfill, multi-host filesystem or power-loss tests were used. Native PDF rendering depends on browser settings. The tests exercise competing MongoDB operations, expired leases and interrupted publication using synthetic data.
