import type { IPrimitivePaneView, UTCTimestamp } from 'lightweight-charts';
import { formatSigned } from '@/features/market-pulse/marketFormat';
import type { DrawingAnchor, DrawingPoint } from './niftyTrendLines';

export function rulerMeasurement([a, b]: [DrawingAnchor, DrawingAnchor], indices: ReadonlyMap<UTCTimestamp, number>, precision: number) {
  const first = indices.get(a.time), second = indices.get(b.time);
  if (first === undefined || second === undefined) return;
  const change = b.price - a.price;
  const percent = a.price === 0 ? '—' : `${formatSigned(100 * change / a.price)}%`;
  const bars = Math.abs(second - first);
  return {
    text: `${formatSigned(change, precision)} pts · ${percent} · ${bars} ${bars === 1 ? 'bar' : 'bars'}`,
    direction: change > 0 ? 'up' : change < 0 ? 'down' : 'neutral',
  } as const;
}

type RulerReadout = NonNullable<ReturnType<typeof rulerMeasurement>> & { points: [DrawingPoint, DrawingPoint]; complete: boolean };

export function createRulerView(host: HTMLDivElement, leftOffset: () => number, read: () => RulerReadout | undefined,
  color: (direction: RulerReadout['direction']) => string) {
  const layer = document.createElement('div');
  layer.className = 'mp-ruler-overlay';
  layer.hidden = true;
  const label = document.createElement('div');
  label.className = 'mp-ruler-readout';
  label.setAttribute('role', 'status');
  layer.append(label);
  host.append(layer);

  const view: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw(target) {
        const measurement = read();
        if (!measurement) { layer.hidden = true; return; }
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const { width, height } = mediaSize;
          const { points: [a, b], text, direction, complete } = measurement;
          const spanX = Math.max(2, Math.abs(b.x - a.x));
          const spanY = Math.max(2, Math.abs(b.y - a.y));
          const left = (a.x + b.x - spanX) / 2;
          const top = (a.y + b.y - spanY) / 2;
          if (left >= width || left + spanX <= 0 || top >= height || top + spanY <= 0) {
            layer.hidden = true;
            return;
          }

          const tint = color(direction);
          context.save();
          context.globalAlpha = 0.13;
          context.fillStyle = tint;
          context.fillRect(left, top, spanX, spanY);
          context.restore();

          layer.hidden = false;
          layer.style.left = `${leftOffset()}px`;
          layer.style.width = `${width}px`;
          layer.style.height = `${height}px`;
          label.style.color = tint;
          label.setAttribute('aria-live', complete ? 'polite' : 'off');
          if (label.textContent !== text) label.textContent = text;
          const margin = 5;
          const { offsetWidth, offsetHeight } = label;
          const x = b.x + offsetWidth + 2 * margin <= width ? b.x + margin : b.x - offsetWidth - margin;
          const y = b.y - offsetHeight - margin >= 0 ? b.y - offsetHeight - margin : b.y + margin;
          label.style.transform = `translate(${Math.max(0, Math.min(width - offsetWidth, x))}px, ${Math.max(0, Math.min(height - offsetHeight, y))}px)`;
        });
      },
    }),
  };
  return { view, destroy: () => layer.remove() };
}
