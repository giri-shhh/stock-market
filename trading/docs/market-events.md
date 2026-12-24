# Market Pulse calendar

Open **Calendar** in the Market Pulse sidebar or go to **/calendar**. Month displays a Monday-first six-week grid. Week shows an all-day row and an IST time grid. Agenda groups events by date and is the default on narrow screens.

## Run the calendar with demo data

Run these commands from `order-flow/` with Node 22.18 or later.

```powershell
npm install
npm run dev:calendar
```

Open [the November demo](http://localhost:5195/calendar?date=2026-11-26&view=month) and select **+2 more** on 26 November. The demo serves illustrative events at both market-event endpoints through Vite's development server. It also labels the dashboard's Upcoming Events preview. The normal Vite, preview and production hosts use Trading.

## Run with live and reviewed data

1. Start MongoDB. Set `SPRING_PROFILES_ACTIVE=dev` for local Trading. Set `MONGODB_URI` if the MongoDB URI differs from `mongodb://localhost:27017/cryptomarket`.
2. Import the reviewed releases and dates from `trading/` using Java 21. Both imports use the same MongoDB as Trading.

   ```powershell
   $env:SPRING_PROFILES_ACTIVE = 'dev'
   .\gradlew.bat importIndiaCalendar '--args=docs/india-market-events-2026-27.csv'
   .\gradlew.bat importIndiaCalendar '--args=docs/reviewed-market-events-2026-27.csv'
   .\gradlew.bat bootRun
   ```

3. From `order-flow/`, run `npm run dev:web` and open [the calendar](http://localhost:5195/calendar). Set `TRADING_API_TARGET` if Trading uses a different host or port. Static dashboards must forward both market-event paths to Trading.

The [India schedule](india-market-events-2026-27.csv) contains reviewed MoSPI CPI, GDP and IIP releases and RBI MPC dates for November 2026 through March 2027. Update it from the [MoSPI advance release calendar](https://www.mospi.gov.in/advance-release-calendar) and [RBI MPC meeting schedule](https://www.rbi.org.in/Scripts/FS_PressRelease.aspx?prid=62422).

The [supplemental schedule](reviewed-market-events-2026-27.csv) records published Fed decisions and minutes, selected EIA weekly petroleum release dates, selected MSCI index effective dates, a tentative TCS earnings date and full-day exchange closures. It includes the regular 2026 NSE and BSE equity, MCX, NYSE and Nasdaq holiday schedules and the 2027 NYSE schedule. Add newer exchange notices and revisions as they are published. Partial closes require separate coverage. [Federal Reserve calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) · [EIA schedule](https://www.eia.gov/petroleum/supply/weekly/schedule.php) · [MSCI review dates](https://www.msci.com/eqb/pressreleases/archive/ir_dates.pdf) · [TCS financial calendar](https://www.tcs.com/content/dam/tcs/investor-relations/financial-statements/2025-26/ar/annual-report-2025-2026.pdf)

Trading pulls the [BLS iCalendar feed](https://www.bls.gov/help/hlpical.htm) on startup and daily at 06:00 IST for national US CPI, PPI and Employment Situation releases. `MARKET_EVENTS_BLS_CRON` and `MARKET_EVENTS_BLS_ZONE` override the schedule.

Trading reads expiry dates for futures on configured NSE and BSE equities and indices from the public [Upstox instrument masters](https://upstox.com/developer/api-documentation/instruments/). It runs at startup and at 07:15 IST by default. Override with `MARKET_EVENTS_UPSTOX_FUTURES_CRON`. Set either calendar cron to `-` to disable that job including its startup pull. MCX gold, silver and copper futures dates follow the existing Upstox MCX catalog refresh when that integration is enabled. The master supplies expiry dates and the calendar shows their time as TBD.

Sources retain their last successful data on fetch or parse failure. The calendar reports last successful syncs, failures and stale data. Reviewed sources report the most recent import. Coverage is currently limited to these releases, exchanges and contracts. Broader global macro, comprehensive earnings and values, options expiries, regular EIA releases and commodity meetings require additional data.

## Revise or extend reviewed schedules

Copy the [India CSV template](india-market-events-template.csv) or use the header in the supplemental schedule. Use UTF-8 and one row per event. Quote fields that contain commas and escape double quotes by doubling them. The importer validates the entire file before writing.

- Use a stable key within each source, such as `cpi-2026-11` for a reference period. Reuse the key and set `RESCHEDULED` when a revised release moves. Use `CANCELLED` to withdraw a published event. Other supported statuses are `SCHEDULED`, `CONFIRMED` and `TENTATIVE`.
- Supply the official HTTPS source URL and an ISO `eventDate` as published. The India template uses optional `timeIST` in `HH:mm`. An empty time imports as `TIME_TBD`.
- The supplemental header supports `TIMED` with `sourceTime` in `HH:mm` and an IANA `sourceTimezone`, `ALL_DAY` with an optional exclusive `endDate`, and `TIME_TBD` with a known date. Use the source's published precision.
- Include the `ticker` if the source identifies one. Trading deals in exchange dates for date-only events and stores actual timed starts in UTC for DST-aware IST display.

## API

- `GET /api/market-events?days=7&limit=5` serves the upcoming preview. The IST date window includes today and excludes past timed events. Filter by `country` and the specific `category` code. Positive limits are capped at 30 days and 100 events.
- `GET /api/market-events/range?from=2026-10-26&to=2026-12-07` serves the visible calendar. Dates are inclusive at `from` and exclusive at `to`. The maximum span is 62 days. It includes events overlapping the window and returns up to 2,500 rows with a `truncated` flag and source freshness. Results sort by IST display date, start instant and stable event key.
- Range filters are comma-separated `groups`, `impact`, `country`, `exchange` and `ticker`. Groups are `MACRO`, `CENTRAL_BANKS`, `EARNINGS`, `COMMODITIES`, `EXPIRIES`, `HOLIDAYS` and `INDEX_REBALANCES`. The range response includes the event details used by the UI. Values and confirmed times appear when supplied.
- The fallback impact rules classify CPI, GDP, the US Employment Situation, RBI MPC and Fed policy decisions as high impact. Other events have unknown impact unless an explicit classification was supplied.

From `trading/`, run `.\gradlew.bat test` with Java 21. Set `MARKET_EVENTS_TEST_MONGO_URI` to enable the calendar integration test, which uses a temporary database. From `order-flow/`, run `npm test -- src/features/market-pulse`.
