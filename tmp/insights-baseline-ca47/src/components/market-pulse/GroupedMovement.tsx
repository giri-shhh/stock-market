import { CornersOut, Minus, Plus } from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent,
  type PointerEvent, type ReactNode } from 'react';
import { useBox } from '@/features/market-flow/useBox';
import type { MovementGroup } from '@/features/market-pulse/niftyMovementGrouping';
import { movementColors, type MovementPeriod, type MovementPoint, type MovementStock } from '@/features/market-pulse/niftyMovementModel';
import { clampMovementView, clusterLayout, fitMovementView, groupedTileWidth, revealMovementTile, zoomMovementView,
  type MovementView } from '@/features/market-pulse/niftyMovementViewport';
import { MovementTile } from './MovementTile';

type TrackedPointer = { start: MovementPoint; point: MovementPoint };
const pointDistance = (a: MovementPoint, b: MovementPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: MovementPoint, b: MovementPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const panThreshold = 5;
const arrows: Record<string, MovementPoint> = {
  ArrowLeft: { x: 40, y: 0 }, ArrowRight: { x: -40, y: 0 }, ArrowUp: { x: 0, y: 40 }, ArrowDown: { x: 0, y: -40 },
};

export function GroupedMovement({ groups, stocks, period, historical, label, feedback, sortByChange = false }: {
  groups: MovementGroup[]; stocks: MovementStock[]; period: MovementPeriod; historical: boolean;
  label: string; feedback?: ReactNode; sortByChange?: boolean;
}) {
  const hintId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [measure, bounds] = useBox<HTMLDivElement>();
  const bindViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    measure(node);
  }, [measure]);
  const size = useMemo(() => ({ width: bounds.width || 960, height: bounds.height || 420 }), [bounds]);
  const layout = useMemo(() => clusterLayout(groups, size, sortByChange), [groups, size, sortByChange]);
  const scene = useMemo(() => ({ width: layout.width, height: layout.height }), [layout.width, layout.height]);
  const fit = fitMovementView(scene, size);
  const [manualView, setView] = useState<MovementView>();
  const view = manualView ? clampMovementView(manualView, scene, size) : fit;
  const colors = useMemo(() => movementColors(stocks), [stocks]);
  const pointers = useRef(new Map<number, TrackedPointer>());
  const moved = useRef(false);
  const [dragging, setDragging] = useState(false);
  const ready = Boolean(layout.clusters.length);

  const transform = useCallback((update: (view: MovementView) => MovementView) => {
    setView((previous) => update(previous ? clampMovementView(previous, scene, size) : fitMovementView(scene, size)));
  }, [scene, size]);

  const zoom = useCallback((factor: number, from: MovementPoint, to = from) => {
    transform((current) => zoomMovementView(current, factor, from, to, scene, size));
  }, [scene, size, transform]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !ready) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const { left, top } = viewport.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1);
      zoom(Math.exp(Math.max(-.5, Math.min(.5, -delta * .002))), { x: event.clientX - left, y: event.clientY - top });
    };
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => viewport.removeEventListener('wheel', wheel);
  }, [ready, size.height, zoom]);

  function localPoint(event: PointerEvent) {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    const active = pointers.current;
    if (!ready || event.button !== 0 || active.size >= 2 || !event.currentTarget.contains(event.target as Node)) return;
    if (active.size === 0) moved.current = false;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const point = localPoint(event);
    active.set(event.pointerId, { start: point, point });
    // Capture on the original target so a tap still reaches the tile's click handler.
    if (event.target instanceof Element) event.target.setPointerCapture?.(event.pointerId);
    if (active.size > 1) {
      moved.current = true;
      setDragging(true);
    }
  }

  function panBy(delta: MovementPoint) {
    transform((current) => clampMovementView({ ...current, x: current.x + delta.x, y: current.y + delta.y }, scene, size));
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const active = pointers.current;
    const pointer = active.get(event.pointerId);
    if (!pointer) return;
    const next = localPoint(event);
    const other = [...active.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const distance = pointDistance(pointer.point, other.point);
      zoom(distance > 0 ? pointDistance(next, other.point) / distance : 1,
        midpoint(pointer.point, other.point), midpoint(next, other.point));
    } else {
      if (!moved.current && pointDistance(next, pointer.start) < panThreshold) return;
      moved.current = true;
      setDragging(true);
      panBy({ x: next.x - pointer.point.x, y: next.y - pointer.point.y });
    }
    pointer.point = next;
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    const pointer = pointers.current.get(event.pointerId);
    if (!pointer) return;
    if (event.type === 'pointerup' && pointDistance(localPoint(event), pointer.start) >= panThreshold) moved.current = true;
    pointers.current.delete(event.pointerId);
    if (!pointers.current.size) setDragging(false);
  }

  function zoomCentered(factor: number) {
    zoom(factor, { x: size.width / 2, y: size.height / 2 });
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !ready || event.ctrlKey || event.metaKey || event.altKey) return;
    if (Object.hasOwn(arrows, event.key)) panBy(arrows[event.key]);
    else if (event.key === '+' || event.key === '=') zoomCentered(1.2);
    else if (event.key === '-') zoomCentered(1 / 1.2);
    else if (event.key === 'Home') setView(undefined);
    else return;
    event.preventDefault();
  }

  function revealFocus(event: FocusEvent<HTMLDivElement>) {
    if (!event.target.matches('.mp-movement-tile:focus-visible')) return;
    const tile = event.target.getBoundingClientRect();
    const viewport = event.currentTarget.getBoundingClientRect();
    if (tile.left >= viewport.left && tile.right <= viewport.right && tile.top >= viewport.top && tile.bottom <= viewport.bottom) return;
    transform((current) => revealMovementTile(current,
      { x: tile.left - viewport.left, y: tile.top - viewport.top, width: tile.width, height: tile.height }, scene, size));
  }

  const position = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const tileWidth = groupedTileWidth * view.scale;
  return <div className="mp-movement-grouped-chart">
    <div ref={bindViewport} className="mp-movement-plot mp-movement-viewport" role="group" aria-label={label}
      aria-describedby={hintId} tabIndex={0} data-dragging={dragging} onKeyDown={keyDown} onFocusCapture={revealFocus}
      onPointerDown={startPan} onPointerMove={movePan} onPointerUp={endPan} onLostPointerCapture={endPan}
      onPointerCancel={endPan} onClickCapture={(event) => {
        if (moved.current && event.detail > 0 && event.currentTarget.contains(event.target as Node)) { event.preventDefault(); event.stopPropagation(); }
      }} onDoubleClickCapture={(event) => {
        if (moved.current && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      {feedback ?? <div className="mp-movement-scene" data-labels={tileWidth < 24 ? 'none' : tileWidth < 36 ? 'ticker' : 'full'}
        style={{ transform: position, width: scene.width, height: scene.height }}>
        {layout.clusters.map((cluster) => <div key={cluster.label} className="mp-movement-cluster" role="group"
          aria-label={cluster.label} style={{ left: cluster.x, top: cluster.y, width: cluster.width, height: cluster.height }}>
          <h3 title={cluster.label}>{cluster.label}</h3>
          {cluster.tiles.map(({ stock, points }) => <MovementTile key={stock.id}
            tile={{ stock, points, ...colors.get(stock.id)! }} frame={{ x: 0, y: 0, width: cluster.width, height: cluster.height }}
            width={cluster.width} period={period} historical={historical} />)}
        </div>)}
      </div>}
    </div>
    <div className="mp-movement-tools">
      <div className="mp-movement-tools-buttons" role="group" aria-label="Heatmap zoom">
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!ready} onClick={() => zoomCentered(1 / 1.2)}><Minus /></button>
        <output aria-label="Heatmap zoom level">{Math.round(view.scale / fit.scale * 100)}%</output>
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={!ready} onClick={() => zoomCentered(1.2)}><Plus /></button>
        <button type="button" aria-label="Fit to view" title="Fit to view" disabled={!ready} onClick={() => setView(undefined)}><CornersOut /></button>
      </div>
      <span id={hintId}>Scroll to zoom · Drag to pan<span className="mp-sr-only">. Use arrow keys to pan, plus or minus to zoom and Home to fit.</span></span>
    </div>
  </div>;
}
