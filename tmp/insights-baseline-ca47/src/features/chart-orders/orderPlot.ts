import { createSeriesMarkers, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi,
  type MouseEventParams, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import { colors, stack, type Execution, type Row } from './orders';

export function executionGroups(trades: Execution[], starts: number[], duration: number) {
  const groups = new Map<string, Execution[]>();
  for (const trade of trades) {
    const time = Date.parse(trade.time);
    let lo = 0, hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    const start = starts[lo - 1];
    if (start == null || time >= start + duration) continue;
    const key = 'execution:' + start + ':' + trade.side;
    const group = groups.get(key) ?? [];
    group.push(trade);
    groups.set(key, group);
  }
  return groups;
}

export class OrderPlot {
  private native = new Map<string, IPriceLine>();
  private markers?: ReturnType<typeof createSeriesMarkers<Time>>;
  private groups = new Map<string, Execution[]>();
  private markerKey = '';
  private frame = 0;
  private disposed = false;
  private rows: Row[] = [];
  private root?: HTMLElement;
  private primitive = { updateAllViews: () => this.schedule() };
  private click = (event: MouseEventParams) => {
    const executions = this.groups.get(String(event.hoveredInfo?.objectId ?? event.hoveredObjectId));
    if (executions && event.point) this.inspect?.(executions, event.point.x, event.point.y);
  };
  inspect?: (trades: Execution[], x: number, y: number) => void;

  constructor(readonly chart: IChartApi, readonly series: ISeriesApi<'Candlestick'>, readonly host: HTMLElement) {
    series.attachPrimitive(this.primitive);
  }

  update(root: HTMLElement, rows: Row[], preview?: string) {
    if (this.disposed) return;
    this.root = root;
    this.rows = rows;
    for (const [id, line] of this.native) {
      if (rows.some(r => r.id === id)) continue;
      this.series.removePriceLine(line);
      this.native.delete(id);
    }
    for (const { id, price, color, pending } of rows) {
      const lineStyle = pending || preview === id ? LineStyle.Dashed : LineStyle.Solid;
      const line = this.native.get(id);
      if (!line) this.native.set(id, this.series.createPriceLine({ price, color, lineWidth: 1, lineStyle,
        axisLabelVisible: true, axisLabelColor: color, axisLabelTextColor: color === colors.position ? '#fff' : '#071016' }));
      else {
        const old = line.options();
        if (old.price !== price || old.lineStyle !== lineStyle || old.color !== color)
          line.applyOptions({ price, color, lineStyle, axisLabelColor: color });
      }
    }
    this.schedule();
  }

  executions(trades: Execution[], starts: number[], duration: number) {
    if (this.disposed) return;
    this.groups = executionGroups(trades, starts, duration);
    const markers: SeriesMarker<Time>[] = Array.from(this.groups, ([id, group]): SeriesMarker<Time> => {
      const side = group[0].side;
      return { id, time: Math.floor(Number(id.split(':')[1]) / 1000) as UTCTimestamp,
        position: side === 'BUY' ? 'belowBar' : 'aboveBar', shape: side === 'BUY' ? 'arrowUp' : 'arrowDown',
        color: colors[side], text: side[0] + (group.length > 1 ? ' ×' + group.length : ''), size: .7 };
    }).sort((a, b) => Number(a.time) - Number(b.time));
    const key = JSON.stringify(markers);
    if (key === this.markerKey) return;
    this.markerKey = key;
    if (this.markers) this.markers.setMarkers(markers);
    else if (markers.length) {
      this.chart.subscribeClick(this.click);
      this.markers = createSeriesMarkers(this.series, markers);
    }
  }

  fit() {
    if (!this.rows.length || this.disposed) return;
    const scale = this.series.priceScale();
    const range = scale.getVisibleRange();
    if (!range) return;
    const prices = this.rows.map(row => row.price);
    const min = Math.min(range.from, ...prices), max = Math.max(range.to, ...prices);
    if (min === range.from && max === range.to) return;
    const pad = (max - min) * .06;
    scale.setVisibleRange({ from: min - pad, to: max + pad });
  }

  private schedule() {
    if (this.frame || !this.root || !this.rows.length) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.root || this.disposed) return;
      const root = this.root;
      const { width, height } = this.chart.paneSize(0);
      Object.assign(root.style, { width: width + 'px', height: height + 'px', left: this.chart.priceScale('left').width() + 'px' });
      const layout = stack(this.rows.map(r => ({ id: r.id, y: this.series.priceToCoordinate(r.price) ?? -1 })), height);
      root.dataset.crowded = String(layout.length * 26 > height);
      if (root.dataset.crowded === 'false') root.scrollTop = 0;
      for (const node of root.querySelectorAll<HTMLElement>('[data-line]')) {
        const row = layout.find(r => r.id === node.dataset.line);
        node.hidden = !row;
        if (!row) continue;
        node.style.transform = 'translateY(' + (row.center - 12) + 'px)';
        node.style.setProperty('--offset', (row.y - row.center) + 'px');
        const item = this.rows.find(r => r.id === row.id);
        const entry = item?.position && this.series.priceToCoordinate(item.position.average);
        if (entry != null) {
          node.style.setProperty('--zone-top', (Math.min(entry, row.y) - row.center + 12) + 'px');
          node.style.setProperty('--zone-height', Math.abs(entry - row.y) + 'px');
        }
      }
    });
  }

  clear() {
    if (this.disposed) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.root = undefined;
    this.rows = [];
    this.native.forEach(line => this.series.removePriceLine(line));
    this.native.clear();
    if (this.markers) this.chart.unsubscribeClick(this.click);
    this.markers?.detach();
    this.markers = undefined;
    this.markerKey = '';
    this.groups.clear();
    this.inspect = undefined;
  }

  destroy() {
    this.clear();
    this.series.detachPrimitive(this.primitive);
    this.disposed = true;
  }
}
