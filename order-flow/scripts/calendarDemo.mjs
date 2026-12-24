const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

const sampleRows = [
  [3, 'India PMI', 'MACRO', 'PMI', 'IN', '09:15', 'MEDIUM'],
  [5, 'RBI policy', 'CENTRAL_BANKS', 'MPC', 'IN', '10:00', 'HIGH'],
  [10, 'India CPI', 'MACRO', 'CPI', 'IN', '09:30', 'HIGH'],
  [11, 'Q3 earnings', 'EARNINGS', 'EARNINGS', 'IN', null, 'MEDIUM', 'NSE', 'RELIANCE'],
  [13, 'EIA oil stocks', 'COMMODITIES', 'COMMODITIES', 'US', '22:00', 'MEDIUM'],
  [17, 'US CPI', 'MACRO', 'CPI', 'US', '20:00', 'HIGH'],
  [19, 'FOMC minutes', 'CENTRAL_BANKS', 'FED_MINUTES', 'US', null, 'MEDIUM'],
  [24, 'OPEC+ meeting', 'COMMODITIES', 'COMMODITIES', 'GLOBAL', null, 'HIGH'],
  [25, 'Fed remarks', 'CENTRAL_BANKS', 'FED_MEETING', 'US', null, 'UNKNOWN'],
  [26, 'NIFTY expiry', 'EXPIRIES', 'EXPIRY', 'IN', '09:15', 'HIGH', 'NSE', 'NIFTY'],
  [26, 'US market holiday', 'HOLIDAYS', 'HOLIDAY', 'US', '', 'UNKNOWN', 'NYSE'],
  [26, 'India earnings', 'EARNINGS', 'EARNINGS', 'IN', '16:00', 'MEDIUM', 'BSE', 'TCS'],
  [26, 'US employment', 'MACRO', 'EMPLOYMENT', 'US', '19:00', 'HIGH'],
  [26, 'MCX copper expiry', 'EXPIRIES', 'EXPIRY', 'IN', null, 'UNKNOWN', 'MCX', 'COPPER'],
  [27, 'India GDP', 'MACRO', 'GDP', 'IN', null, 'HIGH'],
  [30, 'MSCI rebalance', 'INDEX_REBALANCES', 'INDEX_REBALANCE', 'GLOBAL', null, 'MEDIUM'],
];

function addDays(day, steps) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + steps);
  return date.toISOString().slice(0, 10);
}

function demoRange(from, to, filters, now) {
  const events = [];
  const groups = filters.get('groups')?.split(',');
  const month = new Date(from.slice(0, 7) + '-01');
  for (; month.toISOString().slice(0, 10) < to; month.setUTCMonth(month.getUTCMonth() + 1)) {
    const prefix = month.toISOString().slice(0, 7);
    for (const [index, row] of sampleRows.entries()) {
      const [day, title, group, category, country, time, impact, exchange, ticker] = row;
      if (month.getUTCMonth() !== 10 && dateFormat.format(now).slice(0, 7) !== prefix && day > 25) continue;
      const date = prefix + '-' + String(day).padStart(2, '0');
      if (date < from || date >= to || new Date(date).getUTCMonth() !== month.getUTCMonth()
        || (groups && !groups.includes(group)) || (filters.has('category') && filters.get('category') !== category)
        || (filters.has('country') && filters.get('country') !== country) || (filters.has('impact') && filters.get('impact') !== impact)
        || (filters.has('exchange') && filters.get('exchange') !== exchange) || (filters.has('ticker') && filters.get('ticker') !== ticker)) continue;
      events.push({
        eventKey: 'DEMO:' + prefix + ':' + index, sourceEventId: prefix + ':' + index, title, group, category, country, impact,
        timing: time === null ? 'TIME_TBD' : time ? 'TIMED' : 'ALL_DAY',
        status: title === 'Fed remarks' ? 'TENTATIVE' : title === 'US employment' ? 'RESCHEDULED' : 'SCHEDULED',
        displayDate: date, eventDate: date, startsAt: time ? new Date(date + 'T' + time + ':00+05:30').toISOString() : undefined,
        source: 'DEMO', lastVerifiedAt: now.toISOString(), exchange, ticker,
        instrumentIds: ticker ? ['DEMO:' + ticker] : [],
        values: title === 'US CPI' ? { actual: '2.4%', forecast: '2.5%' } : undefined,
      });
    }
  }
  return events.sort((a, b) => a.displayDate.localeCompare(b.displayDate)
    || (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.eventKey.localeCompare(b.eventKey, 'en'));
}

function validDate(value) {
  return value && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function calendarDemo() {
  return {
    name: 'market-calendar-demo',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const { pathname, searchParams } = new URL(req.url, 'http://localhost');
        if (pathname !== '/api/market-events' && pathname !== '/api/market-events/range') return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { Allow: 'GET, HEAD' });
          return res.end();
        }
        const now = new Date();
        const range = pathname.endsWith('/range');
        const days = Number(searchParams.get('days') ?? 7);
        const limit = Number(searchParams.get('limit') ?? 5);
        const from = range ? searchParams.get('from') : dateFormat.format(now);
        const to = range ? searchParams.get('to') : addDays(from, Number.isInteger(days) ? Math.min(days, 30) : 0);
        const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
        if (!validDate(from) || !validDate(to) || span < 1 || span > 62 || (!range && (!Number.isInteger(limit) || limit < 1))) {
          res.writeHead(400);
          return res.end();
        }
        const events = demoRange(from, to, searchParams, now);
        const response = {
          demo: true, truncated: false,
          events: range ? events : events.filter((event) => !event.startsAt || Date.parse(event.startsAt) >= now.valueOf())
            .slice(0, Math.min(limit, 100)),
          sources: [{ source: 'DEMO', lastSuccessfulSyncAt: now.toISOString() }],
        };
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify(response));
      });
    },
  };
}
