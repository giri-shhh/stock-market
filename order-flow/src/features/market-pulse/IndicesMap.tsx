import { memo, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Minus, Plus } from '@phosphor-icons/react';
import { price } from './IndexPanels';
import { calloutHeight, calloutWidth, constrainCamera, mapCallouts, mapScale, maxMapZoom,
  moveCamera, regionCamera, screenPoint, type MapCamera, type MapSize, type Point } from './indicesMapModel';
import { dayMove, dayPercent, marketStateLabel, moveTone, quoteStatus,
  type CountryCode, type CountryMarket, type MarketRegion } from './indicesMarkets';
import world from './indicesWorld.json';

const shapes = new Map(world.shapes.map(([id, path]) => [id, path]));
const legend = { gain: 'Gain', loss: 'Loss', flat: 'Flat', unavailable: 'No data' } as const;
const initialSize: MapSize = { width: 920, height: 560 };

const MapLand = memo(function MapLand() {
  return <g aria-hidden="true" pointerEvents="none">
    <path d={world.graticule} className="mp-map-grid" />
    {[...shapes].map(([code, path]) => <path key={code} d={path} className="mp-map-land" />)}
  </g>;
});

function pointerCenter(points: Point[]) {
  const [first, second] = points;
  return second ? { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } : first;
}

function pointerDistance(points: Point[]) {
  return points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
}

export function IndicesMap({ markets, region, selected, quotesLoaded, onSelect }: {
  markets: CountryMarket[]; region: MarketRegion; selected: CountryCode;
  quotesLoaded: boolean; onSelect: (country: CountryMarket) => void;
}) {
  const [size, setSize] = useState(initialSize);
  const [view, setView] = useState<{ region: MarketRegion; camera: MapCamera }>();
  const [hovered, setHovered] = useState<Point & { code: CountryCode }>();
  const [focused, setFocused] = useState<CountryCode>();
  const canvas = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const gesture = useRef({ pointers: new Map<number, Point>(), moved: false });
  const tooltipId = useId();
  const countries = markets.filter((country) => region === 'all' || country.region === region);
  const home = regionCamera(region, size);
  const camera = view?.region === region ? constrainCamera(view.camera, size) : home;
  const setCamera = (update: (current: MapCamera) => MapCamera) => {
    setView((previous) => {
      const current = previous?.region === region
        ? constrainCamera(previous.camera, size) : camera;
      return { region, camera: update(current) };
    });
  };
  const scale = mapScale(size) * camera.zoom;
  const transform = `translate(${size.width / 2 - camera.x * scale}, ${size.height / 2 - camera.y * scale}) scale(${scale})`;
  const markers = countries.map((country) => ({ country, ...screenPoint(country.anchor, camera, size) }));
  const callouts = mapCallouts(markers, selected, size, camera.zoom);
  const inspectedMarker = markers.find(({ country }) => country.code === (hovered?.code ?? focused));
  const inspected = inspectedMarker?.country;
  const tooltipAnchor = hovered ?? inspectedMarker;
  const benchmark = inspected?.benchmarkMarket;
  const status = quoteStatus(benchmark, quotesLoaded);
  const marketState = marketStateLabel(benchmark);

  const wheelZoom = useEffectEvent((event: WheelEvent) => {
    if (!event.deltaY || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const bounds = canvas.current!.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    const delta = Math.max(-300, Math.min(300, event.deltaY * unit));
    setHovered(undefined);
    setCamera((current) => moveCamera(current, size, point, point, Math.exp(-delta / 500)));
  });

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    element.addEventListener('wheel', wheelZoom, { passive: false });
    return () => element.removeEventListener('wheel', wheelZoom);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width > 0 && height > 0) setSize({ width, height });
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = tooltip.current;
    if (!element || !tooltipAnchor) return;
    const { x, y } = tooltipAnchor;
    const { offsetWidth, offsetHeight } = element;
    const gap = 12;
    const edge = 8;
    const right = x + gap;
    const left = right + offsetWidth <= size.width - edge ? right : x - gap - offsetWidth;
    const top = y - offsetHeight / 2;
    element.style.left = `${Math.max(edge, Math.min(left, size.width - offsetWidth - edge))}px`;
    element.style.top = `${Math.max(edge, Math.min(top, size.height - offsetHeight - edge))}px`;
  });

  const position = (event: PointerEvent<SVGElement>) => {
    const { currentTarget } = event;
    const bounds = (currentTarget.ownerSVGElement ?? currentTarget).getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };
  const start = (event: PointerEvent<SVGSVGElement>) => {
    const { pointers } = gesture.current;
    if (event.button !== 0 || pointers.size >= 2) return;
    if (pointers.size === 0) gesture.current.moved = false;
    pointers.set(event.pointerId, position(event));
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const { pointers, moved } = gesture.current;
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = position(event);
    if (!moved && pointers.size === 1 && Math.hypot(next.x - previous.x, next.y - previous.y) < 5) return;
    const before = [...pointers.values()];
    pointers.set(event.pointerId, next);
    const after = [...pointers.values()];
    if (!moved) {
      gesture.current.moved = true;
      setHovered(undefined);
    }
    const element = event.currentTarget;
    for (const pointerId of pointers.keys()) {
      if (!element.hasPointerCapture?.(pointerId)) element.setPointerCapture?.(pointerId);
    }
    const distance = pointerDistance(before);
    setCamera((current) =>
      moveCamera(current, size, pointerCenter(before), pointerCenter(after), distance ? pointerDistance(after) / distance : 1));
  };
  const end = (event: PointerEvent<SVGSVGElement>) => gesture.current.pointers.delete(event.pointerId);
  const zoom = (ratio: number) => {
    const center = { x: size.width / 2, y: size.height / 2 };
    setCamera((current) => moveCamera(current, size, center, center, ratio));
  };
  const enter = (event: PointerEvent<SVGGElement>, code: CountryCode) => {
    if (gesture.current.pointers.size === 0) setHovered({ code, ...position(event) });
  };

  return <section className="mp-map" aria-label="World indices map">
    <div className="mp-map-canvas" ref={canvas}>
      <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-label="Country benchmarks" role="group"
        data-zoom={camera.zoom.toFixed(2)}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        onLostPointerCapture={(event) => {
          if (event.target === event.currentTarget) end(event);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse' && !event.currentTarget.hasPointerCapture?.(event.pointerId)) end(event);
        }}
        onClickCapture={(event) => {
          if (gesture.current.moved && event.detail > 0) event.stopPropagation();
        }}>
        <g transform={transform}>
          <MapLand />
          {countries.map((country) => {
            const { code, name, benchmarkMarket } = country;
            return <g key={code} className="mp-map-country" data-country={code} data-move={moveTone(dayMove(benchmarkMarket))}
              role="button" tabIndex={0} aria-label={name} aria-pressed={code === selected}
              aria-describedby={inspected?.code === code ? tooltipId : undefined}
              onPointerEnter={(event) => enter(event, code)} onPointerLeave={() => setHovered(undefined)}
              onFocus={() => {
                setFocused(code);
                const { x, y } = screenPoint(country.anchor, camera, size);
                if (x < 12 || x > size.width - 12 || y < 12 || y > size.height - 12) {
                  setCamera((current) => constrainCamera({ x: country.anchor[0], y: country.anchor[1], zoom: current.zoom }, size));
                }
              }}
              onBlur={() => setFocused(undefined)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setHovered(undefined);
                  setFocused(undefined);
                }
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(country);
                }
              }}
              onClick={() => onSelect(country)}>
              <path className="mp-map-country-shape" d={shapes.get(code)} />
            </g>;
          })}
          <path aria-hidden="true" className="mp-map-selection" d={shapes.get(selected)} />
        </g>
        <g aria-hidden="true" className="mp-map-markers">
          {callouts.map(({ country, x, y, lineX, lineY, left, top }) => {
            const move = dayMove(country.benchmarkMarket);
            return <g className="mp-map-callout" key={country.code} data-country={country.code} data-move={moveTone(move)}
              data-selected={country.code === selected} onClick={() => onSelect(country)}
              onPointerEnter={(event) => enter(event, country.code)} onPointerLeave={() => setHovered(undefined)}>
              <line x1={x} y1={y} x2={lineX} y2={lineY} />
              <rect x={left} y={top} width={calloutWidth} height={calloutHeight} rx={7} />
              <text x={left + 10} y={top + 18} className="mp-map-callout-name">{country.name}</text>
              <text x={left + 10} y={top + 36}>{country.benchmarkMarket?.label ?? 'Benchmark'}</text>
              <text x={left + calloutWidth - 10} y={top + 36} textAnchor="end" className="mp-map-value">{dayPercent(move)}</text>
            </g>;
          })}
          {markers.map(({ country, x, y }) => <g key={country.code} className="mp-map-marker"
            data-move={moveTone(dayMove(country.benchmarkMarket))} data-selected={country.code === selected}
            onClick={() => onSelect(country)} onPointerEnter={(event) => enter(event, country.code)}
            onPointerLeave={() => setHovered(undefined)}>
            <circle cx={x} cy={y} r={10} fill="transparent" />
            <circle className="mp-map-dot" cx={x} cy={y} r={country.code === selected ? 4.5 : 3.5} />
          </g>)}
        </g>
      </svg>
      {inspected && <div ref={tooltip} id={tooltipId} role="tooltip" className="mp-map-tooltip">
        <strong>{inspected.name}</strong>
        <span>{benchmark?.label ?? 'Benchmark unavailable'}</span>
        {benchmark && <span>{price(benchmark.row.quote?.value)} <b data-move={moveTone(dayMove(benchmark))}>{dayPercent(dayMove(benchmark))}</b></span>}
        <span>{marketState && marketState !== status ? `${marketState} · ${status}` : status}</span>
      </div>}
    </div>
    <div className="mp-map-footer">
      <div className="mp-map-legend" aria-label="Daily change legend">
        <strong>Daily change</strong>
        {Object.entries(legend).map(([tone, label]) => <span data-move={tone} key={tone}><i />{label}</span>)}
      </div>
      <div className="mp-map-zoom" role="group" aria-label="Map controls">
        <button type="button" aria-label="Zoom out" disabled={camera.zoom <= 1} onClick={() => zoom(1 / 1.45)}><Minus size={15} /></button>
        <button type="button" aria-label="Zoom in" disabled={camera.zoom >= maxMapZoom} onClick={() => zoom(1.45)}><Plus size={15} /></button>
        <button type="button" onClick={() => setCamera(() => home)}>Reset map</button>
      </div>
    </div>
  </section>;
}
