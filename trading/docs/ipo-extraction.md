# IPO Research Engine, Milestone 2

The IPO tracker now links to an Explorer for each available PDF version. It shows extraction progress, the original PDF, page text, section boundaries, table candidates and keyword matches. A partial document remains readable. All numbers, reporting periods and units are source candidates pending financial validation.

## Architecture and integration

The checked-in service uses Java 21, Spring Boot 4.1.2, Spring MVC, synchronous MongoTemplate in the IPO package, Micrometer and PDFBox 3.0.8. These versions and the existing React Router, TypeScript, Phosphor icons, Dropdown and theme CSS are unchanged. No Gradle or npm dependencies were added. The IPO module uses scoped CSS. There was no document availability event, extracted-content store or IPO progress stream. The [Milestone 1](ipo-documents.md) download queue is keyed by issuer and type. Extraction needs independent work for each immutable version, so the extraction run also serves as the leased job.

```mermaid
flowchart LR
  A[DocumentVersions] -->|AVAILABLE and extractionPending| B[(ipo_documents)]
  B --> C[Poll and reconcile]
  D[Admin backfill] --> C
  C -->|unique outstanding run| E[(ipo_extraction_runs)]
  E -->|claim and renew| F[Bounded workers]
  S[IpoDocumentStorage] -->|checked key and checksum| F
  F --> G[PDFBox native pages]
  G -->|selected pages only| H[Optional Tesseract]
  G --> I[(ipo_document_pages)]
  H --> I
  I --> J[Normalize and classify]
  J --> K[(ipo_document_sections)]
  J --> L[(ipo_document_tables)]
  K --> M[Quality and source validation]
  L --> M
  M -->|publish completed run record| E
  E --> N[Run-scoped reader and REST]
  N --> O[Prospectus Explorer]
  S -->|existing byte-range viewer| O
```

- A new download records its pending flag in the same MongoDB update as availability. The five-second poll recovers missed work. The full scan also checks recently downloaded current versions from the last seven days, processing status projections and extractor/configuration changes. Older untouched versions require backfill. This uses the existing tracking collection and issuer priorities. All six document types are accepted when stored. Provider discovery still supplies RHP and DRHP URLs.
- Extraction identity includes the document ID, checksum, extractor version and a SHA-256 of output settings and the heading resource. Bump the version when code changes alter results. A matching publication, including a partial publication, suppresses automatic retries. Use the explicit retry or reprocess actions below. A partial unique index permits one outstanding run per document. Higher priorities go to open and upcoming RHPs, amendments, drafts, recent issues and historical versions.
- File-backed PDFBox reads stay off request and scheduler threads. A semaphore bounds document workers, each with its own PDF. Leases renew every third of the existing download lock duration. A replacement worker can recover an expired lease, reuse inserted pages and resume after normalization. Writes to derived records check the claim generation. The lightweight section and table passes can replay after interruption. Timeouts are cooperative for in-process PDFBox. An unresponsive native or library call cannot be forcibly isolated by this worker.
- Validation checks page counts, ranges, OCR and failed pages, expected sections, contents matches, table ambiguity and critical financial warnings. A published run with COMPLETED status takes precedence over a newer incomplete run. Without a completed run the most recent published partial or review result is available. A failed run never publishes or changes download status. The UI shows the latest attempt and identifies when older results are displayed.
- Native layout uses PDFBox text-direction-adjusted coordinates, in points with a top-left reading origin. OCR word boxes use top-left rendered page pixels converted back to points after PDF rotation. A block's one-based page is its enclosing page record. Block order, row and column are zero-based. Section endpoints are inclusive. Raw native text is the reconstructed page text before cleanup. Excluded boilerplate remains in the raw layout. OCR words, confidence, selected layout and original source PDF are separate. Tables preserve raw cell text and coordinates, including sparse column indices. Each candidate covers one physical page and up to 120 row fragments. Follow `continuationOf` to its predecessor.
- Page limits are 120,000 text characters and 6,000 layout blocks per extraction method, 400,000 operators and 14,400 points per side. Excessive pages can fail independently. OCR additionally checks image dimensions and caps the rendered area, candidate image pixel count and TSV size. No document content is sent to a hosted OCR or AI service.

## Setup

Follow [Trading and owner session setup](ipo-documents.md#setup-and-configuration). Start Trading from `trading/` with `.\gradlew.bat bootRun` and the UI from `order-flow/` with `npm run dev:web`. Configure MongoDB and mount the same protected IPO storage on each replica. Existing stored documents do not require fresh Upstox calls for extraction. No bulk backfill is enabled by default.

[application.yaml](../src/main/resources/application.yaml) binds the following keys under `market-pulse.ipo.extraction`. Restart Trading after changing them.

| Group | Defaults |
| --- | --- |
| Root | enabled true (`IPO_EXTRACTION_ENABLED`), extractor-version 1.0.0 |
| processing | max-concurrent-documents 2 per instance, page-batch-size 20, progress-update-pages 10, max-pages 1500, job-timeout 45m, reconciliation-interval 15m |
| text | normalize-unicode, remove-recurring-headers and remove-recurring-footers true. Raw text and layout are always preserved |
| ocr | enabled false (`IPO_OCR_ENABLED`), language eng, dpi 250, max-concurrent-pages 1, page-timeout 90s, minimum-readable-characters 80, executable `TESSERACT_PATH` or tesseract, max-pixels 12000000 |
| sections | enabled true, toc-search-pages 30, minimum-confidence 0.70, fuzzy-matching true |
| tables | enabled true, preserve-coordinates true, detect-continuations true, minimum-confidence 0.65 |
| quality | high-quality-threshold 90, good-quality-threshold 75, partial-quality-threshold 60 |
| search | default-page-size 20, max-page-size 100 |
| backfill | enabled false, batch-size 5, batch-delay 30s |

The Milestone 1 document switch controls the module. Its processing lock duration also controls extraction leases. The extraction switch pauses new jobs without removing existing published results. Check `ipo.extraction.*` counters for completed, partial and failed documents, page counts, sections, tables and duplicates. Duration, quality and pending/running gauges are also recorded. Logs use IDs, stage, page and sanitized failure codes.

### Optional OCR

Use the [Tesseract installation guide](https://tesseract-ocr.github.io/tessdoc/Installation.html) for the engine and language packs. The service account needs a writable temporary directory.

- On Windows install a trusted Windows build with English data. In the shell starting Trading, set `$env:TESSERACT_PATH = 'C:\Program Files\Tesseract-OCR\tesseract.exe'` and `$env:IPO_OCR_ENABLED = 'true'`. Verify with `& $env:TESSERACT_PATH --list-langs`.
- On Ubuntu or Debian run `sudo apt-get update` then `sudo apt-get install tesseract-ocr tesseract-ocr-eng`. Confirm `tesseract --list-langs` lists eng. Set `IPO_OCR_ENABLED=true` in the service environment.
- For a Debian-based container image add `RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng`. Set the OCR environment switch at deployment and mount protected storage. There is no existing Trading container manifest.

Restart and check the latest extraction attempt. A changed OCR configuration can trigger reconciliation. If needed request retry-ocr for an existing partial result. Inspect OCR_REQUIRED, OCR_DISABLED, OCR_NOT_INSTALLED, OCR_TIMEOUT, OCR_IMAGE_LIMIT and OCR_FAILED before retrying. For missing storage restore the exact original checked PDF first. For a database outage check MongoDB availability, index creation privileges and disk capacity.

## HTTP API and operations

Public reads follow the existing public tracker and PDF access model. Each path below is relative to `/api/v1/market/ipos/{ipoId}/documents/{documentId}`. Reads validate the issuer and document. Result reads accept optional `runId` for a published run of that document. The Explorer pins this ID for dependent reads. Page numbers start at one. Unknown or mismatched resources return 404.

| GET suffix | Result |
| --- | --- |
| /extraction | Company, enabled flag, latest status and run, active published run including counts, warnings, timestamps and category sets |
| /extraction-runs?page=1 | Newest first, 20 attempts per page |
| /quality | Published run and quality indicators |
| /sections?page=1&records=50 | Ordered hierarchy, heading evidence, printed labels and physical ranges |
| /sections/{sectionId}?page=37 | One physical page clipped to the section, with table candidates. Defaults to its start |
| /pages/{pageNumber} | One full extracted page including raw text, normalized text, layout and section IDs |
| /tables?page=1&records=20 | Candidate summaries without cell arrays |
| /tables/{tableId} | Bounded source table with rows, units, periods and coordinates |
| /search?q=customer%20concentration&page=1&records=20 | Count and one matching snippet per physical page. Optional sectionId clips to section blocks |
| /view#page=37 and /download | Existing byte-range PDF routes |

New installations create the run-prefixed MongoDB text index `run_search`. MongoDB allows one text index per collection. Existing installations keep their `normalizedText_text` index. Search filters by issuer, document and extraction run in either case. Punctuation-bearing queries and databases with an incompatible text index use literal matching over the scoped page stream. Queries are capped at 160 characters. The default maximum page size for search and lists is 100. Changing that limit below the Explorer's request sizes requires adjusting the client.

If extraction polling fails, the worker logs the exception class, MongoDB code when available and retry delay. Consecutive failures increase the delay from 10 seconds to a maximum of 5 minutes. A successful poll restores the usual 5-second cadence.

Administrative API calls require `X-Portfolio-Session` for an explicitly granted non-demo `IPO_DOCUMENT_ADMINS` owner. Invalid sessions return 401 and missing grants return 403. Run the commands directly against Trading or through an authenticated gateway. The UI proxies public reads, admin statistics and the single-document reprocess action. POST success returns 202.

```powershell
$server = 'http://127.0.0.1:8080'
$admin = "$server/api/admin/ipos"
$headers = @{ 'X-Portfolio-Session' = $env:PORTFOLIO_SESSION }
$ipo = 'sobo-films-holdings-limited-ipo'
$docs = "$server/api/v1/market/ipos/$ipo/documents"
$version = Invoke-RestMethod $docs | ForEach-Object { $_ } |
  Where-Object { $_.active -and $_.available } | Select-Object -First 1
$id = $version.id
Invoke-RestMethod "$admin/documents/$id/extract" -Method Post -Headers $headers
Invoke-RestMethod "$docs/$id/extraction"
```

Use the desired action under `POST /api/admin/ipos/documents/{documentId}/`. The response includes a queued boolean. False means work already exists or matches a publication.

| Action | Effect |
| --- | --- |
| extract | Enqueue missing extraction |
| reprocess | Force a fresh run from the original file |
| retry-failed-pages | Re-read failed pages and reuse the others from the last publication |
| retry-ocr | Retry OCR-required pages and reuse the others |
| detect-sections, detect-tables | Reuse page evidence and regenerate normalization, classification and table data together |

For all stored versions of one issuer run the first POST below. The second POST begins a full historical pass. Choose one, since a second concurrent pass receives 409. The leased cursor is restartable. The backfill snapshots up to 500 open issuers for an initial priority pass, then walks the remaining available documents by ID. No PDF download occurs.

```powershell
Invoke-RestMethod "$admin/extraction/backfill?ipoId=$ipo" -Method Post -Headers $headers
Invoke-RestMethod "$admin/extraction/backfill" -Method Post -Headers $headers
Invoke-RestMethod "$admin/extraction/statistics" -Headers $headers
```

Statistics include downloaded and extracted versions, queued, processing and failed attempts, the latest published per-document review and page counts, financial tables, average duration and quality, and backfill progress.

## MongoDB and Milestone 3

Indexes are created on demand in ExtractionStore. The default ID index is implicit.

| Collection | Additional indexes |
| --- | --- |
| ipo_documents | extractionPending + downloadStatus, in addition to the existing version indexes |
| ipo_extraction_runs | Unique documentId where outstanding, outstanding + descending priority + createdAt, documentId + descending createdAt, documentId + published + descending completedAt, published + completedAt + _id |
| ipo_document_pages | Unique extractionRunId + pageNumber, documentId + extractionRunId + pageNumber, ipoId + documentId, extractionRunId + status, extractionRunId + normalizedText text index with language none |
| ipo_document_sections | extractionRunId paired separately with sectionType, sequence, startPage and parentSectionId |
| ipo_document_tables | extractionRunId paired separately with tableType, sectionId and startPage |
| ipo_document_tracking | Existing collection, cursor ID #extraction-backfill |

Inspect the configured database in mongosh. Use the active ID returned by the extraction endpoint.

```js
const id = "<documentId>"
db.ipo_extraction_runs.find({documentId:id}, {status:1,published:1,qualityScore:1,warnings:1,completedAt:1}).sort({createdAt:-1})
const scope = {documentId:id, extractionRunId:"<active.id>"}
db.ipo_document_sections.find(scope,{title:1,startPage:1,endPage:1,confidence:1}).sort({sequence:1})
db.ipo_document_pages.findOne({...scope,pageNumber:37},{printedPageNumber:1,sectionIds:1,status:1,wordCount:1})
db.ipo_document_tables.find(scope,{tableType:1,startPage:1,rowCount:1,warnings:1}).limit(10)
db.ipo_document_tracking.findOne({_id:"#extraction-backfill"},{lease:0})
```

The terminal update setting `published=true` is the durable completion notification. It includes the issuer, immutable document and version, checksum, extractor version, configuration hash, run ID, status, quality, section and table categories and completion time. A downstream consumer can poll published runs in completedAt and ID order, overlap polling windows and deduplicate on run ID. Preserve the run ID with every derived fact. Inject `IpoExtractedDocumentReader` and pass a Source with issuer, document and run IDs for paginated sections, typed or section-filtered tables and individual pages. Require independent source and financial validation before promoting a value. Route incomplete or uncertain runs to review.

## Verification and limitations

Run `.\gradlew.bat assemble test --tests '*ipo.*' --tests '*Ipo*'` from Trading with `IPO_TEST_MONGODB_URI` set to a disposable local MongoDB server. Tests create and remove random test databases. Set `IPO_TEST_LOCAL_DRHP` to an authorized local file for the optional integration test. It operates on a temporary copy with isolated metadata. In Order Flow run `npm test -- --maxWorkers=4 src/features/ipos server/viteHost.test.ts`, `npm run build`, `npm run lint` and `npm audit`.

In the UI open /ipos, select an issuer with an available version and choose Explore RHP or Explore DRHP. The deep link is `/ipos/{issuer}/documents/{documentId}/explore`. Follow a quick link, expand a chapter, page within a section, browse all pages, open a source reference, inspect a candidate table and search for a phrase. Compare printed and physical page numbers. Switch versions and check Extraction Details. An authorized administrator can unlock the reprocess control with the portfolio PIN. Return to the tracker and check the selected issuer and filters. Repeat in both themes.

| Check on 19 December 2026 | Result |
| --- | --- |
| Java 21 assembly and focused IPO tests | Boot JAR built. 37 passed with isolated local MongoDB 8.2 and the local DRHP enabled |
| Full Gradle build | 241 passed, 8 skipped, 1 failed. OpenApiContractTest found an empty description on GET /api/v1/market/mutual-funds/{code}/holdings |
| Focused frontend and proxy suite | 25 passed |
| Production TypeScript and Vite build, ESLint | Passed. Vite warned about bundle size |
| Full Vitest suite, four workers | 483 passed, 7 failed across NewsPage, MarketPulseRoutes and TradingViewChartPage |
| npm audit | Four existing findings, two critical, one high and one moderate |
| Chromium preview | Synthetic data in both themes. Checked section navigation and no horizontal page overflow at 390px |

The global test failures match the [previous baseline](ipo-documents.md#verification-results-on-19-december-2026). Unrelated controllers, views and tests were left unchanged. Synthetic tests cover native and scanned pages, layout, headings, periods, units, source cells, OCR absence and timeout, TSV confidence, hybrid selection, 500 sequential PDF pages, a dense BSON record below 8 MiB, competing claims, recovery, version changes, read scoping, search pagination and failed publication. Screenshots use synthetic metadata.

### Local document validation

After the download and index fixes, opening Anjali Labtech IPO through the local service retried its blocked Upstox RHP. The validated PDF was 10,157,099 bytes. Extraction completed in 11.069 seconds with native text on all 574 pages, zero failed pages and no OCR required. It detected 61 sections and 855 table candidates. The run flagged an uncertain section boundary, unresolved tables and unknown financial units. These counts describe the automated output. No manual table accuracy assessment was performed on this RHP. Chromium showed Available in the tracker and 184 matching pages for `offer` in Explore RHP. The PDF endpoint returned 200 and application/pdf.

One 374-page SME draft prospectus from SOBO Films Holding Limited was available. It covers a media business and includes scanned financial statements. The test ran locally with OCR disabled. No production backfill or upload occurred. The worker processed all 374 pages, with 307 native results (82.1%), 67 OCR-required (17.9%), zero failed pages and zero blank pages. It produced 59 section records and 379 table candidates. The status was REVIEW_REQUIRED, including a financial-pages warning. The final two test executions took 5.375 and 5.469 seconds for extraction, averaging 5.42 seconds for this one document. Windows reported a test JVM peak working set of about 400 MiB during a focused suite observation. This includes the JVM and test harness and may omit a later peak.

The original index on physical page 3 and the next chapter starts give the reference ranges below. PDFBox page renders and a separate local pdftotext layout pass were used to check boundaries. All seven selected ranges matched after fixes for inline references, repeated titles and table cells. There were zero missing chapters and zero incorrect ranges in this selection.

| Chapter | Printed start | Physical pages |
| --- | ---: | ---: |
| Risk factors | 34 | 37–68 |
| Objects of the issue | 97 | 100–111 |
| Basis for issue price | 109 | 112–119 |
| Business overview | 151 | 154–174 |
| Promoter and promoter group | 203 | 206–211 |
| Financial information | 214 | 217–287 |
| Outstanding litigation | 285 | 288–292 |

The financial chapter includes a restated statement subsection on pages 217–273. The independent text pass found only page labels or similarly sparse text on 66 pages, including 218–273. One additional OCR flag remains unconfirmed. Sampled table regions on physical pages 37, 100, 112 and 154 matched 1, 3, 3 and 1 visible tables respectively after tuning. All eight locations were found with no extra candidates on those pages. This measures region presence only. Exact bounding boxes, row and cell accuracy and performance on unseen documents remain unmeasured. The same sample informed the fixes. No independent holdout, mainboard RHP, manufacturing, technology or financial-services prospectus was available.

Limitations include approximate reading order for complex layouts, mixed text directions, heuristic section and table detection, partial period and unit vocabulary, split row labels, merged cells and repeated headers. Matched contents hints are retained on sections. Some subheadings share a category with their parent or summary. Diagrams can trigger OCR review. Successful end-to-end Tesseract execution, OCR accuracy, failover under load, live-feed impact and native PDF navigation across browser settings remain unverified. The original download and new-tab actions remain available.

## File inventory

Java paths below are relative to `trading/src/main/java/com/markews/data_ingestion/ipo/`. This package retains its package-private storage and document contracts.

- New service files are ExtractionProperties.java, ExtractionData.java, ExtractionStore.java, PdfPageReader.java, FinancialText.java, ProspectusOcr.java, SectionDetector.java, FinancialTableDetector.java, ExtractionQuality.java, ExtractionQueue.java, ExtractionProcessor.java, IpoExtractedDocumentReader.java, ExtractionController.java, ExtractionAdminController.java and ExtractionBackfill.java.
- Updated service files are DocumentVersions.java, IpoDocumentController.java, IpoDocumentProperties.java, DocumentQueue.java, IpoDocumentJob.java and ProspectusClient.java. Trading resources include updated application.yaml and new ipo-section-patterns.properties. Trading tests in the corresponding IPO test package include new ExtractionTest.java and updated DocumentIntegrationTest.java and ProspectusTest.java.
- New UI files in `order-flow/src/features/ipos/` are extraction.tsx, ProspectusExplorer.tsx and ProspectusExplorer.test.tsx. Updated files are IpoPage.tsx, IpoPage.test.tsx, Prospectuses.tsx and Prospectuses.test.tsx.
- Other Order Flow changes are src/features/market-pulse/MarketPulseRoutes.tsx, new src/styles/prospectus-explorer.css, vite.config.ts, server/index.mjs and server/viteHost.test.ts.
- Documentation includes this report and the updated Trading docs/ipo-documents.md. Local review images are verification/explorer-light.png and verification/explorer-dark.png.
