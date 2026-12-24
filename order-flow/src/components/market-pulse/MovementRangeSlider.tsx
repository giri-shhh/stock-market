import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ResetIcon } from '@/assets/svg/UiIcons';
import { movementRangeIndices, type MovementRange } from '@/features/market-pulse/niftyMovementRange';

type Edge = keyof MovementRange;
type Indices = Record<Edge, number>;
const dateLabel = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
});

export function MovementRangeSlider({ buckets, range, onCommit, onReset }: {
  buckets: MovementRange[];
  range?: MovementRange;
  onCommit: (range: MovementRange, debounce: boolean) => void;
  onReset: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const handles = useRef<Partial<Record<Edge, HTMLDivElement | null>>>({});
  const drag = useRef<{ id: number; edge: Edge; indices: Indices } | null>(null);
  const [preview, setPreview] = useState<Indices>();
  const [activeEdge, setActiveEdge] = useState<Edge>();
  const last = buckets.length - 1;
  const indices = preview ? { start: Math.min(preview.start, last), end: Math.min(preview.end, last) }
    : range ? movementRangeIndices(buckets, range) : { start: Math.max(0, last - 1), end: last };
  const resolve = ({ start, end }: Indices) => ({ start: buckets[start].start, end: buckets[end].end });
  const dates = resolve(indices);
  const label = (edge: Edge) => dateLabel.format(new Date(dates[edge]));
  const position = (index: number) => last ? index / last * 100 : 50;
  const startPosition = position(indices.start);
  const endPosition = position(indices.end);
  const move = (current: Indices, edge: Edge, index: number): Indices => ({
    ...current, [edge]: edge === 'start' ? Math.max(0, Math.min(current.end, index))
      : Math.min(last, Math.max(current.start, index)),
  });

  function pointerPosition(event: PointerEvent) {
    const rect = track.current!.getBoundingClientRect();
    return rect.width ? (event.clientX - rect.left) / rect.width * 100 : 50;
  }

  function updateDrag(event: PointerEvent) {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    active.indices = move(active.indices, active.edge, Math.round(pointerPosition(event) * last / 100));
    setPreview(active.indices);
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    const edge = pointerPosition(event) <= (startPosition + endPosition) / 2 ? 'start' : 'end';
    handles.current[edge]?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, edge, indices };
    setActiveEdge(edge);
    updateDrag(event);
  }

  function finishDrag(event: PointerEvent, commit: boolean) {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    drag.current = null;
    setActiveEdge(undefined);
    setPreview(undefined);
    if (commit) onCommit(resolve({ start: Math.min(active.indices.start, last), end: Math.min(active.indices.end, last) }), false);
  }

  function onKeyDown(event: KeyboardEvent, edge: Edge) {
    const index = indices[edge];
    const targets: Record<string, number> = {
      ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
      Home: 0, End: last, PageDown: index - 5, PageUp: index + 5, Enter: index, ' ': index,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    setActiveEdge(edge);
    onCommit(resolve(move(indices, edge, targets[event.key])), true);
  }

  const style = {
    '--mp-range-start': `${startPosition}%`, '--mp-range-end': `${endPosition}%`,
  } as CSSProperties;

  return <div className="mp-movement-range" role="group" aria-label="Historical date range" style={style}>
    <div className="mp-movement-range-hit" onPointerDown={startDrag} onPointerMove={updateDrag}
      onPointerUp={(event) => finishDrag(event, true)} onPointerCancel={(event) => finishDrag(event, false)}
      onLostPointerCapture={(event) => finishDrag(event, false)}>
      <div className="mp-movement-range-track" ref={track}>
        {(['start', 'end'] as const).map((edge) => <div key={edge} ref={(node) => { handles.current[edge] = node; }}
          className="mp-movement-range-handle" data-edge={edge} role="slider" tabIndex={0}
          aria-label={edge === 'start' ? 'Start date' : 'End date'} aria-valuetext={label(edge)}
          aria-valuemin={edge === 'start' ? 0 : indices.start} aria-valuemax={edge === 'start' ? indices.end : last}
          aria-valuenow={indices[edge]} onKeyDown={(event) => onKeyDown(event, edge)}
          onKeyUp={() => setActiveEdge(undefined)} onBlur={() => setActiveEdge(undefined)} />)}
      </div>
    </div>
    <div className="mp-movement-range-day" aria-hidden="true">
      {activeEdge && <span style={{ left: `${position(indices[activeEdge])}%` }}>
        {new Date(dates[activeEdge]).getUTCDate()}
      </span>}
    </div>
    {range && <button type="button" className="mp-nifty-control mp-nifty-fit mp-movement-range-reset"
      aria-label="Back to latest" title="Back to latest" onClick={() => {
        handles.current.end?.focus({ preventScroll: true });
        onReset();
      }}>
      <ResetIcon size={16} />
    </button>}
  </div>;
}
