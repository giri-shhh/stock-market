import { useRef, type PointerEvent, type Ref } from 'react';

const keyboardStep = 24;

export function DashboardHeightHandle({ ref, controls, label, height, min = 0, max, zeroLabel = 'Default height', onHeightChange }: {
  ref?: Ref<HTMLDivElement>;
  controls: string;
  label: string;
  height: number;
  min?: number;
  max: number;
  zeroLabel?: string;
  onHeightChange: (height: number) => void;
}) {
  const valueText = height === 0 ? zeroLabel : `${Math.abs(height)} pixels ${height < 0 ? 'shorter' : 'taller'}`;
  return <DashboardResizeHandle ref={ref} controls={controls} label={label} value={height}
    min={min} max={max} valueText={valueText} onChange={onHeightChange} />;
}

export function DashboardResizeHandle({ ref, controls, label, value, min, max, valueText, onChange, vertical = false }: {
  ref?: Ref<HTMLDivElement>;
  controls: string;
  label: string;
  value: number;
  min: number;
  max: number;
  valueText: string;
  onChange: (value: number) => void;
  vertical?: boolean;
}) {
  const drag = useRef<{ pointerId: number; position: number; value: number; unitsPerPixel: number } | null>(null);
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  const step = vertical ? 2 : keyboardStep;
  const position = (event: PointerEvent<HTMLDivElement>, cards: HTMLElement) => {
    const bounds = cards.getBoundingClientRect();
    return vertical ? event.clientX - bounds.left : event.clientY - bounds.top;
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };

  return <div className={vertical ? 'mp-width-handle' : 'mp-height-handle'} ref={ref} role="separator" tabIndex={0}
    aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-controls={controls}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={valueText}
    onPointerDown={(event) => {
      const cards = event.currentTarget.parentElement;
      if (event.button !== 0 || drag.current || !cards) return;
      const rows = Number(getComputedStyle(cards).getPropertyValue('--mp-card-rows')) || 1;
      // A height change applies to every stacked row. Width uses percentage points of the row.
      const unitsPerPixel = vertical ? 100 / Math.max(1, cards.clientWidth) : 1 / rows;
      drag.current = { pointerId: event.pointerId, position: position(event, cards), value, unitsPerPixel };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      const cards = event.currentTarget.parentElement;
      if (!start || start.pointerId !== event.pointerId || !cards) return;
      const change = Math.round((position(event, cards) - start.position) * start.unitsPerPixel);
      onChange(clamp(start.value + change));
    }}
    onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
    onKeyDown={(event) => {
      switch (event.key) {
        case vertical ? 'ArrowRight' : 'ArrowDown': onChange(clamp(value + step)); break;
        case vertical ? 'ArrowLeft' : 'ArrowUp': onChange(clamp(value - step)); break;
        case 'Home': onChange(min); break;
        case 'End': onChange(max); break;
        default: return;
      }
      event.preventDefault();
    }} />;
}
