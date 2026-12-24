import type { IPrimitivePaneView } from 'lightweight-charts';
import { positionMetrics, positionNames, type PositionDirection } from './niftyPositions';

interface Level { price: number; y: number }

export interface PositionFrame {
  direction: PositionDirection;
  left: number;
  right: number;
  entry: Level;
  stop?: Level;
  target?: Level;
}

interface PlotColors { surface: string; neutral: string; up: string; down: string }

function positionReadout({ direction, entry, stop, target }: PositionFrame, format: (price: number) => string) {
  if (!stop) return '';
  const metrics = target && positionMetrics({ direction, entry: entry.price, stop: stop.price, target: target.price });
  const risk = Math.abs(entry.price - stop.price);
  const riskPercent = metrics?.riskPercent ?? 100 * (risk / entry.price);
  const riskText = `Risk ${format(risk)} pts (${riskPercent.toFixed(2)}%)`;
  const prefix = `${positionNames[direction]} · ${riskText}`;
  return metrics ? `${prefix} · Reward ${format(metrics.reward)} pts (${metrics.rewardPercent.toFixed(2)}%) · Reward / risk ${metrics.ratio.toFixed(2)}:1` : prefix;
}

export function createPositionView(host: HTMLDivElement, leftOffset: () => number,
  read: () => { positions: PositionFrame[]; active?: PositionFrame }, getColors: () => PlotColors, format: (price: number) => string) {
  const layer = document.createElement('div');
  layer.className = 'mp-position-overlay';
  layer.hidden = true;
  const readout = document.createElement('div');
  readout.className = 'mp-position-readout';
  layer.append(readout);
  host.append(layer);

  const view: IPrimitivePaneView = {
    renderer: () => ({
      draw(target) {
        const { positions, active } = read();
        if (!positions.length && !active) { layer.hidden = true; return; }
        target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
          const colors = getColors();
          const frames = active ? [...positions, active] : positions;
          let activeText = '';
          for (const frame of frames) {
            const { left, right, entry, stop, target } = frame;
            const levels = [
              { name: 'Entry', level: entry, tint: colors.neutral },
              ...(stop ? [{ name: 'Stop', level: stop, tint: colors.down }] : []),
              ...(target ? [{ name: 'Target', level: target, tint: colors.up }] : []),
            ].sort((a, b) => a.level.y - b.level.y);
            const top = levels[0].level.y, bottom = levels[levels.length - 1].level.y;
            if (right < 0 || left >= width || bottom < 0 || top >= height) continue;
            context.save();
            context.globalAlpha = 0.09;
            for (const { level, tint } of levels) {
              if (level === entry) continue;
              context.fillStyle = tint;
              context.fillRect(left, Math.min(entry.y, level.y), right - left, Math.abs(entry.y - level.y));
            }
            context.globalAlpha = 1;
            context.font = '11px Segoe UI, Arial, sans-serif';
            context.textBaseline = 'middle';
            const labelHeight = 15;
            const visible = levels.filter(({ level: { y } }) => y >= 0 && y < height);
            let labelBottom = 0;
            visible.forEach(({ name, level: { price, y }, tint }, index) => {
              const label = `${name} ${format(price)}`;
              const labelWidth = Math.min(width, context.measureText(label).width + 8);
              const x = Math.max(0, Math.min(width - labelWidth, right + 6));
              const labelTop = Math.max(labelBottom, Math.min(y - labelHeight / 2, height - labelHeight * (visible.length - index)));
              context.fillStyle = colors.surface;
              context.fillRect(x, labelTop, labelWidth, labelHeight);
              context.fillStyle = tint;
              context.fillText(label, x + 4, labelTop + labelHeight / 2, Math.max(1, labelWidth - 8));
              labelBottom = labelTop + labelHeight;
            });
            context.restore();
            if (frame === active) activeText = positionReadout(frame, format);
          }

          layer.hidden = !activeText;
          if (!active || !activeText) return;
          layer.style.left = `${leftOffset()}px`;
          layer.style.width = `${width}px`;
          layer.style.height = `${height}px`;
          if (readout.textContent !== activeText) readout.textContent = activeText;
          const x = Math.max(0, Math.min(width - readout.offsetWidth, active.left));
          const levelY = [active.entry.y, active.stop?.y ?? active.entry.y, active.target?.y ?? active.entry.y];
          const above = Math.min(...levelY) - readout.offsetHeight - 6;
          const y = above >= 0 ? above : Math.max(...levelY) + 6;
          readout.style.transform = `translate(${x}px, ${Math.max(0, Math.min(height - readout.offsetHeight, y))}px)`;
        });
      },
    }),
  };
  return { view, destroy: () => layer.remove() };
}
