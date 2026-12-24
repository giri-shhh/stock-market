import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import { PriceActionEngine, type ActionEvent, type Market, type Trend } from '@/features/market-pulse/indicators/price-action/engine';
import type { Zone } from '@/features/market-pulse/indicators/price-action/zones';
import type { Options } from '@/features/market-pulse/indicators/price-action/settings';
import { pivot, type Swing } from '@/features/market-pulse/indicators/price-action/swings';
import type { NiftyCandle } from '@/features/market-pulse/indicators/niftyCandles';
import { clock, eventDate, formatValue } from '@/features/market-pulse/marketFormat';
import { candleTime } from './niftyIndicatorPlot';
import { descriptions } from './PriceActionControls';

interface Hit {
  x: number; y: number; w: number; h: number;
  detail: () => string;
}
const stamp = (time: number) => eventDate.format(time) + ' ' + clock.format(time) + ' IST';
const title = (word: string) => word[0] + word.slice(1).toLowerCase();
const names = { ...descriptions, EQH: 'Equal high', EQL: 'Equal low' };

export function createPriceActionPlot(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>,
  host: HTMLElement, market: Market, precision: number, trend: (value: Trend) => void) {
  const scale = chart.timeScale();
  const price = (n: number) => formatValue(n, precision);
  const tooltip = document.createElement('div');
  tooltip.className = 'mp-pa-tip';
  tooltip.hidden = true;
  const hits: Hit[] = [];
  const labels: Hit[] = [];
  let hovered: Hit | undefined;
  let engine: PriceActionEngine | undefined;
  let previousTrend: Trend | undefined;
  let visibleZones: Zone[] = [];
  let bars: readonly NiftyCandle[] = [];
  let repaint: (() => void) | undefined;
  let notice: ReturnType<typeof setTimeout> | undefined;

  function leave() {
    hovered = undefined;
    tooltip.hidden = true;
  }
  function hover(e: PointerEvent) {
    const rect = host.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const contains = (h: Hit) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h;
    let hit = labels.find(contains);
    for (let i = hits.length - 1; !hit && i >= 0; i--) if (contains(hits[i])) hit = hits[i];
    if (!hit || e.buttons) return leave();
    if (hit === hovered) return;
    hovered = hit;
    tooltip.textContent = hit.detail();
    tooltip.hidden = false;
    tooltip.style.left = Math.max(0, Math.min(x + 12, rect.width - tooltip.offsetWidth)) + 'px';
    tooltip.style.top = Math.max(0, y + tooltip.offsetHeight + 14 > rect.height ? y - tooltip.offsetHeight - 10 : y + 12) + 'px';
  }

  function draw(ctx: CanvasRenderingContext2D, width: number, height: number, foreground: boolean) {
    if (!engine || !bars.length) return;
    const { settings: s, state } = engine;
    const { swings, events } = state;
    const range = scale.getVisibleRange();
    if (!range) return;
    const from = Math.max(bars[0].start, Number(range.from) * 1000);
    const to = Number(range.to) * 1000;
    const latest = bars.at(-1)!;
    const x = (time: number) => time < bars[0].start ? -1 : scale.timeToCoordinate(candleTime(time)) ?? -1;
    const y = (value: number) => series.priceToCoordinate(value) ?? -100;
    const dash = s.style === 'Dashed' ? [7, 5] : s.style === 'Dotted' ? [2, 4] : [];
    const spacing = scale.options().barSpacing;
    const gap = s.spacing + Math.max(0, 6 - spacing) * 3;
    const font = s.font;
    let budget = s.limit;
    // Only inspect candles whose horizontal footprints intersect this label.
    function coversWick(left: number, right: number, top: number, bottom: number) {
      let lo = 0, hi = bars.length;
      const half = Math.max(1, spacing * 0.35);
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (x(bars[mid].start) < left - half) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < bars.length && x(bars[i].start) <= right + half; i++) {
        if (y(bars[i].high) <= bottom && y(bars[i].low) >= top) return true;
      }
      return false;
    }
    ctx.save();
    ctx.font = '600 ' + font + 'px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (foreground) labels.length = 0;
    else hits.length = 0;

    function line(a: number, b: number, top: number, bottom: number, color: string, pattern = dash, weight = s.width) {
      if (foreground || b < 0 || a > width) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.setLineDash(pattern);
      ctx.beginPath();
      ctx.moveTo(a, top);
      ctx.lineTo(b, bottom);
      ctx.stroke();
    }
    function label(text: string, center: number, row: number, color: string, detail: Hit['detail'], offset = 0, marker = false) {
      if (!foreground || center < 0 || center > width || row < 0 || row > height) return;
      const w = Math.ceil(ctx.measureText(text).width) + 4;
      const h = font + 4 + (marker ? 10 : 0);
      const left = Math.max(0, Math.min(center - w / 2, width - w));
      for (let step = 0; step <= (offset ? 4 : 0); step++) {
        const top = row - h / 2 + offset * step * 8;
        if (top < 0 || top + h > height || labels.some(box => box.x < left + w + gap && box.x + box.w + gap > left
          && box.y < top + h + 1 && box.y + box.h + 1 > top)) continue;
        if (coversWick(left, left + w, top, top + h)) continue;
        labels.push({ x: left, y: top, w, h, detail });
        ctx.fillStyle = color;
        if (marker) {
          const tip = offset > 0 ? top : top + h;
          ctx.beginPath();
          ctx.moveTo(center, tip);
          ctx.lineTo(center - 5, tip + offset * 8);
          ctx.lineTo(center + 5, tip + offset * 8);
          ctx.fill();
        }
        ctx.fillText(text, left + w / 2, top + h / 2 + (marker ? 5 * offset : 0));
        break;
      }
    }

    for (const zone of visibleZones) {
      if (zone.start > to || latest.start < from) continue;
      const support = zone.role === 'SUPPORT';
      const color = support ? s.floor : s.ceiling;
      const top = y(zone.upper), bottom = y(zone.lower);
      const a = Math.max(0, x(zone.start)), b = Math.min(width, x(latest.start) + spacing / 2);
      if (top > height || bottom < 0 || b <= a || bottom - top > height / 4) continue;
      const name = title(zone.role);
      const detail = () => [name + ' Zone', 'Range   ' + price(zone.lower) + ' – ' + price(zone.upper),
        'Touches   ' + zone.touches.length, 'Last tested   ' + stamp(state.bars[zone.last].start),
        'Strength   ' + (zone.strength >= 6 ? 'Strong' : zone.strength >= 4 ? 'Moderate' : 'Weak'),
        'Status   ' + title(zone.status)].join('\n');
      if (!foreground) {
        ctx.fillStyle = color;
        ctx.globalAlpha = s.opacity / 100;
        ctx.fillRect(a, top, b - a, bottom - top);
        ctx.globalAlpha = 0.38;
        line(a, b, top, top, color, [], 1);
        line(a, b, bottom, bottom, color, [], 1);
        ctx.globalAlpha = 1;
        hits.push({ x: a, y: top, w: b - a, h: Math.max(4, bottom - top), detail });
      } else if (b - a > 80) {
        const right = b - ctx.measureText(name).width / 2 - 6;
        const before = labels.length;
        if (support) label(name, right, bottom - font / 2 - 3, color, detail, 1);
        if (labels.length === before) label(name, right, top - font / 2 - 4, color, detail, -1);
        if (labels.length === before) label(name, right, bottom + font / 2 + 4, color, detail, 1);
      }
    }

    const seen = new Set<string>();
    const { extensions } = state;
    for (let i = events.length - 1; i >= 0 && budget; i--) {
      const e = events[i];
      if (e.time < from && !s.extend) break;
      const end = extensions.get(e.id);
      if (e.time < from && (!end || end < from)) continue;
      if (e.zoneId || e.type === 'TREND_CHANGED') continue;
      const retest = !!e.structureEventId, sweep = e.type.endsWith('SWEEP'), change = e.type.endsWith('CHOCH');
      if (!(retest ? s.retests : sweep ? s.sweeps : change ? s.choch : s.bos)) continue;
      if (!s.history && seen.has(e.type)) continue;
      seen.add(e.type);
      if ((e.startTime ?? e.time) > to) continue;
      budget--;
      const up = e.direction === 'BULLISH';
      const color = retest ? up ? '#00ED68' : '#FF545B' : sweep ? s.sweep : change ? s.change : up ? s.bullBreak : s.bearBreak;
      const text = retest ? 'Retest' : sweep ? 'Sweep' : change ? 'CHoCH' : 'BOS';
      const detail = () => [title(e.direction!) + ' ' + (change ? descriptions.CHoCH : text === 'BOS' ? descriptions.BOS : text),
        'Level   ' + price(e.level), 'Close   ' + price(e.price), 'Time   ' + stamp(e.time), 'Timeframe   ' + e.timeframe,
        'Previous trend   ' + title(e.previousTrend), 'Confirmed   ' + stamp(e.confirmedAt)].join('\n');
      const b = x(e.time), a = x(e.startTime ?? e.time), row = y(e.level);
      if (!retest && (!sweep || s.sweepLine)) {
        line(a, b, row, row, color, sweep ? [2, 4] : dash);
        if (!foreground) hits.push({ x: a, y: row - 4, w: b - a, h: 8, detail });
        if (end && s.extend) line(b, x(end), row, row, color, [2, 4], 1);
      }
      if (e.time < from) continue;
      if (retest || sweep) {
        const sign = up ? 1 : -1;
        label(text, b, y(e.wick) + sign * (font / 2 + (retest ? 13 : 9)), color, detail, sign, retest);
      } else {
        const sign = up ? -1 : 1;
        label(text, (Math.max(0, a) + Math.min(width, b)) / 2, row + sign * (font / 2 + 5), color, detail, sign);
      }
    }

    function swingDetail(point: Swing) {
      const difference = point.price - point.previous!;
      return [names[point.type!], 'Price   ' + price(point.price), 'Previous ' + (point.high ? 'high' : 'low') + '   ' + price(point.previous!),
        'Difference   ' + (difference > 0 ? '+' : '') + price(difference), 'Pivot   ' + stamp(point.time),
        'Confirmed   ' + stamp(point.confirmedAt)].join('\n');
    }
    for (let i = swings.length - 1; i >= 0 && budget; i--) {
      const point = swings[i];
      if (point.time < from) break;
      const previous = swings[i - 1];
      if (s.zigzag && (s.history || i >= swings.length - 2) && !foreground && previous && previous.index < point.index && previous.time <= to && previous.time >= bars[0].start) {
        line(x(previous.time), x(point.time), y(previous.price), y(point.price),
          (point.price > previous.price ? s.up : s.down) + '66', [4, 4], 1);
      }
      if (!s.swings && s.zigzag) budget--;
      if (point.time > to || !s.swings || !point.type || (!s.history && i < swings.length - 2)) continue;
      const equal = point.type.startsWith('EQ');
      if (equal && !s.equal) continue;
      budget--;
      const sign = point.high ? -1 : 1;
      label(point.type, x(point.time), y(point.price) + sign * (font / 2 + 10),
        equal ? '#FBBF24' : point.type.startsWith('H') ? s.up : s.down, () => swingDetail(point), sign);
    }
    if (foreground && s.provisional && latest.start <= to) {
      for (const high of [true, false]) {
        if (!pivot(bars, bars.length - 1, high, s, market.tick)) continue;
        label(high ? 'H?' : 'L?', x(latest.start), y(high ? latest.high : latest.low) + (high ? -16 : 16),
          '#94a3b8', () => 'Provisional · awaiting right bars');
      }
    }
    ctx.restore();
  }

  const views: IPrimitivePaneView[] = [false, true].map(foreground => ({
    zOrder: () => foreground ? 'top' : 'bottom',
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize }) => draw(context, mediaSize.width, mediaSize.height, foreground));
      },
    }),
  }));
  const primitive: ISeriesPrimitive = {
    attached: ({ requestUpdate }) => { repaint = requestUpdate; },
    detached: () => { repaint = undefined; },
    paneViews: () => views,
  };
  const alert = document.createElement('div');
  alert.className = 'mp-pa-notice';
  alert.setAttribute('role', 'status');
  alert.hidden = true;
  function notify(event: ActionEvent) {
    host.dispatchEvent(new CustomEvent('price-action', { detail: event, bubbles: true }));
    alert.textContent = event.instrument + ' · ' + event.timeframe + ' · ' + event.type.replaceAll('_', ' ') + ' · ' + price(event.price);
    alert.hidden = false;
    clearTimeout(notice);
    notice = setTimeout(() => { alert.hidden = true; }, 4500);
  }
  function destroy() {
    if (!engine) return;
    series.detachPrimitive(primitive);
    host.removeEventListener('pointermove', hover);
    host.removeEventListener('pointerleave', leave);
    clearTimeout(notice);
    leave();
    alert.hidden = true;
    alert.remove();
    tooltip.remove();
    labels.length = hits.length = 0;
    engine = undefined;
    visibleZones = [];
    bars = [];
  }
  return {
    sync(options: Options | undefined, warmup: NiftyCandle[], candles: NiftyCandle[]) {
      if (!options) return destroy();
      if (!engine) {
        host.append(tooltip, alert);
        host.addEventListener('pointermove', hover);
        host.addEventListener('pointerleave', leave);
        series.attachPrimitive(primitive);
      }
      if (engine?.settings !== options) {
        engine = new PriceActionEngine(market, options);
        visibleZones = [];
      }
      bars = candles;
      const prior = engine.state;
      const length = prior.bars.length;
      const result = engine.sync(warmup.length ? warmup.concat(candles) : candles, options.notify ? notify : undefined);
      if (prior !== result || length !== result.bars.length) {
        const last = result.bars.at(-1);
        visibleZones = last && result.atr ? result.zones.visible(last.close, result.atr, options) : [];
      }
      if (previousTrend !== result.trend) trend(result.trend);
      previousTrend = result.trend;
      repaint?.();
    },
    destroy,
  };
}
