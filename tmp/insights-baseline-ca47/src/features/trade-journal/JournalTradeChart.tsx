import { Dropdown } from '@/components/common/Dropdown';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CornersOut, Play, ArrowsOutSimple } from '@phosphor-icons/react';
import { NiftyCandlestickChart, type NiftyChartHandle } from '@/components/market-pulse/NiftyCandlestickChart';
import { defaultDrawingFlags, type ChartDrawing } from '@/components/market-pulse/niftyTrendLines';
import type { CursorMode } from '@/components/market-pulse/NiftyDrawingTools';
import { createIndicator, indicatorDefinition, type PaneSizes } from '../market-pulse/indicators/definitions';
import { niftySessionCandles, type NiftyTimeframe } from '../market-pulse/indicators/niftyCandles';
import { indexIntervals } from '../market-pulse/indexModel';
import type { UpstoxCandle } from '../market-pulse/upstoxDataService';
import { useData, fmt, type Session, type Trade } from './journal';
import { JournalTradeOverlay } from './JournalTradeOverlay';

const frames = ['1m', '3m', '5m', '15m', '30m', '1h'];
const empty: UpstoxCandle[] = [];
export function excursion(t: Trade, bars: UpstoxCandle[]) {
  const fills = t.position.fills;
  if (!t.result.complete || fills.length !== 2) return '';
  const from = Math.floor(Date.parse(fills[0].time) / 60000) * 60000;
  const to = Math.floor(Date.parse(fills[1].time) / 60000) * 60000;
  const range = bars.filter((b) => b.start >= from && b.start <= to);
  if (range.length !== (to - from) / 60000 + 1) return '';
  const moves = range.flatMap((b) => [b.high, b.low]).map((p) => (p - fills[0].price) * fills[0].units);
  return 'Estimated from minute bars · MFE ' + fmt(Math.max(0, ...moves)) + ' · MAE ' + fmt(Math.min(0, ...moves));
}

export function JournalTradeChart({
  session,
  date,
  trade: t,
  replay,
  setReplay,
}: {
  session: Session;
  date: string;
  trade: Trade;
  replay: boolean;
  setReplay: (v: boolean) => void;
}) {
  const p = t.position,
    f = p.fills[0],
    r = t.result;
  const data = useData<UpstoxCandle[]>(session, p.key ? 'candles?key=' + t.key + '&date=' + date : '', true);
  const bars = data.data ?? empty;
  const [frame, setFrame] = useState<NiftyTimeframe>(
    () => (frames.find((x) => x === localStorage.getItem('journal.interval')) as NiftyTimeframe) || '5m',
  );
  const [drawings, updateDrawings] = useState<ChartDrawing[]>([]);
  const [flags, setFlags] = useState(defaultDrawingFlags);
  const [magnet, setMagnet] = useState(false);
  const [cursor, setCursor] = useState<CursorMode>('Cross');
  const [sizes, saveSizes] = useState<PaneSizes>({});
  const [instances, setInstances] = useState(() =>
    ['volume', 'vwap'].map((id) => createIndicator(indicatorDefinition(id)!, [], id)),
  );
  const [tools, setTools] = useState(false);
  const [index, seek] = useState(0);
  const [playing, play] = useState(false);
  const [speed, setSpeed] = useState(1);
  const restore = useRef<(() => void) | undefined>(undefined);
  const chart = useRef<NiftyChartHandle>(null);
  const host = useRef<HTMLDivElement>(null);
  const candles = useMemo(() => niftySessionCandles(bars, date, frame, true), [bars, date, frame]);
  const width = indexIntervals[frame] * 60000;
  const start = Math.max(0, candles.findIndex((c) => c.start + width > Date.parse(f.time)) - 4);
  const visible = useMemo(() => (replay ? candles.slice(0, index) : candles), [candles, replay, index]);
  const overlay = useMemo(() => JournalTradeOverlay(t, visible, width, replay), [t, visible, width, replay]);
  useEffect(() => {
    if (!playing || index >= candles.length) return;
    const timer = setTimeout(() => seek(index + 1), 1000 / speed);
    return () => clearTimeout(timer);
  }, [playing, index, candles.length, speed]);
  function step(n: number) {
    play(false);
    seek(Math.max(0, Math.min(n, candles.length)));
  }
  const info = [
    'Entry ₹' + r.entry,
    'Exit ' + (r.exit ?? '—'),
    r.quantity + ' units',
    r.minutes + ' min',
    'Risk ' + fmt(r.risk),
    'Realized ' + fmt(r.net),
    fmt(r.r, 'R'),
    excursion(t, bars),
  ].join('\n');
  return (
    <div ref={host} className="j-card j-chart">
      <div className="j-line j-toolbar">
        <h2 title={replay ? p.symbol : info}>{p.symbol}</h2>
        <span className={f.units > 0 ? 'j-up' : 'j-down'}>{f.units > 0 ? 'LONG' : 'SHORT'}</span>
        <Dropdown
          aria-label="Timeframe"
          disabled={replay}
          value={frame}
          onChange={(e) => {
            setFrame(e.target.value as NiftyTimeframe);
            localStorage.setItem('journal.interval', e.target.value);
          }}
        >
          {frames.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </Dropdown>
        {!!bars.length && (
          <>
            {['volume', 'vwap']
              .filter((id) => !instances.some((i) => i.definitionId === id))
              .map((id) => (
                <button
                  key={id}
                  onClick={() =>
                    setInstances([...instances, createIndicator(indicatorDefinition(id)!, instances, id)])
                  }
                >
                  + {id.toUpperCase()}
                </button>
              ))}
            {!replay && (
              <button onClick={() => setTools(!tools)} aria-pressed={tools}>
                Draw
              </button>
            )}
            <button aria-label="Fit content" onClick={() => chart.current?.fit()}>
              <ArrowsOutSimple />
            </button>
            <button
              className="j-outline"
              onClick={() => {
                if (!replay) restore.current = chart.current?.snapshotRange?.();
                else requestAnimationFrame(() => restore.current?.());
                step(start);
                setReplay(!replay);
              }}
            >
              <Play />
              {replay ? 'Exit replay' : 'Replay'}
            </button>
            <button
              aria-label="Fullscreen"
              onClick={() =>
                document.fullscreenElement ? document.exitFullscreen() : host.current?.requestFullscreen()
              }
            >
              <CornersOut size={18} />
            </button>
          </>
        )}
      </div>
      {replay && (
        <div className="j-line j-player">
          <button onClick={() => step(start)}>Restart</button>
          <button aria-label="Previous candle" onClick={() => step(index - 1)}>
            ‹
          </button>
          <button
            onClick={() => {
              if (index === candles.length) seek(start);
              play(!playing || index === candles.length);
            }}
          >
            {playing && index < candles.length ? 'Pause' : 'Play'}
          </button>
          <button aria-label="Next candle" onClick={() => step(index + 1)}>
            ›
          </button>
          <input
            type="range"
            aria-label="Timeline"
            min={0}
            max={candles.length}
            value={index}
            onChange={(e) => step(+e.target.value)}
          />
          <Dropdown aria-label="Speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
            {[0.5, 1, 2, 5, 10].map((x) => (
              <option key={x} value={x}>
                {x}×
              </option>
            ))}
          </Dropdown>
        </div>
      )}
      {visible.length ? (
        <NiftyCandlestickChart
          ref={chart}
          journalOverlay={overlay}
          label={p.symbol}
          instrument={p.key}
          candles={visible}
          warmup={[]}
          timeframe={frame}
          sizes={sizes}
          saveSizes={saveSizes}
          instances={instances}
          onChange={(next) => setInstances(instances.map((i) => (i.id === next.id ? next : i)))}
          onRemove={(id) => setInstances(instances.filter((i) => i.id !== id))}
          unavailable={{}}
          drawings={replay ? [] : drawings}
          updateDrawings={updateDrawings}
          toolsActive={!replay && tools}
          drawingFlags={flags}
          onDrawingFlagsChange={setFlags}
          cursorMode={cursor}
          onCursorChange={setCursor}
          magnet={magnet}
          onMagnetChange={setMagnet}
        />
      ) : (
        <div className="j-empty">
          {replay ? (
            'Ready to reveal the first candle'
          ) : !p.key ? (
            'No Upstox key recorded for this instrument.'
          ) : data.error ? (
            <button onClick={data.reload}>History unavailable · Retry</button>
          ) : data.data ? (
            'No session candles. Check the exact key, derivative expiry, underlying key and Upstox access.'
          ) : (
            <div className="j-loading" />
          )}
          {!replay && (
            <p>
              Entry ₹{r.entry} · {r.quantity} units · {r.complete ? 'Exit ₹' + r.exit : 'Open'} · {fmt(r.net)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
