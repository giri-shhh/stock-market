import { useId, useRef, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { MarketLink } from '@/components/chrome/MarketLink';
import { formatSigned } from '@/features/market-pulse/marketFormat';
import { movementFill, type MovementPeriod, type MovementPoint, type MovementTileData } from '@/features/market-pulse/niftyMovementModel';
import { stockUrl } from '@/features/market-pulse/stockDataService';
import { MovementDetail } from './MovementDetail';
import { useMovementSelection } from './MovementSelection';

export function movementBounds(points: MovementPoint[]) {
  const x = Math.min(...points.map((point) => point.x));
  const y = Math.min(...points.map((point) => point.y));
  return { x, y, width: Math.max(...points.map((point) => point.x)) - x,
    height: Math.max(...points.map((point) => point.y)) - y };
}

const pct = (value: number) => `${value * 100}%`;

export function MovementTile({ tile, frame, width, period, historical }: {
  tile: MovementTileData; frame: ReturnType<typeof movementBounds>; width: number; period: MovementPeriod;
  historical: boolean;
}) {
  const { points, stock, tone, level } = tile;
  const id = useId();
  const anchor = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const { selection, select } = useMovementSelection();
  const open = selection?.id === stock.id;
  const href = stock.stockId && stockUrl(stock.stockId);
  const box = movementBounds(points);
  const labelWidth = box.width / frame.width * width;
  const labelSize = Math.max(10, Math.min(15, labelWidth * 1.2 / stock.symbol.length));
  const percent = stock.change === null ? '—' : `${formatSigned(stock.change)}%`;
  const center = points.reduce((sum, point) => ({ x: sum.x + point.x / 6, y: sum.y + point.y / 6 }), { x: 0, y: 0 });
  const polygon = points.map(({ x, y }) => `${pct((x - box.x) / box.width)} ${pct((y - box.y) / box.height)}`).join(',');
  const style = {
    left: pct((box.x - frame.x) / frame.width), top: pct((box.y - frame.y) / frame.height),
    width: pct(box.width / frame.width), height: pct(box.height / frame.height),
    '--mp-movement-shape': `polygon(${polygon})`, '--mp-movement-fill': movementFill(tone, level),
    '--mp-movement-label-size': `${labelSize}px`, '--mp-movement-label-x': pct((center.x - box.x) / box.width),
    '--mp-movement-label-y': pct((center.y - box.y) / box.height),
  } as CSSProperties;
  const detail = `${historical ? 'Range' : period} change ${stock.change === null ? 'unavailable' : percent}`;
  const unmodified = (event: MouseEvent) => event.button === 0
    && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
  const props = {
    className: 'mp-movement-tile',
    'data-tone': tone,
    'data-level': level,
    style,
    'aria-label': `${stock.symbol}, ${detail}`,
    title: `${stock.symbol} · ${percent}`,
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    onClick: (event: MouseEvent) => {
      if (!unmodified(event)) return;
      event.preventDefault();
      if (!open) select({ id: stock.id, focusDetails: false });
    },
    onDoubleClick: (event: MouseEvent) => {
      if (!href || !unmodified(event)) return;
      event.preventDefault();
      select(null);
      navigate(href);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (event.key === 'Tab' && open) {
        const popup = document.getElementById(id);
        if (!popup) return;
        event.preventDefault();
        popup.focus();
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select({ id: stock.id, focusDetails: true });
      }
    },
  };
  const label = <span className="mp-movement-label" aria-hidden="true">
    <strong>{stock.symbol}</strong><span>{percent}</span>
  </span>;
  return <>
    {href ? <MarketLink {...props} href={href} ref={(node) => { anchor.current = node; }}>{label}</MarketLink>
      : <button {...props} type="button" ref={(node) => { anchor.current = node; }}>{label}</button>}
    {open && anchor.current && <MovementDetail key={stock.id} id={id} stock={stock} anchor={anchor.current} period={period} />}
  </>;
}
