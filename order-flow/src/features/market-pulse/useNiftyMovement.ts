import { useEffect, useMemo, useState } from 'react';
import { useThrottled } from '@/features/market-flow/useMarketFlow';
import { niftyScope, type IndexScope, parseConstituentHistory, parseConstituentMovement,
  parseConstituents, useIndexResource, useMarketResource } from './indexDataService';
import { loadUsMembers, usIndexId } from './usIndexMovement';
import { movementStocks, type MovementPeriod } from './niftyMovementModel';
import { movementBuckets, movementRangeIndices, type MovementRange } from './niftyMovementRange';
import type { UpstoxQuote } from './upstoxDataService';

const historyRefresh = (value?: ReturnType<typeof parseConstituentHistory>) => value?.loading ? 3_000 : 300_000;
const rangeRefresh = (value?: ReturnType<typeof parseConstituentMovement>) => value?.loading ? 3_000 : 0;

interface Selection { range: MovementRange; dates: string[]; debounce: boolean }

export function useNiftyMovement(quotes: readonly UpstoxQuote[], marketClosed: boolean,
  scope: IndexScope = niftyScope, initialPeriod: MovementPeriod = '1D', rememberPeriod?: (value: MovementPeriod) => void) {
  const [period, setPeriod] = useState<MovementPeriod>(scope.history ? initialPeriod : '1D');
  const base = '/' + scope.id;
  const us = usIndexId(scope.id);
  const indiaRoster = useIndexResource(!us && scope.constituents ? base + '/constituents' : null, parseConstituents, 35_000);
  const usRoster = useMarketResource(us, loadUsMembers, 60_000);
  const roster = us ? usRoster : indiaRoster;
  const history = useIndexResource(scope.history ? base + '/constituent-history' : null, parseConstituentHistory, historyRefresh);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [readySelection, setReadySelection] = useState<Selection | null>(null);
  useEffect(() => {
    if (!selection?.debounce) return;
    const timer = setTimeout(() => setReadySelection(selection), 180);
    return () => clearTimeout(timer);
  }, [selection]);
  const committed = selection && (!selection.debounce || readySelection === selection) ? selection.range : null;
  const rangePath = committed ? `${base}/constituent-movement?start=${committed.start}&end=${committed.end}` : null;
  const rangeData = useIndexResource(rangePath, parseConstituentMovement, rangeRefresh);
  const latestDates = useMemo(() => history.value?.sessions.map(({ date }) => date) ?? [], [history.value]);
  // An archive refresh must not change the meaning of a committed range or its labels.
  const dates = selection?.dates ?? latestDates;
  const buckets = useMemo(() => movementBuckets(dates, period), [dates, period]);
  const batch = useThrottled(quotes, 5_000);
  const stocks = useMemo(() => movementStocks(roster.value ?? [], batch, period, history.value?.sessions ?? []),
    [roster.value, batch, period, history.value]);
  const historical = period !== '1D';
  const historyPending = history.loading || (!history.failed && history.value?.loading && !history.value.sessions.length);
  const loading = roster.loading || (stocks.length > 0 && historical && historyPending);
  const historyFailed = historical && (history.failed || (!historyPending && !history.value?.sessions.length));
  const hasReturns = stocks.some(({ change }) => change !== null);
  const closed = marketClosed || (stocks.some(({ marketState }) => marketState === 'CLOSED')
    && !stocks.some(({ marketState }) => marketState === 'OPEN' || marketState === 'PRE_OPEN'));
  const message = roster.failed ? `Could not load ${scope.label} constituents.`
    : historyFailed ? 'Could not load constituent history.' : !hasReturns ? `${period} returns unavailable.` : undefined;

  const rangePending = selection !== null && (!committed || rangeData.loading
    || (!rangeData.failed && rangeData.value?.loading === true && rangeData.value.returns.size === 0));
  const rangeStocks = useMemo(() => stocks.map((stock) => ({
    ...stock, change: rangeData.value?.returns.get(stock.id) ?? null, marketState: 'UNKNOWN', timestamp: null,
  })), [stocks, rangeData.value]);
  const available = rangeStocks.filter(({ change }) => change !== null).length;
  const rangeMessage = rangePending ? undefined : rangeData.failed ? 'Could not load historical movement.'
    : !available ? 'Returns unavailable for this range.'
      : available < rangeStocks.length ? `${available} of ${rangeStocks.length} returns available` : undefined;

  return { scope, stocks: selection ? rangeStocks : stocks, period, loading: selection ? rangePending : loading,
    closed, message, buckets, history: history.value?.sessions, range: selection?.range,
    rangeMessage, rangeRetry: rangeData.failed || !available ? rangeData.retry : undefined,
    calendarLoading: historyPending, calendarFailed: history.failed, retryCalendar: history.retry,
    commitRange: (range: MovementRange, debounce: boolean) => setSelection({ range, debounce, dates }),
    backToLatest: () => setSelection(null),
    retry: roster.failed ? roster.retry : historical && (historyFailed || !hasReturns) ? history.retry : undefined,
    retryRoster: roster.retry, rosterFailed: roster.failed,
    selectPeriod: (value: MovementPeriod) => {
      if (value === period) return;
      if (selection) {
        const next = movementBuckets(dates, value);
        const { start, end } = movementRangeIndices(next, selection.range);
        setSelection({ range: { start: next[start].start, end: next[end].end }, dates, debounce: false });
      }
      rememberPeriod?.(value);
      setPeriod(value);
    },
  };
}
