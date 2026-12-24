import { CaretRight, ChartBar, Database, Flag, MagnifyingGlass, Stack, TrendUp } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { ThemeToggle } from '@/components/chrome/ThemeToggle';
import { IndianStockMark } from '@/components/common/SymbolMark';
import { applyTheme } from '@/lib/applyTheme';
import { underlyingLogoUrl } from '@/lib/underlyingLogos';
import { searchCategories, useMarketSearch, type SearchCategory, type SearchIndexCatalog, type SearchInstrument } from './marketSearchData';
import '@/styles/market-pulse-header.css';

const categories = Object.keys(searchCategories) as SearchCategory[];
const types = { stock: 'Stock', index: 'Index', fund: 'Mutual Fund', ipo: 'IPO' };
const icons = { stock: Stack, index: ChartBar, fund: Database, ipo: Flag };
const placeholder = 'Search stocks, indices, mutual funds, and IPOs';

function InstrumentMark({ item }: { item: SearchInstrument }) {
  const [brokenLogo, setBrokenLogo] = useState<string>();
  if (item.type === 'stock' && item.symbol && (item.exchange === 'NSE' || item.exchange === 'BSE')) {
    return <IndianStockMark symbol={item.symbol} exchange={item.exchange} isin={item.isin} />;
  }
  const Icon = icons[item.type];
  const logo = item.logoKey && underlyingLogoUrl(item.logoKey);
  return logo && logo !== brokenLogo ? <img src={logo} alt="" onError={() => setBrokenLogo(logo)} /> : <Icon weight="fill" />;
}

function GlobalSearch({ indices }: { indices: SearchIndexCatalog }) {
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SearchCategory>('all');
  const [loadStocks, setLoadStocks] = useState(false);
  const [activeHref, setActiveHref] = useState<string>();
  const open = openedAt === locationKey;
  const search = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const mobileButton = useRef<HTMLButtonElement>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const options = useRef<Array<HTMLLIElement | null>>([]);
  const restoreTo = useRef<HTMLElement | null>(null);
  const focusAfterClose = useRef<HTMLElement | null>(null);
  const skipFocusOpen = useRef(false);
  const selectedRoute = useRef<string | null>(null);
  const id = useId();
  const listId = `${id}-options`;
  const panelId = `${id}-panel`;
  const mac = /mac|iphone|ipad/i.test(navigator.platform);
  const { results, loading, failures, retry } = useMarketSearch(open, loadStocks, query, category, indices);
  const active = Math.max(0, results.findIndex(({ href }) => href === activeHref));

  function openSearch(from: HTMLElement | null = null) {
    if (!open) {
      restoreTo.current = from;
      setOpenedAt(locationKey);
      setActiveHref(undefined);
      if (category === 'all' || category === 'stock') setLoadStocks(true);
    }
  }

  function dismiss(restore: boolean) {
    if (restore) focusAfterClose.current = restoreTo.current?.isConnected ? restoreTo.current
      : mobileButton.current?.getClientRects().length ? mobileButton.current : input.current;
    setOpenedAt(null);
  }

  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
    else if (focusAfterClose.current) {
      skipFocusOpen.current = true;
      focusAfterClose.current.focus({ preventScroll: true });
      skipFocusOpen.current = false;
      focusAfterClose.current = null;
    }
  }, [open]);

  useLayoutEffect(() => {
    if (selectedRoute.current !== null && selectedRoute.current !== locationKey) {
      selectedRoute.current = null;
      window.scrollTo(0, 0);
      const main = document.querySelector('main');
      if (main) {
        main.setAttribute('tabindex', '-1');
        main.focus({ preventScroll: true });
      }
    }
  }, [locationKey]);

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        const from = document.activeElement;
        openSearch(from instanceof HTMLElement && from !== document.body ? from : null);
        if (open) input.current?.focus({ preventScroll: true });
      }
    };
    const outside = (event: PointerEvent) => {
      if (!search.current?.contains(event.target as Node)) dismiss(false);
    };
    document.addEventListener('keydown', shortcut);
    if (open) document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', shortcut);
      document.removeEventListener('pointerdown', outside);
    };
  });

  function select(item: SearchInstrument) {
    dismiss(false);
    setQuery('');
    setCategory('all');
    selectedRoute.current = locationKey;
    navigate(item.href);
  }

  function moveTo(index: number) {
    const item = results[index];
    if (!item) return;
    setActiveHref(item.href);
    options.current[index]?.scrollIntoView?.({ block: 'nearest' });
  }

  function changeCategory(next: SearchCategory) {
    setCategory(next);
    setActiveHref(undefined);
    if (next === 'all' || next === 'stock') setLoadStocks(true);
  }

  function onInputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openSearch(input.current);
      else moveTo((active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!open) openSearch(input.current);
      else if (results[active]) select(results[active]);
    }
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? categories.length - 1
      : offset ? (index + offset + categories.length) % categories.length : undefined;
    if (next !== undefined) {
      event.preventDefault();
      changeCategory(categories[next]);
      tabs.current[next]?.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      input.current?.focus();
      moveTo(0);
    }
  }

  return <div ref={search} className="mp-global-search" data-open={open} onBlur={(event) => {
    if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) dismiss(false);
  }} onKeyDown={(event) => {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    }
  }}>
    <button ref={mobileButton} type="button" className="mp-search-trigger" aria-label="Open global search"
      aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={(event) => openSearch(event.currentTarget)}>
      <MagnifyingGlass size={21} aria-hidden="true" />
    </button>
    <div className="mp-search-popover">
      <div className="mp-search-field">
        <MagnifyingGlass size={20} aria-hidden="true" />
        <input ref={input} type="text" role="combobox" aria-label="Global search" aria-autocomplete="list"
          aria-expanded={open} aria-controls={open ? listId : undefined}
          aria-activedescendant={open && results.length ? `${id}-result-${active}` : undefined}
          aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} autoComplete="off" spellCheck={false}
          placeholder={placeholder} value={query} maxLength={120} onKeyDown={onInputKey}
          onFocus={() => { if (!skipFocusOpen.current) openSearch(input.current); }}
          onClick={() => openSearch(input.current)} onChange={(event) => {
            openSearch(input.current);
            setQuery(event.currentTarget.value);
            setActiveHref(undefined);
          }} />
        <kbd aria-hidden="true">{mac ? '⌘ K' : 'Ctrl K'}</kbd>
      </div>
      {open && <div className="mp-search-results">
        <div role="tablist" aria-label="Search categories" className="mp-search-tabs">
          {categories.map((item, index) => <button ref={(element) => { tabs.current[index] = element; }}
            type="button" key={item} role="tab" id={`${id}-${item}`} aria-selected={item === category}
            aria-controls={panelId} tabIndex={item === category ? 0 : -1} onClick={() => changeCategory(item)}
            onKeyDown={(event) => onTabKey(event, index)}>{searchCategories[item]}</button>)}
        </div>
        <div id={panelId} role="tabpanel" aria-labelledby={`${id}-${category}`}>
          <p role="status" className={loading || (!results.length && !failures.length) ? 'mp-search-status' : 'mp-sr-only'}>
            {loading ? 'Loading search results…' : results.length ? `${results.length} ${query.trim() ? 'results' : 'suggestions'}`
              : failures.length ? 'Search results unavailable.' : query.trim() ? 'No matching instruments.' : 'No suggestions available.'}
          </p>
          <ul id={listId} role="listbox" aria-label="Search results" aria-busy={loading} className="mp-search-list">
            {results.map((item, index) => <li key={item.href} id={`${id}-result-${index}`}
              ref={(element) => { options.current[index] = element; }} role="option" aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()} onClick={() => select(item)}>
              <span className="mp-search-mark" data-type={item.type} aria-hidden="true">
                <InstrumentMark item={item} />
              </span>
              <span className="mp-search-identity"><strong>{item.name}</strong>
                {(item.symbol || item.exchange) && <small>{[item.symbol, item.exchange].filter(Boolean).join(' · ')}</small>}
              </span>
              <span className="mp-search-type">{types[item.type]}</span>
              <CaretRight size={14} aria-hidden="true" />
            </li>)}
          </ul>
          {!!failures.length && <div className="mp-search-error">
            <span role="alert">Could not load {failures.join(', ')}.</span>
            <button type="button" onClick={() => { input.current?.focus(); retry(); }}>Retry</button>
          </div>}
        </div>
      </div>}
    </div>
  </div>;
}

export function MarketPulseHeader({ indices }: { indices: SearchIndexCatalog }) {
  return <header className="mp-app-header" aria-label="Market Pulse">
    <MarketLink className="mp-app-brand" href="/"><TrendUp size={26} weight="bold" aria-hidden="true" />Market Pulse</MarketLink>
    <GlobalSearch indices={indices} />
    <ThemeToggle onChange={applyTheme} />
  </header>;
}
