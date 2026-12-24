import { Dropdown } from '@/components/common/Dropdown';
import { ArrowsIn, ArrowsOut } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { QuoteFreshness } from '@/components/market-pulse/QuoteFreshness';
import { ChangeIndicator, Sparkline } from '@/components/market-pulse/QuotePanel';
import { PanelFeedback } from '@/components/market-pulse/Panel';
import { Skeleton } from '@/components/market-pulse/Skeleton';
import { indexUrl, parseChain, parseDepth, parseExpiries, type FutureQuote,
  type OptionChain, type OptionLeg, useMarketResource, useUpstoxResource } from './indexDataService';
import { getSpotJson, SpotHttpError } from './spotMarketTransport';
import { stockUrl } from './stockDataService';
import { futureBasis } from './indexModel';
import { IndexMessage, IndexPanel, IndexTime, price, quantity } from './IndexPanels';
import { formatQuotePrice, formatSigned, istDate, sessionDateLabel } from './marketFormat';
import { isFreshQuote, upstoxClockSkewMs, type QuoteStatus } from './quoteFreshness';
import type { UpstoxQuote } from './upstoxDataService';
import { useIndexOptionPrices } from './useIndexOptionPrices';
import type { NiftyOption } from './niftyOptionChart';

type OpenOptionChart = (option: NiftyOption, source: HTMLButtonElement) => void;
import { createPivotCalculator, type PivotValues } from './indicators/pivots';
import { usePivotHistory } from './indicators/pivotDataService';
import { pivotStrikeLevels } from './optionChainPivots';
import { callGreeks, putGreeks, greekColumnWidths, greekTableMinWidth, optionGreekScales,
  OptionGreekCell, OptionGreekHeader } from './OptionChainGreeks';

const OPTIONS_POLL_MS = 25_000;
const derivativePath = (id: string, stock: boolean, endpoint: string) =>
  `/${stock ? 'stocks' : 'indices'}/${id}/${endpoint}`;
const derivativeLink = (id: string, stock: boolean, view: 'options' | 'futures', params?: Record<string, string>) =>
  stock ? stockUrl(id, 'fno', params) : indexUrl(id, view, params);

async function loadDashboardExpiries(path: string, signal: AbortSignal) {
  try {
    return parseExpiries(await getSpotJson(`/api/v1/market/upstox${path}`, signal));
  } catch (error) {
    if (error instanceof SpotHttpError && error.status === 404) return [];
    throw error;
  }
}

function optionOiChange(leg: OptionLeg | null) {
  return leg?.oi != null && leg.prevOi != null ? formatSigned(leg.oi - leg.prevOi, 0) : '—';
}

const dashboardColumns = ['Call OI', 'Call LTP', 'Strike', 'Put LTP', 'Put OI'];

function OpenInterestHeading({ side }: { side: 'call' | 'put' }) {
  return <th scope="col" aria-label={`${side === 'call' ? 'Call' : 'Put'} open interest`}>
    <div className={`mp-option-oi mp-option-oi--${side}`}>
      <div className="mp-option-oi-value"><span>Open interest</span><abbr title="Open interest">OI</abbr></div>
    </div>
  </th>;
}

function OpenInterest({ side, value, max }: { side: 'call' | 'put'; value?: number | null; max: number }) {
  const width = value != null && max > 0 ? (value / max) * 100 : 0;
  return <td>
    <div className={`mp-option-oi mp-option-oi--${side}`}>
      <span className="mp-option-oi-value">{quantity(value)}</span>
      <span className="mp-option-oi-track" aria-hidden="true">
        <span className="mp-option-oi-bar" style={{ width: `${width}%` }} />
      </span>
    </div>
  </td>;
}

export function centerAtmRow(scroller: HTMLDivElement, row: HTMLTableRowElement) {
  const body = row.parentElement;
  if (!body) return;
  const headerHeight = row.closest('table')?.tHead?.getBoundingClientRect().height ?? 0;
  const rowHeight = row.getBoundingClientRect().height;
  // The preceding row (or the start of the body) gives the ATM row's position in the strike list.
  const rowTop = row.previousElementSibling?.getBoundingClientRect().bottom ?? body.getBoundingClientRect().top;
  const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
  scroller.scrollTop += rowTop - viewportTop - (scroller.clientHeight + headerHeight - rowHeight) / 2;
}

export function OptionTable({ columns, children, scrollRef, scrollId, dashboard, preview, loading, pcr, bidAsk, dashboardGreeks }: {
  columns: string[]; children: ReactNode; scrollRef?: Ref<HTMLDivElement>;
  dashboard: boolean; preview?: boolean; loading?: boolean; scrollId?: string;
  pcr?: OptionChain['pcr']; bidAsk?: boolean; dashboardGreeks?: boolean;
}) {
  const legendId = useId();
  const ratio = pcr?.ratio == null ? null : price(pcr.ratio);
  const partial = pcr?.status === 'PARTIAL';
  const ratioLabel = partial ? 'Open interest put/call ratio (partial)' : 'Open interest put/call ratio';
  const groupSize = dashboardGreeks ? 2 + putGreeks.length : 2;
  const widths = dashboardGreeks ? greekColumnWidths : undefined;
  return <><div className={`mp-index-table-scroll${dashboard ? ' mp-dashboard-options-scroll' : preview ? '' : ' mp-options-table-scroll'}${bidAsk ? ' mp-delta-option-scroll' : ''}`}
    id={scrollId} ref={scrollRef} role="region" aria-label="Option strikes" tabIndex={loading ? undefined : 0}>
    <table className={`mp-index-table mp-index-chain${dashboardGreeks ? ' mp-option-greek-layout' : ''}`}
      aria-describedby={dashboardGreeks ? legendId : undefined}>
      {bidAsk ? <>
        <colgroup span={3} /><colgroup><col className="mp-option-strike-col" /></colgroup><colgroup span={3} />
      </> : dashboard && <>
        <colgroup>
          <col className="mp-option-oi-col" style={widths && { width: widths.oi }} />
          {widths && callGreeks.map((greek) => <col key={greek} style={{ width: widths.greek }} />)}
          <col className="mp-option-ltp-col" style={widths && { width: widths.ltp }} />
        </colgroup>
        <colgroup><col className="mp-option-strike-col" style={widths && { width: widths.strike }} /></colgroup>
        <colgroup>
          <col className="mp-option-ltp-col" style={widths && { width: widths.ltp }} />
          {widths && putGreeks.map((greek) => <col key={greek} style={{ width: widths.greek }} />)}
          <col className="mp-option-oi-col" style={widths && { width: widths.oi }} />
        </colgroup>
      </>}
      {bidAsk ? <thead>
        <tr className="mp-option-groups"><th scope="colgroup" colSpan={3}>Calls</th>
          <td className="mp-option-strike-col" /><th scope="colgroup" colSpan={3}>Puts</th></tr>
        <tr>{columns.map((column, index) => <th key={index} scope="col"
          className={index === 3 ? 'mp-option-strike-col' : undefined}
          aria-label={index === 3 ? undefined : `${index < 3 ? 'Call' : 'Put'} ${column === 'OI' ? 'open interest in contracts' : column}`}>{column}</th>)}</tr>
      </thead> : dashboard ? <thead>
        <tr className="mp-option-groups">
          <th scope="colgroup" colSpan={groupSize}>Calls</th>
          <td className="mp-option-strike-col mp-option-pcr" title={ratioLabel}
            aria-label={`${ratioLabel}, ${loading ? 'loading' : ratio ?? 'unavailable'}`}>
            {loading ? <Skeleton width="4ch" /> : <strong className={partial ? 'mp-index-warning' : undefined}>{ratio ?? '—'}</strong>}
          </td>
          <th scope="colgroup" colSpan={groupSize}>Puts</th>
        </tr>
        <tr>
          <OpenInterestHeading side="call" />
          {dashboardGreeks && callGreeks.map((greek) => <OptionGreekHeader key={greek} greek={greek} side="Call" />)}
          <th scope="col" className="mp-option-call-ltp" aria-label="Call LTP">LTP</th>
          <th scope="col" className="mp-option-strike-col">Strike</th>
          <th scope="col" className="mp-option-put-ltp" aria-label="Put LTP">LTP</th>
          {dashboardGreeks && putGreeks.map((greek) => <OptionGreekHeader key={greek} greek={greek} side="Put" />)}
          <OpenInterestHeading side="put" />
        </tr>
      </thead> : <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>}
      <tbody aria-hidden={loading || undefined}>{children}</tbody>
    </table>
  </div>
  {dashboardGreeks && <p id={legendId} className="mp-option-greek-legend">
    Bar length shows magnitude on a shared scale for each Greek. Δ and Θ extend left for negative values and right for positive values.
    Γ and ν start at the left.
  </p>}
  </>;
}

function dashboardChainPlaceholder(loading: boolean, message: string, retry: (() => void) | undefined,
  scrollRef: Ref<HTMLDivElement>, scrollId: string | undefined, dashboardGreeks: boolean, columnCount: number) {
  const strikeIndex = Math.floor(columnCount / 2);
  const centerCellClasses = ['mp-option-call-ltp', 'mp-option-strike-col', 'mp-option-put-ltp'];
  return <>
    <OptionTable key="strikes" columns={dashboardColumns} dashboard loading={loading} {...{ scrollRef, scrollId, dashboardGreeks }}>
      {loading ? Array.from({ length: 13 }, (_, index) => <tr key={index}>
        {Array.from({ length: columnCount }, (_, column) => <td key={column} className={centerCellClasses[column - strikeIndex + 1]}>
          <Skeleton width={column === 0 || column === columnCount - 1 ? '8ch' : '4ch'} />
        </td>)}
      </tr>) : <tr className="mp-option-feedback"><td colSpan={columnCount}>
        <PanelFeedback retry={retry}>{message}</PanelFeedback>
      </td></tr>}
    </OptionTable>
  </>;
}

function useOptionChainQuotes(chain: OptionChain | undefined, underlying: string | undefined, liveExpiry: string | undefined,
  now: number, failed: boolean) {
  const live = useIndexOptionPrices(underlying, liveExpiry, now);
  const quoted = chain ? chain.coverage.quotedCalls + chain.coverage.quotedPuts : 0;
  const latestPrices = new Map<string, number>();
  const latestOi = new Map<string, number>();
  let latestTrade: number | null = null;
  let latestOiTime: number | null = null;
  if (chain && live.prices.size) {
    for (const { call, put } of chain.strikes) {
      for (const leg of [call, put]) {
        const quote = leg && live.prices.get(leg.key);
        if (!quote) continue;
        if (quote.ltp !== null && quote.timestamp !== null && quote.timestamp >= (chain.asOf ?? 0)
          && isFreshQuote(quote.timestamp, now, 90_000, upstoxClockSkewMs)) {
          latestPrices.set(quote.key, quote.ltp);
          latestTrade = Math.max(latestTrade ?? 0, quote.timestamp);
        }
        if (quote.oi !== null && quote.oiTimestamp !== null && quote.oiTimestamp >= (chain.asOf ?? chain.fetchedAt)
          && isFreshQuote(quote.oiTimestamp, now, 90_000, upstoxClockSkewMs)) {
          latestOi.set(quote.key, quote.oi);
          latestOiTime = Math.max(latestOiTime ?? 0, quote.oiTimestamp);
        }
      }
    }
  }
  const snapshotStatus: QuoteStatus = !chain || quoted === 0 ? 'Unavailable'
    : failed || chain.stale || !isFreshQuote(chain.asOf ?? chain.fetchedAt, now, 90_000) ? 'Stale' : 'Snapshot';
  const status: QuoteStatus = !chain ? 'Unavailable' : latestTrade !== null || latestOiTime !== null ? 'Live'
    : live.reconnecting ? 'Reconnecting' : snapshotStatus;
  const updatedChain = chain && latestOi.size ? applyLiveOpenInterest(chain, latestOi) : chain;
  return { quoted, latestPrices, latestTrade, latestOiTime, snapshotStatus, status, chain: updatedChain };
}

function applyLiveOpenInterest(chain: OptionChain, liveOi: ReadonlyMap<string, number>): OptionChain {
  const coverage = { ...chain.coverage, callsWithOi: 0, putsWithOi: 0 };
  let callTotal = 0;
  let putTotal = 0;
  const strikes = chain.strikes.map((row) => {
    const callOi = row.call ? liveOi.get(row.call.key) ?? row.call.oi : null;
    const putOi = row.put ? liveOi.get(row.put.key) ?? row.put.oi : null;
    if (callOi !== null) {
      coverage.callsWithOi++;
      callTotal += callOi;
    }
    if (putOi !== null) {
      coverage.putsWithOi++;
      putTotal += putOi;
    }
    return { ...row, call: row.call && { ...row.call, oi: callOi }, put: row.put && { ...row.put, oi: putOi } };
  });
  const usable = coverage.callsWithOi > 0 && coverage.putsWithOi > 0
    && coverage.callsWithOi * 100 >= coverage.expectedCalls * 80
    && coverage.putsWithOi * 100 >= coverage.expectedPuts * 80 && callTotal > 0;
  const complete = coverage.callsWithOi === coverage.expectedCalls && coverage.putsWithOi === coverage.expectedPuts;
  return { ...chain, strikes, coverage, pcr: {
    ratio: usable ? putTotal / callTotal : null,
    status: usable ? (complete ? 'COMPLETE' : 'PARTIAL') : 'UNAVAILABLE',
    callTotal: coverage.callsWithOi ? callTotal : null,
    putTotal: coverage.putsWithOi ? putTotal : null,
  } };
}

type GreekLayout = 'compact' | 'fits-table' | 'fits-three-cards';

function threeOverviewCardsWidth(first: Element, last: Element) {
  const start = first.getBoundingClientRect();
  const end = last.getBoundingClientRect();
  // Include the two gaps, and require all three reference cards to share a row.
  return start.width > 0 && end.width > 0 && start.top === end.top ? end.right - start.left : Infinity;
}

function OptionChainRows({ id, expiry, preview, dashboard, stock, summary, snapshot, resource, quotes, freshness,
  expiryLoading, expiryMessage, retryExpiry, pivots, expanded, scrollId, overview, onOptionChart }: {
  id: string; expiry?: string; preview: boolean; dashboard: boolean; stock: boolean; summary: boolean;
  snapshot?: OptionChain;
  resource: ReturnType<typeof useUpstoxResource<OptionChain>>;
  quotes: ReturnType<typeof useOptionChainQuotes>;
  freshness: ReactNode;
  expiryLoading?: boolean;
  expiryMessage?: string;
  retryExpiry?: () => void;
  pivots?: PivotValues;
  expanded?: boolean;
  scrollId?: string;
  overview?: RefObject<HTMLDivElement | null>;
  onOptionChart?: OpenOptionChart;
}) {
  const [greeks, setGreeks] = useState(false);
  const [greekLayout, setGreekLayout] = useState<GreekLayout>('compact');
  const [strikeWindow, setStrikeWindow] = useState('all');
  const atmRow = useRef<HTMLTableRowElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const previousScrollY = useRef<number | null>(null);
  const positioned = useRef<string>(undefined);
  const { chain, quoted, latestPrices, snapshotStatus, status } = quotes;
  const spot = chain?.spot ?? null;
  const strikePivots = useMemo(() => pivotStrikeLevels(chain?.strikes ?? [], pivots), [chain?.strikes, pivots]);
  const allStrikes = chain?.strikes ?? [];
  const atm = spot === null || !allStrikes.length ? -1 : allStrikes.reduce((best, row, index) =>
    Math.abs(row.strike - spot) < Math.abs(allStrikes[best].strike - spot) ? index : best, 0);
  const atmStrike = allStrikes[atm]?.strike;
  const hasQuotes = quoted > 0 || latestPrices.size > 0;
  const dashboardGreeks = greekLayout !== 'compact' && Boolean(expanded || (overview && greekLayout === 'fits-three-cards'));
  const dashboardColumnCount = dashboardColumns.length + (dashboardGreeks ? 2 * putGreeks.length : 0);
  const scales = useMemo(() => dashboardGreeks && snapshot ? optionGreekScales(snapshot.strikes) : null,
    [dashboardGreeks, snapshot]);

  useLayoutEffect(() => {
    const scroller = scrollArea.current;
    if (!dashboard || id !== 'nifty-50' || !scroller || typeof ResizeObserver !== 'function') return;
    const card = scroller.closest('.mp-dashboard-options');
    const overviewRow = overview?.current;
    const [first, , last] = Array.from(overviewRow?.querySelectorAll(':scope > .mp-quotes') ?? []).slice(-3);
    let viewportWidth = 0;
    let layout: GreekLayout | undefined;
    const observer = new ResizeObserver((entries) => {
      // This fixed grid track stays independent of the table. Its content box excludes padding and the stable gutter.
      const viewport = entries.find(({ target }) => target === scroller);
      if (viewport) viewportWidth = viewport.contentRect.width;
      let next: GreekLayout = 'compact';
      if (viewportWidth >= greekTableMinWidth) {
        const spansThree = card && first && last && card.getBoundingClientRect().width >= threeOverviewCardsWidth(first, last);
        next = spansThree ? 'fits-three-cards' : 'fits-table';
      }
      if (next === layout) return;
      layout = next;
      // Swap headers and rows before paint when the table crosses the width limit.
      flushSync(() => setGreekLayout(next));
    });
    observer.observe(scroller);
    if (card && overviewRow && first && last) {
      observer.observe(card);
      observer.observe(overviewRow);
      observer.observe(first);
      observer.observe(last);
    }
    return () => observer.disconnect();
  }, [dashboard, id, overview]);

  useLayoutEffect(() => {
    if (expanded) {
      previousScrollY.current = window.scrollY;
      scrollArea.current?.closest('.mp-dashboard-options')?.scrollIntoView?.({ block: 'start' });
    } else if (previousScrollY.current !== null) {
      window.scrollTo(0, previousScrollY.current);
      previousScrollY.current = null;
    }
  }, [expanded]);

  useLayoutEffect(() => {
    positioned.current = undefined;
  }, [id, expiry]);

  useLayoutEffect(() => {
    const scroller = scrollArea.current;
    const row = atmRow.current;
    if (!dashboard || !expiry || positioned.current === expiry || atmStrike === undefined || !hasQuotes || !scroller || !row) return;
    centerAtmRow(scroller, row);
    positioned.current = expiry;
  }, [dashboard, id, expiry, atmStrike, hasQuotes]);

  if (!chain || !expiry) {
    if (dashboard) return dashboardChainPlaceholder(
      Boolean(expiryLoading || resource.loading),
      expiry ? 'Option chain unavailable from Upstox.' : expiryMessage ?? 'Option expiries unavailable from Upstox.',
      expiry ? resource.retry : retryExpiry,
      scrollArea,
      scrollId,
      dashboardGreeks,
      dashboardColumnCount,
    );
    return <IndexMessage>{resource.loading ? 'Loading option chain…' : 'Option chain unavailable from Upstox.'}</IndexMessage>;
  }
  const { pcr, coverage, trend, asOf, fetchedAt } = chain;
  const radius = dashboard ? null : preview ? 2 : strikeWindow === 'all' ? null : Number(strikeWindow);
  let strikes = allStrikes;
  if (radius !== null && atm !== -1) {
    const count = radius * 2 + 1;
    const start = Math.max(0, Math.min(atm - radius, strikes.length - count));
    strikes = strikes.slice(start, start + count);
  }
  const hasGreeks = !preview && chain.strikes.some(({ call, put }) => [call, put].some((leg) => leg
    && [leg.iv, leg.delta, leg.gamma, leg.theta, leg.vega].some((value) => value !== null)));
  const showGreeks = greeks && hasGreeks;
  const expected = coverage.expectedCalls + coverage.expectedPuts;
  const hasChartableContracts = onOptionChart && strikes.some(({ call, put }) => call || put);
  const tableMessage = (!hasQuotes && !hasChartableContracts) || !strikes.length ? 'Upstox returned no option quotes for this expiry.'
    : preview && !dashboard && atm === -1 ? 'ATM strikes unavailable without a spot quote.' : null;
  const columns = preview ? dashboardColumns : ['Call OI', 'Call ΔOI', 'Call LTP',
    ...(showGreeks ? ['Call IV and Greeks'] : []), 'Strike', ...(showGreeks ? ['Put IV and Greeks'] : []),
    'Put LTP', 'Put ΔOI', 'Put OI'];
  const maxOi = dashboard ? strikes.reduce((max, { call, put }) => Math.max(max, call?.oi ?? 0, put?.oi ?? 0), 0) : 0;

  const analytics = (leg: OptionLeg | null) => showGreeks && <td className="mp-index-greeks">{leg
    ? <><span>IV {price(leg.iv)}{leg.iv == null ? '' : '%'}</span><span>Δ {price(leg.delta, 4)}</span>
      <span>Γ {price(leg.gamma, 4)}</span><span>Θ {price(leg.theta, 4)}</span><span>Vega {price(leg.vega, 4)}</span></>
    : '—'}</td>;
  const legPrice = (leg: OptionLeg | null, strike: number, side: NiftyOption['side']) => {
    const value = leg && (latestPrices.get(leg.key) ?? leg.ltp);
    const formatted = value == null ? '—' : formatQuotePrice(value, 2, 'INR');
    if (leg && onOptionChart) {
      const label = side === 'call' ? 'Open in Call chart' : 'Open in Put chart';
      return <button className="mp-option-ltp-button" type="button" title={label}
        aria-label={`${value == null ? 'LTP unavailable' : formatted} · ${label} · ${strike} · ${expiry}`}
        onClick={(event) => onOptionChart({ provider: 'upstox', key: leg.key, expiry, strike, side }, event.currentTarget)}>
        {formatted}
      </button>;
    }
    return leg && value != null && !preview && (stock || id === 'nifty-50')
      ? <MarketLink href={derivativeLink(id, stock, 'futures', { contract: leg.key, expiry })} aria-label={`Depth for ${leg.label}`}>
        {formatted}
      </MarketLink> : formatted;
  };
  const table = <OptionTable key="strikes" columns={columns} scrollRef={scrollArea} {...{ dashboard, preview, pcr, scrollId, dashboardGreeks }}>
    {tableMessage ? <tr className="mp-option-feedback"><td colSpan={dashboard ? dashboardColumnCount : columns.length}>
      <PanelFeedback retry={resource.failed ? resource.retry : undefined}>{tableMessage}</PanelFeedback>
    </td></tr> : strikes.map(({ strike, call, put }) => {
      const atMoney = atmStrike === strike;
      const atmPosition = stock || atmStrike === undefined || atMoney ? undefined : strike < atmStrike ? 'below' : 'above';
      const markers = strikePivots.get(strike);
      const markerSide = markers && (markers.every(({ side }) => side === markers[0].side) ? markers[0].side : 'both');
      return <tr key={strike} ref={atMoney ? atmRow : undefined} tabIndex={atMoney && !preview ? -1 : undefined}
        className={atMoney ? 'mp-index-atm' : undefined}>
        {dashboard ? <OpenInterest side="call" value={call?.oi} max={maxOi} /> : <td>{quantity(call?.oi)}</td>}
        {scales && callGreeks.map((greek) => <OptionGreekCell key={greek} greek={greek} leg={call} scale={scales[greek]} />)}
        {!preview && <td>{optionOiChange(call)}</td>}
        <td className={dashboard ? 'mp-option-call-ltp' : undefined}>{legPrice(call, strike, 'call')}</td>{analytics(call)}
        <th scope="row" className={dashboard ? 'mp-option-strike-col' : undefined} data-pivot-side={markerSide}>
          <span className="mp-option-strike">
            <span data-atm-position={atmPosition}>{quantity(strike)}</span>
            {(atMoney || markers) && <>{' '}<span className="mp-option-strike-badges">
              {atMoney && <small>ATM</small>}
              {markers?.map(({ level, side, price: levelPrice }) => {
                const detail = `Daily ${side} ${level}: ${price(levelPrice)}`;
                return <span key={level} className="mp-option-pivot" data-side={side} title={detail}>
                  <span aria-hidden="true">{level}</span><span className="mp-sr-only">{detail}</span>
                </span>;
              })}
            </span></>}
          </span>
        </th>
        {analytics(put)}<td className={dashboard ? 'mp-option-put-ltp' : undefined}>{legPrice(put, strike, 'put')}</td>
        {scales && putGreeks.map((greek) => <OptionGreekCell key={greek} greek={greek} leg={put} scale={scales[greek]} />)}
        {!preview && <td>{optionOiChange(put)}</td>}
        {dashboard ? <OpenInterest side="put" value={put?.oi} max={maxOi} /> : <td>{quantity(put?.oi)}</td>}
      </tr>;
    })}
  </OptionTable>;

  const trendMetric = trend && snapshotStatus === 'Snapshot' && <span>5m change <strong>{formatSigned(trend.change, 3)}</strong>
    <span className="mp-index-pcr-spark"><Sparkline points={trend.points.map(({ timestamp, value }) => ({
      timestamp: new Date(timestamp).toISOString(), value,
    }))} /></span>
  </span>;
  const partialChain = quoted > 0 && quoted < expected
    && <span className="mp-index-warning">Partial chain · {quoted} / {expected} contracts quoted</span>;
  const staleSnapshot = status !== 'Stale' && snapshotStatus === 'Stale';
  if (dashboard) return <>
    {(trendMetric || partialChain || resource.failed || staleSnapshot) && <div className="mp-option-notices">
      {trendMetric}{partialChain}
      {staleSnapshot && <span className="mp-index-warning">Snapshot stale</span>}
      {resource.failed && <button type="button" onClick={resource.retry}>Retry</button>}
    </div>}
    {table}
  </>;

  return <>
    <div className="mp-index-pcr">
      {stock && <span>Spot <strong>{price(spot)}</strong></span>}
      <span>OI PCR <strong>{pcr.ratio == null ? 'Unavailable' : price(pcr.ratio)}</strong>
        {pcr.status === 'PARTIAL' && <small className="mp-index-warning"> Partial</small>}</span>
      {!preview && <>
        <span>Call OI <strong>{quantity(pcr.callTotal)}</strong></span>
        <span>Put OI <strong>{quantity(pcr.putTotal)}</strong></span>
        <span>{coverage.callsWithOi + coverage.putsWithOi} / {expected} contracts with OI</span>
      </>}
      {trendMetric}
    </div>
    <div className="mp-index-source">
      <span className={`mp-options-status${status === 'Stale' ? ' mp-index-warning' : ''}`}>
        {freshness} {status}
      </span>
      <span>Fetched <IndexTime timestamp={fetchedAt} /></span>
      {status === 'Reconnecting' && snapshotStatus === 'Stale' && <span className="mp-index-warning">Snapshot stale</span>}
      {!preview && <span>Provider as of <IndexTime timestamp={asOf} /></span>}
      {partialChain}
    </div>
    {!summary && (tableMessage ? <IndexMessage>{tableMessage}</IndexMessage> : <>
      {!preview && <div className="mp-index-toolbar">
        <label>Strike window <Dropdown value={atm === -1 ? 'all' : strikeWindow} disabled={atm === -1}
          onChange={(event) => setStrikeWindow(event.target.value)}>
          <option value="all">All strikes</option><option value="5">ATM ±5</option><option value="10">ATM ±10</option>
        </Dropdown></label>
        <button type="button" disabled={atm === -1} onClick={() => {
          const row = atmRow.current;
          const scroller = scrollArea.current;
          if (!row || !scroller) return;
          row.focus({ preventScroll: true });
          centerAtmRow(scroller, row);
        }}>Jump to ATM</button>
        {hasGreeks && <label><input type="checkbox" checked={greeks} onChange={(event) => setGreeks(event.target.checked)} /> IV and Greeks</label>}
      </div>}
      {table}
    </>)}
  </>;
}

export function OptionsPanel({ id, now, preview = false, dashboard = false, stock = false, market, requestedExpiry, onExpiry,
  children, session, instrumentLabel, available = true, overview, onOptionChart }: {
  id: string; now: number; preview?: boolean; dashboard?: boolean;
  market?: { quotesLoaded: boolean; providerDisabled: boolean };
  stock?: boolean; requestedExpiry?: string | null; onExpiry?: (expiry: string, replace?: boolean) => void; children?: ReactNode;
  session?: string | null;
  instrumentLabel?: string;
  available?: boolean;
  overview?: RefObject<HTMLDivElement | null>;
  onOptionChart?: OpenOptionChart;
}) {
  const compact = preview || dashboard;
  const [enabled, setEnabled] = useState(!preview || dashboard || stock);
  const [selection, setSelection] = useState('');
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const scrollId = useId();
  const waitingForProvider = available && market?.quotesLoaded === false;
  const expiryPath = available && enabled && !waitingForProvider && !market?.providerDisabled
    ? derivativePath(id, stock, 'expiries') : null;
  const detailExpiries = useUpstoxResource(dashboard ? null : expiryPath, parseExpiries, OPTIONS_POLL_MS);
  const dashboardExpiries = useMarketResource(dashboard ? expiryPath : null, loadDashboardExpiries, OPTIONS_POLL_MS);
  const expiries = dashboard ? dashboardExpiries : detailExpiries;
  const candidate = onExpiry ? requestedExpiry ?? '' : selection;
  const selected = expiries.value?.includes(candidate) ? candidate : expiries.value?.[0];
  const resource = useUpstoxResource(selected ? derivativePath(id, stock, `chain?expiry=${selected}`) : null,
    parseChain, OPTIONS_POLL_MS);
  const snapshot = resource.value?.expiry === selected ? resource.value : undefined;
  const quotes = useOptionChainQuotes(snapshot, !stock ? id : undefined, selected, now, resource.failed);
  const { chain } = quotes;
  const latestUpdate = Math.max(quotes.latestTrade ?? 0, quotes.latestOiTime ?? 0) || null;
  const freshness = <QuoteFreshness label="Option chain" source="Upstox" status={quotes.status}
    timestamp={latestUpdate ?? chain?.asOf ?? (dashboard ? chain?.fetchedAt : null)}
    details={quotes.status === 'Live' ? 'Last traded prices and open interest use live updates when available. Greeks use snapshots.'
      : chain ? 'Fetched time records the last successful snapshot.' : undefined} />;
  const chainAsOf = chain?.asOf;
  const pivotSession = !stock && id === 'nifty-50' && selected ? chainAsOf == null ? session : istDate.format(chainAsOf) : null;
  const pivotHistory = usePivotHistory(id, pivotSession, 'Daily');
  const [calculatePivots] = useState(createPivotCalculator);
  const pivots = useMemo(() => {
    if (!pivotHistory.value) return;
    const [set] = calculatePivots(pivotHistory.value.periods, 1);
    return set && set.date === pivotSession ? set.values : undefined;
  }, [calculatePivots, pivotHistory.value, pivotSession]);
  useEffect(() => {
    if (!selected) return;
    if (onExpiry && selected !== requestedExpiry) onExpiry(selected, true);
    else if (!onExpiry && dashboard) setSelection(selected);
  }, [selected, requestedExpiry, onExpiry, dashboard]);

  if (dashboard && (!available || expiries.value?.length === 0)) return null;

  const expiryLoading = waitingForProvider || expiries.loading;
  const expiryControl = selected ? <label>Expiry <Dropdown value={selected} onChange={(event) => {
    if (onExpiry) onExpiry(event.target.value);
    else setSelection(event.target.value);
  }}>{expiries.value?.map((expiry) => <option key={expiry} value={expiry}>{sessionDateLabel(expiry)}</option>)}</Dropdown></label>
    : dashboard && expiryLoading && <span className="mp-options-expiry">Expiry <Skeleton width="9ch" /></span>;
  const expandable = dashboard && id === 'nifty-50';
  const expanded = expandable && optionsExpanded;
  const ExpandIcon = expanded ? ArrowsIn : ArrowsOut;
  const expandLabel = expanded ? 'Collapse options chain' : 'Expand options chain';
  const expiryMessage = market?.providerDisabled ? 'Upstox options are disabled in Trading.'
    : expiries.failed ? 'Option expiries unavailable from Upstox.' : 'Upstox returned no active expiries.';
  const loading = expiryLoading || resource.loading;
  const title = id === 'nifty-50' ? 'NIFTY 50' : instrumentLabel;
  return <IndexPanel title={dashboard ? `${title} options chain` : stock && preview ? 'F&O snapshot' : 'Options chain'}
    titleAccessory={dashboard && (loading && !chain ? <Skeleton width="16px" /> : freshness)}
    href={preview && !dashboard ? derivativeLink(id, stock, 'options', selected ? { expiry: selected } : undefined) : undefined}
    linkLabel="View full chain"
    className={dashboard ? `mp-dashboard-options${expanded ? ' mp-dashboard-options--expanded' : ''}` : undefined}
    controls={<>{expiryControl}{expandable && <button type="button" className="mp-nifty-control mp-nifty-fit"
      aria-expanded={expanded} aria-controls={scrollId} aria-label={expandLabel} title={expandLabel}
      onClick={() => setOptionsExpanded((value) => !value)}><ExpandIcon size={16} aria-hidden="true" /></button>}</>}
    busy={dashboard && loading}>
    {dashboard ? <OptionChainRows {...{ id, stock, dashboard, expiryLoading, expiryMessage, snapshot,
        resource, quotes, freshness, pivots, expanded, scrollId }} overview={expandable ? overview : undefined}
        onOptionChart={id === 'nifty-50' && !stock ? onOptionChart : undefined}
      preview summary={false} expiry={selected} retryExpiry={expiries.failed ? expiries.retry : undefined} />
      : market?.providerDisabled ? <IndexMessage>{expiryMessage}</IndexMessage>
      : !enabled ? <div className="mp-index-toolbar"><button type="button" onClick={() => setEnabled(true)}>Load chain preview</button></div>
      : selected ? <OptionChainRows key={selected} {...{ id, stock, dashboard, pivots, resource, quotes, freshness }}
        preview={compact} summary={stock && preview} expiry={selected} />
      : <IndexMessage>{waitingForProvider || expiries.loading ? 'Loading expiries…' : expiryMessage}</IndexMessage>}
    {children}
  </IndexPanel>;
}

function snapshotStatus(timestamp: number | null, now: number, spot?: UpstoxQuote): QuoteStatus {
  if (timestamp === null) return 'Unavailable';
  if (spot?.marketState === 'CLOSED' && spot.session === istDate.format(timestamp)) return 'Market closed';
  return isFreshQuote(timestamp, now, 90_000) ? 'Snapshot' : 'Stale';
}

export function FuturesPanel({ id, title, futures, loading, spot, now, preview = false, stock = false }: {
  id: string; title: string; futures: FutureQuote[]; loading: boolean; spot?: UpstoxQuote; now: number; preview?: boolean; stock?: boolean;
}) {
  return <IndexPanel title={title} href={preview ? derivativeLink(id, stock, 'futures') : undefined} linkLabel="All contracts">
    {futures.length === 0 ? <IndexMessage>{loading ? 'Loading futures…' : 'Futures unavailable from Upstox.'}</IndexMessage>
      : <div className="mp-index-table-scroll" role="region" aria-label="Futures contracts" tabIndex={0}>
        <table className="mp-index-table">
          <thead><tr><th>Contract</th><th>LTP</th>{!preview && <th>Open interest</th>}<th>Basis</th></tr></thead>
          <tbody>{futures.slice(0, preview ? 2 : undefined).map((future) => {
            const basis = futureBasis(future, spot, now);
            return <tr key={future.key}><th scope="row">
              <MarketLink href={derivativeLink(id, stock, 'futures', { contract: future.key })}>{future.label}</MarketLink>
              <small>{sessionDateLabel(future.expiry)}</small>
            </th><td>{price(future.ltp)} <QuoteFreshness label={future.label} source="Upstox"
              status={snapshotStatus(future.timestamp, now, spot)} timestamp={future.timestamp} session={future.session} />
              {future.changePercent != null && <small><ChangeIndicator percent={future.changePercent} amount={future.change ?? undefined} arrows={false} /></small>}
              {!preview && future.timestamp != null && <small><IndexTime timestamp={future.timestamp} /></small>}
            </td>{!preview && <td>{quantity(future.oi)}</td>}
              <td className={basis == null ? undefined : basis < 0 ? 'mp-down' : 'mp-up'}>
                {basis == null ? '—' : formatSigned(basis, 2)}
              </td></tr>;
          })}</tbody>
        </table>
      </div>}
    {!preview && <p className="mp-index-source">Basis uses spot and futures prices from the same session within 90 seconds of each other.</p>}
  </IndexPanel>;
}

export function DepthPanel({ id, futures, requested, expiry, onSelect, preview = false, now, spot, stock = false }: {
  id: string; futures: FutureQuote[]; requested?: string | null; expiry?: string | null;
  onSelect?: (contract: string) => void; preview?: boolean; now: number; spot?: UpstoxQuote; stock?: boolean;
}) {
  const [selection, setSelection] = useState('');
  const option = requested && /^NSE_FO\|\d+$/.test(requested) && expiry && /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? requested : null;
  const future = futures.find(({ key }) => key === (onSelect ? requested : selection));
  const selected = option ?? future?.key ?? (!preview ? futures[0]?.key : undefined);
  const path = selected && derivativePath(id, stock,
    `${stock ? 'contract-depth' : 'depth'}?contract=${encodeURIComponent(selected)}${option ? `&expiry=${expiry}` : ''}`);
  const { value, loading } = useUpstoxResource(path ?? null, parseDepth, 15_000);
  const depth = value?.key === selected && (!option || value?.expiry === expiry) ? value : undefined;
  const status = depth?.timestamp && spot?.marketState === 'CLOSED' ? 'Market closed'
    : snapshotStatus(depth?.timestamp ?? null, now, spot);
  const controls = (futures.length > 0 || option) && <label>Contract <Dropdown value={selected ?? ''} onChange={(event) => {
    setSelection(event.target.value);
    onSelect?.(event.target.value);
  }}>
    {!selected && <option value="">Select a future</option>}
    {option && <option value={option}>{depth?.label ?? 'Selected option'}</option>}
    {futures.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
  </Dropdown></label>;

  let content: ReactNode;
  if (!selected) content = <IndexMessage>{futures.length ? 'Select a derivative to view its order book.' : 'Derivative depth unavailable.'}</IndexMessage>;
  else if (!depth || (!depth.bids.length && !depth.asks.length)) {
    content = <IndexMessage>{loading ? 'Loading market depth…' : 'No bid or ask depth available for this contract.'}</IndexMessage>;
  } else {
    const count = Math.max(depth.bids.length, depth.asks.length);
    content = <>
      <div className="mp-index-source"><QuoteFreshness label={depth.label + ' depth'} source="Upstox" status={status}
        timestamp={depth.timestamp} /><span>{status} · Upstox response as of <IndexTime timestamp={depth.timestamp} /></span></div>
      <div className="mp-index-table-scroll" role="region" aria-label={`${depth.label} order book`} tabIndex={0}>
        <table className="mp-index-table"><thead><tr><th>Bid qty</th><th>Bid price</th><th>Ask price</th><th>Ask qty</th></tr></thead>
          <tbody>{Array.from({ length: count }, (_, index) => <tr key={index}>
            <td className="mp-up">{quantity(depth.bids[index]?.quantity)}</td><td className="mp-up">{price(depth.bids[index]?.price)}</td>
            <td className="mp-down">{price(depth.asks[index]?.price)}</td><td className="mp-down">{quantity(depth.asks[index]?.quantity)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>;
  }
  return <IndexPanel title={depth ? `Market depth · ${depth.label}` : 'Market depth'} controls={controls}
    href={preview ? derivativeLink(id, stock, 'futures', selected ? { contract: selected } : undefined) : undefined} linkLabel="View depth">
    {content}
  </IndexPanel>;
}
