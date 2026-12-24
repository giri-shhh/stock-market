import { X } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { formatQuotePrice, formatSigned, istDate, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import type { MovementPeriod, MovementStock } from '@/features/market-pulse/niftyMovementModel';
import { compactNumber } from '@/features/market-pulse/StockScreenerTable';
import { useMovementStockDetail } from '@/features/market-pulse/useMovementStockDetail';
import { useMovementSelection } from './MovementSelection';
import { QuoteAsOf } from './QuoteFreshness';
import { Sparkline } from './QuotePanel';

export function MovementDetail({ id, stock, anchor, period }: {
  id: string; stock: MovementStock; anchor: HTMLElement; period: MovementPeriod;
}) {
  const { range, history, closed, selection, select } = useMovementSelection();
  const { quote, stats, points, performance } = useMovementStockDetail(stock, period, range, history);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    select(null);
    if (restoreFocus) anchor.focus({ preventScroll: true });
  }, [anchor, select]);

  useLayoutEffect(() => {
    if (selection?.focusDetails) panel.current?.focus({ preventScroll: true });
  }, [selection]);

  useLayoutEffect(() => {
    const popup = panel.current!;
    const body = popup.querySelector<HTMLElement>('.mp-movement-detail-body')!;
    const maxCap = Number.parseFloat(getComputedStyle(popup).getPropertyValue('--mp-movement-max-cap')) || 0;
    const gap = 8;
    const viewport = anchor.closest('.mp-movement-plot');
    let frame: number;
    // Grouped tiles move via a CSS transform, which ResizeObserver cannot observe.
    const track = () => {
      const tile = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth || window.innerWidth;
      const height = document.documentElement.clientHeight || window.innerHeight;
      const plot = viewport?.getBoundingClientRect();
      const visible = plot?.width && plot.height
        ? { left: Math.max(0, tile.left, plot.left), right: Math.min(width, tile.right, plot.right),
          top: Math.max(0, tile.top, plot.top), bottom: Math.min(height, tile.bottom, plot.bottom) }
        : tile;
      if (!anchor.isConnected || (tile.width > 0 && tile.height > 0
        && (visible.right <= visible.left || visible.bottom <= visible.top))) {
        close(false);
        return;
      }
      const clamp = (value: number, limit: number) => Math.max(gap, Math.min(value, limit - gap));
      const w = popup.offsetWidth;
      const below = height - visible.bottom - gap * 2;
      const above = visible.top - gap * 2;
      const right = width - visible.right - gap * 2;
      const left = visible.left - gap * 2;
      const naturalHeight = body.scrollHeight + 2 * maxCap;
      const vertical = below >= naturalHeight || above >= naturalHeight || Math.max(left, right) < w;
      const maxHeight = vertical ? Math.max(below, above) : height - gap * 2;
      popup.style.setProperty('--mp-movement-detail-height', `${Math.max(0, maxHeight)}px`);
      const h = popup.offsetHeight;
      const useBelow = below >= h || below >= above;
      const x = vertical ? (visible.left + visible.right - w) / 2
        : right >= w ? visible.right + gap : visible.left - w - gap;
      const y = vertical ? useBelow ? visible.bottom + gap : visible.top - h - gap
        : (visible.top + visible.bottom - h) / 2;
      popup.style.left = `${clamp(x, width - w)}px`;
      popup.style.top = `${clamp(y, height - h)}px`;
      frame = requestAnimationFrame(track);
    };
    track();
    return () => cancelAnimationFrame(frame);
  }, [anchor, close]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || panel.current?.contains(event.target)
        || event.target.closest('.mp-movement-tile, .mp-movement-tools')) return;
      close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [close]);

  const date = performance && (performance.start === performance.end ? sessionDateLabel(performance.end)
    : `${sessionDateLabel(performance.start)} – ${sessionDateLabel(performance.end)}`);
  const status = quote?.marketState === 'OPEN' ? 'Market open'
    : quote?.marketState === 'PRE_OPEN' ? 'Pre-open'
      : quote?.marketState === 'CLOSED' || closed ? 'Market closed' : '—';
  const price = (value?: number | null) => value == null ? '—' : formatQuotePrice(value, 2, stock.currency ?? 'INR');
  const priceRange = (low?: number | null, high?: number | null) =>
    low == null || high == null || low > high ? '—' : [price(low), price(high)].join('–');
  const fields = [
    ['Open', price(stats?.open)], ['Previous close', price(quote?.previousClose)],
    ['Day range', priceRange(stats?.low, stats?.high)], ['Volume', compactNumber(stats?.volume ?? null)],
    ['52-week range', priceRange(stats?.yearLow, stats?.yearHigh)], ['Sector', stock.sector || '—'],
  ];
  const change = stock.change === null ? '—' : `${formatSigned(stock.change)}%`;
  return createPortal(<div ref={panel} id={id} role="dialog" aria-labelledby={`${id}-symbol`} tabIndex={-1}
    className="mp-status-popover mp-movement-detail">
    <div className="mp-movement-detail-shape">
      <div className="mp-movement-detail-body">
        <header>
          <h3 id={`${id}-symbol`}>{stock.symbol}</h3>
          <button type="button" aria-label="Close stock details" onClick={() => close(true)}><X weight="bold" /></button>
          <span>{stock.name}</span>
        </header>
        <div className="mp-movement-detail-quote">
          <div className="mp-movement-detail-price">
            <strong className={quote?.value == null ? 'mp-movement-missing' : undefined}>{price(quote?.value)}</strong>
            <span>{range || period !== '1D' || (quote?.session && quote.session !== istDate.format(Date.now()))
              ? 'Latest quote' : 'Last traded price'}</span>
          </div>
          <div className="mp-movement-detail-return">
            <strong className={stock.change === null ? 'mp-movement-missing'
              : stock.change > 0 ? 'mp-up' : stock.change < 0 ? 'mp-down' : undefined}>{change}</strong>
            <span>{range ? 'Custom range' : period}{date && ` · ${date}`}</span>
          </div>
        </div>
        <Sparkline points={points} />
        <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt>
          <dd className={value === '—' ? 'mp-movement-missing' : undefined}>{value}</dd></div>)}</dl>
        <footer>
          <span>{status} · <QuoteAsOf timestamp={quote?.timestamp} unavailable="—" /></span>
        </footer>
      </div>
    </div>
  </div>, document.body);
}
