import { CaretDown, Check, MagnifyingGlass, X } from '@phosphor-icons/react';
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { searchUsCharts, type ChartSearch } from '@/features/market-pulse/chartCatalog';
import { cryptoSearchName } from '@/features/market-pulse/cryptoDataService';
import { indexSearchAliases } from '@/features/market-pulse/indicesMarkets';
import { useSearchSource } from '@/features/market-pulse/marketSearchData';
import type { OverviewInstrument } from '@/features/market-pulse/overviewChartData';

function details(item: OverviewInstrument) {
  switch (item.kind) {
    case 'nifty': return ['Index', 'NSE'];
    case 'global-snapshot': return ['Index', 'Yahoo Finance'];
    case 'index': return ['Index', item.exchange];
    case 'equity': return [item.listing?.etf ? 'ETF' : 'Stock', item.listing?.exchange ?? 'NSE',
      item.listing?.name ?? ('name' in item.row ? item.row.name : '')];
    case 'us-stock': {
      const asset = item.usAsset;
      const etf = asset?.instrumentType === 'ETF' || /\bETF\b/i.test(asset?.name ?? '');
      return [etf ? 'ETF' : 'Stock', asset?.exchange || 'US', asset?.name !== item.label && asset?.name];
    }
    case 'crypto': return ['Crypto', 'CoinGecko'];
    case 'spot': return ['Crypto', 'CoinDCX'];
    case 'delta': return ['Derivative', 'Delta India'];
    case 'forex': return ['Forex', item.pair.source];
    case 'usd-inr': return ['Forex', 'Upstox'];
    case 'demo': return ['Forex', 'Demo'];
    case 'mcx': return ['Commodity', 'MCX', item.contract.symbol];
    case 'metal': return ['Commodity', 'MCX'];
    case 'wti': case 'brent': return ['Commodity', item.unit];
    case 'treasury': return ['US Treasury'];
    case 'nifty-option': return ['Option', 'NSE'];
  }
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const batch = 50;

function results(items: OverviewInstrument[], query: string, current?: OverviewInstrument) {
  const text = normalize(query);
  const terms = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  const matches = [];
  for (const item of items) {
    const description = details(item).filter(Boolean).join(' · ');
    const label = normalize(item.label);
    const aliases = item.kind === 'index' || item.kind === 'nifty' ? indexSearchAliases[item.id] ?? []
      : item.kind === 'crypto' ? [cryptoSearchName(item.asset)]
      : item.kind === 'spot' ? [cryptoSearchName(item.market.asset)] : [];
    const fields = [label, item.selectorLabel ?? '', description, item.id, ...aliases].map(normalize);
    if (query.trim() && (!terms.length || !terms.every(term => fields.some(field => field.includes(term))))) continue;
    const rank = !text ? Number(current?.id !== item.id) : label === text ? 0 : label.startsWith(text) ? 1
      : fields.includes(text) ? 2 : fields.some(field => field.startsWith(text)) ? 3 : 4;
    matches.push({ item, description, rank });
  }
  return matches.sort((a, b) => a.rank - b.rank);
}

type Props = {
  instruments: OverviewInstrument[];
  instrument?: OverviewInstrument;
  select: (instrument: OverviewInstrument) => void;
  search?: ChartSearch;
};

export function InstrumentPicker({ emptyLabel, ref, ...props }: Props & { emptyLabel?: string; ref?: Ref<HTMLButtonElement> }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => trigger.current!);
  const [open, setOpen] = useState(false);
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);
  const label = props.instrument?.selectorLabel ?? props.instrument?.label ?? 'Select instrument';
  return <div className="mp-instrument-picker" ref={root} onKeyDown={event => {
    if (open && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(); }
  }}>
    <button type="button" ref={trigger} value={props.instrument?.id ?? ''} title={label} aria-description={label}
      className="mp-nifty-control mp-chart-instrument" aria-label={emptyLabel ?? 'Chart instrument'}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { if (!open) props.search?.open(); setOpen(!open); }}>
      <span>{label}</span><CaretDown aria-hidden="true" />
    </button>
    {open && <InstrumentSearch {...props} id={id} close={close} />}
  </div>;
}

function InstrumentSearch({ id, instrument, instruments, select, search, close }: Props & { id: string; close: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string>();
  const [limit, setLimit] = useState(batch);
  const us = useSearchSource(search && query.trim() ? query.trim() : null, searchUsCharts, 250);
  const matches = useMemo(() => {
    const choices = new Map(instruments.map(item => [item.id, item]));
    if (instrument) choices.set(instrument.id, instrument);
    for (const item of us.value ?? []) choices.set(item.id, item);
    return results([...choices.values()], query, instrument);
  }, [instruments, instrument, query, us.value]);
  const active = Math.max(0, matches.findIndex(({ item }) => item.id === highlight));
  const loading = search?.loading || us.loading;
  const choose = (item: OverviewInstrument) => {
    close();
    search?.remember(item);
    select(item);
  };

  useLayoutEffect(() => {
    const dialog = panel.current!;
    const anchor = dialog.parentElement!;
    const position = () => {
      const box = anchor.getBoundingClientRect();
      const above = window.innerHeight - box.bottom < 320 && box.top > window.innerHeight - box.bottom;
      dialog.style.left = Math.max(8 - box.left, Math.min(0, window.innerWidth - box.left - dialog.offsetWidth - 8)) + 'px';
      dialog.style.maxHeight = Math.max(140, (above ? box.top : window.innerHeight - box.bottom) - 16) + 'px';
      dialog.style.top = above ? 'auto' : 'calc(100% + 6px)';
      dialog.style.bottom = above ? 'calc(100% + 6px)' : 'auto';
    };
    position();
    input.current?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, []);
  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active, query]);

  return <div className="mp-indicator-popover mp-instrument-popover" id={id} ref={panel} role="dialog" aria-labelledby={id + '-title'}>
    <div className="mp-indicator-heading">
      <strong id={id + '-title'}>Instruments</strong>
      <button type="button" aria-label="Close instruments" onClick={close}><X aria-hidden="true" /></button>
    </div>
    <label className="mp-indicator-search">
      <MagnifyingGlass aria-hidden="true" />
      <input ref={input} aria-label="Search instruments" placeholder="Search by symbol, name or type" role="combobox"
        aria-autocomplete="list" aria-expanded="true" aria-controls={id + '-results'} autoComplete="off" maxLength={64}
        aria-activedescendant={matches.length ? id + '-' + active : undefined}
        value={query} onChange={event => {
          setQuery(event.target.value); setHighlight(undefined); setLimit(batch);
          if (list.current) list.current.scrollTop = 0;
        }} onKeyDown={event => {
          if (!matches.length || event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault(); choose(matches[active].item);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = event.key === 'ArrowDown' ? Math.min(matches.length - 1, active + 1) : Math.max(0, active - 1);
            if (next >= limit) setLimit(limit + batch);
            setHighlight(matches[next].item.id);
          }
        }} />
    </label>
    <div ref={list} id={id + '-results'} role="listbox" aria-label="Available instruments" onScroll={event => {
      const el = event.currentTarget;
      if (limit < matches.length && el.scrollHeight - el.scrollTop - el.clientHeight < 100) setLimit(limit + batch);
    }}>
      {matches.slice(0, limit).map(({ item, description }, index) => <div key={item.id} id={id + '-' + index}
        className="mp-indicator-option" role="option" aria-selected={index === active}
        onPointerMove={() => setHighlight(item.id)} onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
        <span>{item.kind === 'us-stock' || item.kind === 'equity' ? item.label : item.selectorLabel ?? item.label}{' '}
          <small>{description}</small></span>
        {instrument?.id === item.id && <Check className="mp-indicator-applied" aria-label="Current instrument" />}
      </div>)}
    </div>
    {!matches.length && <p className="mp-indicator-empty" role="status">{loading ? 'Searching instruments…'
      : search?.failed || us.failed ? 'No matches in the available markets. Some data could not load.' : 'No matching instruments.'}</p>}
  </div>;
}
