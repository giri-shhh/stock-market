import { ArrowsOutSimple, MagnifyingGlass, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { dateLabel, percentLabel, unavailable } from './fundFormat';
import type { HoldingUrl } from './holdingLinks';
import { useFundResource, type Fund, type FundHolding, type FundHoldings } from './mutualFundApi';

interface Portfolio extends FundHoldings {
  items: (FundHolding & { href?: string })[];
}

function HoldingsTable({ items }: Pick<Portfolio, 'items'>) {
  const largest = Math.max(1, ...items.map(({ weight }) => Math.abs(weight)));
  return <div className="mf-holdings-scroll" tabIndex={0} role="region" aria-label="Portfolio holdings">
    <table className="mf-holdings-table">
      <thead><tr>
        <th scope="col">Security</th><th scope="col">Instrument</th><th scope="col">Sector</th><th scope="col">Weight</th>
      </tr></thead>
      <tbody>{items.map(({ name, instrument, sector, weight, href }, index) =>
        <tr key={index}>
          <th scope="row">
            {href ? <MarketLink href={href}>{name}</MarketLink> : name}
            <small>{[instrument, sector].filter(Boolean).join(' · ')}</small>
          </th>
          <td>{instrument ?? unavailable}</td><td>{sector ?? unavailable}</td>
          <td><div className="mf-weight">
            <span aria-hidden="true"><i style={{ width: Math.abs(weight) / largest * 100 + '%' }} /></span>
            {percentLabel(weight, false)}
          </div></td>
        </tr>)}</tbody>
    </table>
    {!items.length && <p className="mf-message" role="status">No matching holdings.</p>}
  </div>;
}

function HoldingsSource({ value, fund }: { value: FundHoldings; fund: Fund }) {
  return <span className="mf-holdings-source">
    <time dateTime={value.asOf}>{dateLabel(value.asOf)}</time> ·{' '}
    <a href={`https://groww.in/mutual-funds/${value.sourceId}`} target="_blank" rel="noreferrer">Groww</a>
    {value.sourceSchemeCode !== fund.schemeCode && ' · Direct Growth'}
  </span>;
}

function HoldingsDialog({ value, fund, close }: { value: Portfolio; fund: Fund; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  useEffect(() => {
    const node = dialog.current!;
    if (node.showModal) node.showModal();
    else node.setAttribute('open', '');
    return () => node.close?.();
  }, []);

  return <dialog ref={dialog} className="mp-panel mf-holdings-dialog" aria-label="All holdings" onCancel={close}>
    <div className="mf-panel-heading">
      <h3>{fund.name}</h3>
      <button className="mf-control" type="button" aria-label="Close holdings" onClick={close}><X size={18} /></button>
    </div>
    <div className="mf-panel-heading">
      <label className="mf-search"><MagnifyingGlass size={17} aria-hidden="true" />
        <input type="search" aria-label="Search holdings" placeholder="Search security, instrument or sector"
          value={search} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <HoldingsSource value={value} fund={fund} />
    </div>
    <HoldingsTable key={query} items={value.items.filter(({ name, instrument, sector }) =>
      [name, instrument, sector].some((field) => field?.toLowerCase().includes(query)))} />
  </dialog>;
}

export function FundHoldingsPanel({ fund, holdingUrl }: { fund: Fund; holdingUrl: HoldingUrl }) {
  const { value: holdings, status, retry } = useFundResource<FundHoldings>(`/${fund.schemeCode}/holdings`);
  const value = holdings && { ...holdings, items: holdings.items.map(item => ({ ...item, href: holdingUrl(item) })) };
  const [expanded, setExpanded] = useState(false);
  return <section className="mp-panel mf-holdings" aria-label="Fund holdings" aria-busy={!value && !status}>
    <div className="mf-panel-heading">
      <h3>Holdings{value && ` (${value.items.length})`}</h3>
      {value && <HoldingsSource value={value} fund={fund} />}
      {!!value?.items.length && <button type="button" className="mf-control" aria-label="Expand holdings" title="Expand holdings"
        onClick={() => setExpanded(true)}><ArrowsOutSimple size={16} /></button>}
    </div>
    {status === 404 || value?.items.length === 0 ? <p className="mf-message">No holdings available for this scheme.</p>
      : status ? <p role="status" className="mf-message">Holdings are temporarily unavailable.{' '}
        <button type="button" className="mf-control" onClick={retry}>Retry</button></p>
      : !value ? <div className="mp-skeleton mf-placeholder" /> : <>
        <HoldingsTable items={value.items} />
        {expanded && <HoldingsDialog value={value} fund={fund} close={() => setExpanded(false)} />}
      </>}
  </section>;
}
