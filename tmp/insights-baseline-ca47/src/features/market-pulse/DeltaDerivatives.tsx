import { Dropdown } from '@/components/common/Dropdown';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PanelFeedback } from '@/components/market-pulse/Panel';
import { Skeleton } from '@/components/market-pulse/Skeleton';
import { deltaPricePrecision, type DeltaDataService, type DeltaProduct, type DeltaQuote, type DeltaSnapshot, useDeltaFeed } from './deltaDataService';
import { useMarketResource } from './indexDataService';
import { centerAtmRow, OptionTable } from './IndexDerivatives';
import { IndexPanel, price, quantity } from './IndexPanels';
import { formatClockWithSeconds, istDate, sessionDateLabel } from './marketFormat';

export type DeltaTab = 'options' | 'futures';
const derivativeTabs = ['options', 'futures'] as const;
const columns = ['OI', 'Bid', 'Ask', 'Strike', 'Bid', 'Ask', 'OI'];
const futuresColumns = ['Contract', 'Expiry', 'Mark', 'Index', 'Basis', 'OI', '24h vol'];

function settlement(iso: string) {
  return `${sessionDateLabel(istDate.format(Date.parse(iso)))} · ${formatClockWithSeconds(iso)}`;
}

function useExpiryClock(nextSettlement?: number) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (nextSettlement === undefined) return;
    const delay = Math.min(2_147_483_647, Math.max(0, nextSettlement - Date.now()));
    const timer = setTimeout(() => setClock(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [clock, nextSettlement]);
  return Math.max(clock, Date.now());
}

export function DeltaDerivatives({ asset, service, preferred, onTab, contract, onContract }: {
  asset: string; service: DeltaDataService; preferred: DeltaTab; onTab: (tab: DeltaTab) => void;
  contract: DeltaProduct | null; onContract: (product: DeltaProduct | null) => void;
}) {
  const catalog = useMarketResource(asset, service.catalog, 45_000);
  const [requestedExpiry, setExpiry] = useState<string>();
  const panelId = useId();
  const nextSettlement = catalog.value?.expiries.map(Date.parse).find((time) => time > Date.now());
  const clock = useExpiryClock(nextSettlement);
  const expiries = catalog.value?.expiries.filter((time) => Date.parse(time) > clock) ?? [];
  const expiry = expiries.find((time) => time === requestedExpiry) ?? expiries[0];
  const tabs = derivativeTabs.filter((choice) => choice === 'options' ? Boolean(expiry) : catalog.value?.futures);
  const tab = tabs.includes(preferred) ? preferred : tabs[0];
  const feed = useDeltaFeed(service, tab === 'options' ? { kind: tab, underlying: asset, expiry }
    : tab === 'futures' ? { kind: tab, underlying: asset } : null);
  const loading = catalog.loading || Boolean(tab && feed.status === 'loading');
  const failed = (catalog.failed && !catalog.value) || feed.status === 'error';
  const stale = catalog.failed || catalog.value?.stale || feed.status === 'stale';
  const updated = tab && feed.data ? feed.data.updatedAt : catalog.value?.updatedAt;
  const retry = () => { catalog.retry(); if (tab) feed.retry(); };
  const options = tab === 'options';
  const reference = options ? referenceQuote(feed.data) : null;

  if (catalog.value && !tab && !failed) return null;

  return <IndexPanel title={`${asset} Derivatives · Delta India`} className="mp-dashboard-options mp-delta-derivatives"
    busy={loading} controls={contract && <button type="button" onClick={() => onContract(null)}>Back to spot</button>}>
    <div className="mp-delta-toolbar">
      {tabs.length > 0 && <div role="tablist" aria-label="Delta derivatives" className="mp-delta-tabs"
        onKeyDown={(event) => {
          if (tabs.length < 2 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[1] : tabs.find((choice) => choice !== tab)!;
          onTab(next);
          document.getElementById(`${panelId}-${next}`)?.focus();
        }}>
        {tabs.map((choice) => <button type="button" role="tab" key={choice} id={`${panelId}-${choice}`}
          aria-controls={panelId} aria-selected={tab === choice} tabIndex={tab === choice ? 0 : -1} onClick={() => onTab(choice)}>
          {choice === 'options' ? 'Options' : 'Futures'}</button>)}
      </div>}
      {options && <>
        <label>Expiry <Dropdown className="mp-nifty-control" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
          {expiries.map((time) => <option key={time} value={time}>{settlement(time)}</option>)}
        </Dropdown></label>
        <span className="mp-delta-reference">Index <strong>{price(reference?.value)} {reference?.currency}</strong></span>
      </>}
      {stale && !failed && <div className="mp-delta-stale"><PanelFeedback retry={retry}>
        Stale data{updated && <> · Updated <time dateTime={updated}>{settlement(updated)}</time></>}
      </PanelFeedback></div>}
    </div>
    <div className="mp-delta-content" id={panelId} role={tab ? 'tabpanel' : undefined} aria-labelledby={tab && `${panelId}-${tab}`}>
      {loading ? <DeltaSkeleton options={tab !== 'futures'} />
        : failed ? <PanelFeedback retry={retry}>Delta India market data unavailable.</PanelFeedback>
        : !tab || feed.status === 'empty' ? <PanelFeedback>No active {tab ?? 'derivative'} contracts for {asset}.</PanelFeedback>
        : options ? <DeltaOptions key={expiry} data={feed.data} index={reference?.value} />
        : <DeltaFutures data={feed.data} selected={contract?.id} onSelect={onContract} />}
    </div>
  </IndexPanel>;
}

function referenceQuote(data?: DeltaSnapshot) {
  const reference = data?.quotes.reduce<DeltaQuote | undefined>((latest, quote) => {
    if (quote.prices?.index == null) return latest;
    return !latest || (quote.prices.timestampMicros ?? 0) > (latest.prices?.timestampMicros ?? 0) ? quote : latest;
  }, undefined);
  const product = data?.products.find(({ id }) => id === reference?.productId);
  return reference ? { value: reference.prices?.index, currency: product?.quoteCurrency } : null;
}

type Leg = { product: DeltaProduct; quote?: DeltaQuote };
type Strike = { strike: number; call?: Leg; put?: Leg };

function DeltaOptions({ data, index }: { data?: DeltaSnapshot; index?: number | null }) {
  const scroll = useRef<HTMLDivElement>(null);
  const atmRow = useRef<HTMLTableRowElement>(null);
  const positioned = useRef(false);
  const [detail, setDetail] = useState<number | null>(null);
  const strikes = useMemo(() => {
    const rows = new Map<number, Strike>();
    const quotes = new Map(data?.quotes.map((quote) => [quote.productId, quote]));
    for (const product of data?.products ?? []) {
      if (product.strike == null) continue;
      const row = rows.get(product.strike) ?? { strike: product.strike };
      row[product.type === 'call_options' ? 'call' : 'put'] = { product, quote: quotes.get(product.id) };
      rows.set(product.strike, row);
    }
    return [...rows.values()].sort((left, right) => left.strike - right.strike);
  }, [data]);
  const atm = index == null ? undefined : strikes.reduce<Strike | undefined>((best, row) =>
    !best || Math.abs(row.strike - index) < Math.abs(best.strike - index) ? row : best, undefined)?.strike;

  useLayoutEffect(() => {
    if (positioned.current || !scroll.current || !atmRow.current) return;
    centerAtmRow(scroll.current, atmRow.current);
    positioned.current = true;
  }, [atm]);

  return <OptionTable columns={columns} dashboard bidAsk scrollRef={scroll}>
    {strikes.map(({ strike, call, put }) => <Fragment key={strike}>
      <tr ref={strike === atm ? atmRow : undefined} className={strike === atm ? 'mp-index-atm' : undefined}>
        <td>{quantity(call?.quote?.prices?.oiContracts)}</td>
        <td>{price(call?.quote?.prices?.bid, deltaPricePrecision(call?.product.tickSize ?? null))}</td>
        <td>{price(call?.quote?.prices?.ask, deltaPricePrecision(call?.product.tickSize ?? null))}</td>
        <th scope="row" className="mp-option-strike-col"><button type="button" aria-expanded={detail === strike}
          aria-label={`Strike ${price(strike)} details${strike === atm ? ', nearest to index' : ''}`}
          onClick={() => setDetail(detail === strike ? null : strike)}>{price(strike)}</button></th>
        <td>{price(put?.quote?.prices?.bid, deltaPricePrecision(put?.product.tickSize ?? null))}</td>
        <td>{price(put?.quote?.prices?.ask, deltaPricePrecision(put?.product.tickSize ?? null))}</td>
        <td>{quantity(put?.quote?.prices?.oiContracts)}</td>
      </tr>
      {detail === strike && <tr className="mp-delta-detail"><td colSpan={7}>
        <div><LegDetail side="Call" leg={call} /><LegDetail side="Put" leg={put} /></div>
      </td></tr>}
    </Fragment>)}
  </OptionTable>;
}

function LegDetail({ side, leg }: { side: string; leg?: Leg }) {
  if (!leg) return <div><strong>{side}</strong> · No listed contract</div>;
  const { product, quote } = leg;
  const metrics = quote?.prices;
  const greeks = Object.entries(metrics?.greeks ?? {}).filter(([, value]) => value != null);
  return <div><strong>{side} · {product.symbol}</strong>
    {quote ? <dl>
      <dt>Mark</dt><dd>{price(metrics?.mark, deltaPricePrecision(product.tickSize))} {product.quoteCurrency}</dd>
      <dt>IV</dt><dd>{percent(metrics?.ivPercent)}</dd>
      <dt>Volume</dt><dd>{quantity(quote.volume?.contracts)} contracts</dd>
      {greeks.map(([name, value]) => <Fragment key={name}><dt>{name}</dt><dd>{price(value, 6)}</dd></Fragment>)}
    </dl> : <span> · Quote unavailable</span>}
  </div>;
}

function percent(value?: number | null, digits = 2) {
  return value == null ? '—' : `${price(value, digits)}%`;
}

function DeltaFutures({ data, selected, onSelect }: {
  data?: DeltaSnapshot; selected?: number; onSelect: (product: DeltaProduct) => void;
}) {
  const quotes = new Map(data?.quotes.map((quote) => [quote.productId, quote]));
  return <div className="mp-index-table-scroll mp-delta-futures-scroll" role="region" aria-label="Delta futures contracts" tabIndex={0}>
    <table className="mp-index-table">
      <thead><tr>{futuresColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{data?.products.map((product) => {
        const quote = quotes.get(product.id);
        const mark = quote?.prices?.mark;
        const index = quote?.prices?.index;
        const basis = mark != null && index != null && index > 0 ? 100 * (mark - index) / index : null;
        const funding = quote?.funding;
        const interval = funding?.intervalSeconds ?? product.fundingIntervalSeconds;
        const perpetual = product.type === 'perpetual_futures';
        const precision = deltaPricePrecision(product.tickSize);
        return <tr key={product.id} data-selected={selected === product.id || undefined} onClick={() => onSelect(product)}>
          <th scope="row"><button type="button" aria-pressed={selected === product.id} aria-label={`Chart ${product.symbol} on Delta India`}
            onClick={(event) => { event.stopPropagation(); onSelect(product); }}>{product.symbol}</button>
            {perpetual && funding?.percent != null && <small>Funding {percent(funding.percent, 4)}
              {interval && ` / ${interval % 3600 === 0 ? `${interval / 3600}h` : `${interval}s`}`}</small>}</th>
          <td>{perpetual ? 'Perpetual' : product.expiry ? settlement(product.expiry) : '—'}</td>
          <td>{price(mark, precision)}{mark != null && <small>{product.quoteCurrency}</small>}</td>
          <td>{price(index, precision)}{index != null && <small>{product.quoteCurrency}</small>}</td>
          <td>{percent(basis)}</td><td>{quantity(quote?.prices?.oiContracts)}<small>contracts</small></td>
          <td>{quantity(quote?.volume?.contracts)}<small>contracts</small></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function DeltaSkeleton({ options }: { options: boolean }) {
  const rows = Array.from({ length: 13 }, (_, index) => <tr key={index}>
    {(options ? columns : futuresColumns).map((_, column) => <td key={column}><Skeleton width="4ch" /></td>)}
  </tr>);
  return options ? <OptionTable columns={columns} dashboard bidAsk loading>{rows}</OptionTable>
    : <div className="mp-index-table-scroll" aria-hidden="true"><table className="mp-index-table"><tbody>{rows}</tbody></table></div>;
}
