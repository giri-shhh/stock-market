import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { FundNavChart } from './FundNavChart';
import { FundHoldingsPanel } from './FundHoldingsPanel';
import type { HoldingUrl } from './holdingLinks';
import { FundMark } from './FundMark';
import { dateLabel, navLabel, navWindow, percentLabel, ranges, tone, unavailable, type NavPeriod } from './fundFormat';
import { useFundResource, type FundDetail } from './mutualFundApi';

function Skeleton() {
  return <div className="mp-skeleton mf-placeholder" aria-hidden="true" />;
}

function Facts({ detail }: { detail: FundDetail }) {
  const { fund, facts } = detail;
  const aum = facts?.averageAumCrore == null ? unavailable : `${navLabel(facts.averageAumCrore)} Cr`;
  return <dl className="mf-facts">
    {([
      ['AMFI code', fund.schemeCode], ['ISIN', fund.isin ?? fund.reinvestIsin],
      ['Fund house', fund.fundHouse], ['Category', fund.category], ['Subcategory', fund.subcategory],
      ['Fund structure', facts?.structure], ['Launch date', dateLabel(facts?.launchDate)],
      ['Average AUM', aum], ['Reporting period', facts?.aumPeriod ?? dateLabel(facts?.aumPeriodEnd)],
    ] satisfies [string, ReactNode][]).map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{value ?? unavailable}</dd>
    </div>)}
  </dl>;
}

function Risk({ detail }: { detail: FundDetail }) {
  const { performance: { risk }, peers } = detail;
  return <>
    <table className="mf-risk-table">
      <thead><tr><th scope="col">Metric</th><th scope="col">Fund</th><th scope="col">Category median</th></tr></thead>
      <tbody>
        <tr><th scope="row">Annualized volatility</th>
          <td>{percentLabel(risk?.volatility, false)}</td><td>{percentLabel(peers.volatility, false)}</td></tr>
        <tr><th scope="row">Maximum drawdown</th>
          <td>{percentLabel(risk?.maxDrawdown, false)}</td><td>{percentLabel(peers.maxDrawdown, false)}</td></tr>
      </tbody>
    </table>
    <p className="mf-peer-count">{peers.count} comparable {peers.count === 1 ? 'scheme' : 'schemes'}
      {peers.volatility === null && ' · 5 needed for median'}</p>
  </>;
}

function NavRange({ detail }: { detail: FundDetail }) {
  const range = detail.performance.range;
  const current = detail.fund.nav;
  if (!range || current === null) return <p className="mf-message">{unavailable}</p>;
  const { low, high } = range;
  const position = high === low ? 50 : Math.max(0, Math.min(100, (current - low) / (high - low) * 100));
  return <div className="mf-range" style={{ '--mf-range-position': `${position}%` } as React.CSSProperties}
    aria-label={`52-week NAV range from ${navLabel(low)} to ${navLabel(high)}, latest ${navLabel(current)}`}>
    <div className="mf-range-track"><span /><i /><strong>{navLabel(current)}</strong></div>
    <div className="mf-range-labels"><span>{navLabel(low)}</span><span>{navLabel(high)}</span></div>
  </div>;
}

function Performance({ detail }: { detail: FundDetail }) {
  const { performance: { oneYear, threeYear, fiveYear }, fund } = detail;
  const idcw = fund.option === 'IDCW';
  return <dl className="mf-performance">
    {([
      [idcw ? '1Y NAV change' : '1Y return', oneYear],
      [idcw ? '3Y NAV change' : '3Y CAGR', threeYear],
      [idcw ? '5Y NAV change' : '5Y CAGR', fiveYear],
    ] as const).map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd className={tone(value)}>{percentLabel(value)}</dd>
    </div>)}
  </dl>;
}

export function FundDetailPanel({ code, pending, holdingUrl }: {
  code: number | null; pending: boolean; holdingUrl: HoldingUrl;
}) {
  const resource = useFundResource<FundDetail>(code === null ? null : `/${code}`);
  const detail = resource.value;
  const [period, setPeriod] = useState<NavPeriod>('1Y');
  const points = useMemo(() => navWindow(detail?.history ?? [], period), [detail, period]);
  const loading = !detail && !resource.status && (code !== null || pending);

  if (!loading && !detail) {
    return <section className="mp-panel mf-detail-empty" aria-label="Fund detail">
      <p role={resource.status ? 'status' : undefined}>{resource.status === 404 ? 'Scheme not found.'
        : resource.status ? 'Fund details are temporarily unavailable.' : 'Choose a scheme to view its NAV history.'}</p>
      {resource.status && resource.status !== 404 ? <button type="button" className="mf-control" onClick={resource.retry}>Retry</button> : null}
    </section>;
  }

  return <section className="mf-detail" id="fund-detail" aria-label="Fund detail" aria-busy={loading}>
    <header className="mp-panel mf-detail-header">
      {detail ? <>
        <div className="mf-identity">
          <FundMark house={detail.fund.fundHouse} />
          <div><h2>{detail.fund.name}</h2><p>{[detail.fund.plan, detail.fund.option].filter(Boolean).join(' · ')}</p></div>
        </div>
        <div className="mf-quote">
          <div><strong>{navLabel(detail.fund.nav)}</strong>
            {detail.fund.dayChange !== null && <span className={`mf-day-change ${tone(detail.fund.dayChange)}`}>
              {percentLabel(detail.fund.dayChange)} <small>1D</small>
            </span>}
          </div>
          <p>{detail.fund.navDate ? <>NAV as of <time dateTime={detail.fund.navDate}>{dateLabel(detail.fund.navDate)}</time></>
            : 'NAV unavailable'}{detail.cached && ' · Cached'}</p>
        </div>
      </> : <><span className="mp-skeleton mf-placeholder-title" /><span className="mp-skeleton mf-placeholder-quote" /></>}
    </header>

    <div className="mf-detail-top">
      <section className="mp-panel mf-chart" aria-label="NAV history">
        <div className="mf-panel-heading">
          <h3>NAV history</h3>
          <div className="mp-ranges mf-chart-ranges" role="group" aria-label="NAV chart range">
            {(Object.keys(ranges) as NavPeriod[]).map((range) => <button key={range} type="button" disabled={loading}
              aria-pressed={range === period} onClick={() => setPeriod(range)}>{range}</button>)}
          </div>
        </div>
        {loading ? <Skeleton /> : points.length ? <FundNavChart key={period} points={points} />
          : <p className="mf-message">No published NAVs in this range.</p>}
      </section>
      <section className="mp-panel mf-facts-card">
        <div className="mf-panel-heading"><h3>Fund facts</h3></div>
        {detail ? <Facts detail={detail} /> : <Skeleton />}
      </section>
    </div>

    <div className="mf-detail-bottom">
      <section className="mp-panel mf-performance-card" aria-label="Performance">
        {detail ? <Performance detail={detail} /> : <Skeleton />}
      </section>
      <section className="mp-panel mf-range-card">
        <div className="mf-panel-heading"><h3>52-week NAV range</h3></div>
        {detail ? <NavRange detail={detail} /> : <Skeleton />}
      </section>
    </div>

    <div className="mf-detail-bottom mf-research">
      {detail ? <FundHoldingsPanel fund={detail.fund} holdingUrl={holdingUrl} />
        : <section className="mp-panel mf-holdings"><Skeleton /></section>}
      <section className="mp-panel mf-risk">
        <div className="mf-panel-heading"><h3>Risk &amp; peers (1Y)</h3></div>
        {detail ? <Risk detail={detail} /> : <Skeleton />}
      </section>
    </div>
  </section>;
}
