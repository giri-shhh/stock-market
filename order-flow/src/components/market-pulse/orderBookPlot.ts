import { HistogramSeries, LineStyle, type IChartApi, type IPrimitivePaneView, type ISeriesApi,
  type ISeriesPrimitive, type MouseEventParams, type UTCTimestamp } from 'lightweight-charts';
import { askColor, bidColor, summarize, type Book, type BookFeed, type Level } from '@/features/market-pulse/orderBook';
import type { BookSettings } from '@/features/market-pulse/indicators/bookSettings';
import { candleTime } from './niftyIndicatorPlot';

type Bar = { start: number };
type Cell = { book: Book; start: number; peak: number };
type Column = { left: number; right: number; book: Book };
type Hit = { left: number; right: number; y: number; level: Level; side: string; timestamp: number };
const sides = ['bids', 'asks'] as const;
const color = (side: typeof sides[number]) => side === 'bids' ? bidColor : askColor;
const label = (side: typeof sides[number]) => side === 'bids' ? 'Bid' : 'Ask';

function peak(book: Book) {
  let max = 0;
  for (const side of sides) for (const level of book[side]) max = Math.max(max, level.quantity);
  return max;
}

// Only existing candle times enter the native series. Never extend a book across missing bars.
export function alignBooks(bars: readonly Bar[], duration: number, books: Iterable<Book>) {
  const cells: Cell[] = [];
  const last = new Map<UTCTimestamp, Book>();
  let index = 0;
  for (const book of books) {
    while (bars[index + 1]?.start <= book.timestamp) index++;
    const start = bars[index]?.start;
    if (start == null || book.timestamp < start || book.timestamp >= start + duration) continue;
    cells.push({ book, start, peak: peak(book) });
    last.set(candleTime(start), book);
  }
  return { cells, last };
}

export function createOrderBookPlot(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>,
  host: HTMLElement, feed: BookFeed, settings: BookSettings, duration: number, precision: number) {
  let bars: readonly Bar[] = [];
  let cells: Cell[] = [];
  let columns: Column[] = [];
  let profile: Hit[] = [];
  let repaint: (() => void) | undefined;
  let selected: number | undefined;
  let values = new Map<UTCTimestamp, number | undefined>();
  let disposed = false;
  const tooltip = document.createElement('div');
  tooltip.className = 'mp-book-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  host.append(tooltip);

  function draw(ctx: CanvasRenderingContext2D, width: number, height: number, foreground: boolean) {
    const scale = chart.timeScale();
    const prices = new Map<number, number | null>();
    const priceY = (price: number) => {
      if (!prices.has(price)) prices.set(price, series.priceToCoordinate(price));
      return prices.get(price);
    };
    ctx.save();
    if (!foreground) {
      columns = [];
      const range = scale.getVisibleRange();
      if (settings.heatmap && range && typeof range.from === 'number' && typeof range.to === 'number') {
        const spacing = scale.options().barSpacing;
        const bucket = Math.min(settings.seconds * 1000, duration);
        const band = spacing * bucket / duration;
        let max = 1;
        const start = range.from * 1000, end = range.to * 1000;
        for (const cell of cells) if (cell.start >= start && cell.start <= end) max = Math.max(max, cell.peak);
        let projected: number | undefined;
        let x: number | null = null;
        for (const cell of cells) {
          if (cell.start < start || cell.start > end) continue;
          if (cell.start !== projected) {
            projected = cell.start;
            x = scale.timeToCoordinate(candleTime(projected));
          }
          if (x == null) continue;
          const { book } = cell;
          const offset = Math.floor((book.timestamp - cell.start) / bucket);
          const left = x - spacing / 2 + offset * band;
          const right = left + Math.max(1, band);
          columns.push({ left, right, book });
          for (const side of sides) {
            ctx.fillStyle = color(side);
            for (const level of book[side]) {
              const y = priceY(level.price);
              if (y == null || y < 0 || y > height) continue;
              ctx.globalAlpha = (settings.intensity / 100) * Math.sqrt(level.quantity / max) * Math.min(1, band);
              ctx.fillRect(left, y - 1.5, right - left, 3);
            }
          }
        }
      }
    } else {
      profile = [];
      const { status, book } = feed.getSnapshot();
      if (book && status === 'Live' && (settings.profile || settings.walls)) {
        const max = peak(book);
        const totals = summarize(book);
        const profileWidth = Math.min(110, width * 0.16);
        for (const side of sides) {
          let wall: Level | undefined;
          for (const level of book[side]) {
            const y = priceY(level.price);
            if (y == null || y < 0 || y > height) continue;
            if (settings.profile) {
              const size = Math.max(1, level.quantity / max * profileWidth);
              ctx.fillStyle = color(side) + 'ac';
              ctx.fillRect(width - size, y - 1.5, size, 3);
              profile.push({ left: width - size, right: width, y, level, side: label(side), timestamp: book.timestamp });
            }
            if (settings.walls && 100 * level.quantity >= totals[side] * settings.threshold
              && level.quantity > (wall?.quantity ?? 0)) wall = level;
          }
          if (!wall) continue;
          const y = priceY(wall.price)!;
          const text = `${label(side)} wall  ${wall.price.toFixed(precision)} · ${wall.quantity.toLocaleString('en-US')}`;
          ctx.font = '600 11px system-ui';
          const size = ctx.measureText(text).width + 12;
          const left = Math.max(2, width - size - (settings.profile ? profileWidth : 0) - 8);
          const top = Math.max(1, Math.min(height - 20, y + (side === 'asks' ? -29 : 10)));
          ctx.strokeStyle = color(side);
          ctx.beginPath();
          ctx.moveTo(left + size - 10, top + 9);
          ctx.lineTo(width - 4, y);
          ctx.stroke();
          ctx.fillStyle = '#13191bef';
          ctx.fillRect(left, top, size, 18);
          ctx.strokeRect(left, top, size, 18);
          ctx.fillStyle = color(side);
          ctx.fillText(text, left + 6, top + 13);
        }
      }
    }
    ctx.restore();
  }

  const views: IPrimitivePaneView[] = [false, true].map(foreground => ({
    zOrder: () => foreground ? 'top' : 'bottom',
    renderer: () => ({ draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) =>
      draw(context, mediaSize.width, mediaSize.height, foreground)) }),
  }));
  const primitive: ISeriesPrimitive = {
    attached: ({ requestUpdate }) => { repaint = requestUpdate; },
    paneViews: () => views,
  };
  series.attachPrimitive(primitive);
  const pane = settings.imbalance ? chart.addPane() : undefined;
  const obi = pane?.addSeries(HistogramSeries, {
    priceLineVisible: false, lastValueVisible: false, base: 0,
    autoscaleInfoProvider: () => ({ priceRange: { minValue: -1, maxValue: 1 } }),
  });
  if (obi && pane) {
    pane.setStretchFactor(0.3);
    obi.createPriceLine({ price: 0, color: '#84929c', lineStyle: LineStyle.Dashed, axisLabelVisible: true });
    const title: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({ draw: target => target.useMediaCoordinateSpace(({ context: ctx }) => {
        const time = selected ?? candleTime(bars.at(-1)?.start ?? 0);
        const value = values.get(time as UTCTimestamp);
        ctx.font = '600 11px system-ui';
        ctx.fillStyle = getComputedStyle(host).getPropertyValue('--mp-text');
        ctx.fillText('Order Book Imbalance', 8, 15);
        ctx.fillStyle = value == null ? '#89959f' : value < 0 ? askColor : bidColor;
        const empty = !values.size && feed.getSnapshot().status !== 'Loading' ? 'No recorded depth in view' : '—';
        ctx.fillText(value == null ? empty : (value > 0 ? '+' : '') + value.toFixed(2), 142, 15);
      }) }),
    };
    obi.attachPrimitive({ paneViews: () => [title] });
  }

  function hover({ paneIndex, point: crosshair, sourceEvent, time }: MouseEventParams) {
    const point = sourceEvent ? { x: sourceEvent.localX, y: sourceEvent.localY } : crosshair;
    const next = typeof time === 'number' ? time : undefined;
    if (selected !== next) {
      selected = next;
      if (obi) repaint?.();
    }
    tooltip.hidden = true;
    if (!point || paneIndex !== 0) return;
    let match: Hit | undefined;
    let distance = 5;
    for (const column of columns) {
      if (column.left > point.x) break;
      if (column.right < point.x) continue;
      for (const side of sides) for (const level of column.book[side]) {
        const y = series.priceToCoordinate(level.price);
        if (y == null || Math.abs(point.y - y) > distance) continue;
        match = { ...column, y, level, side: label(side), timestamp: column.book.timestamp };
        distance = Math.abs(point.y - y);
      }
    }
    for (const hit of profile) {
      if (point.x < hit.left || point.x > hit.right || Math.abs(point.y - hit.y) > distance) continue;
      match = hit;
      distance = Math.abs(point.y - hit.y);
    }
    if (!match) return;
    const { side, level, timestamp } = match;
    tooltip.textContent = `${side} ${level.price.toFixed(precision)} · Qty ${level.quantity.toLocaleString('en-US')}\n` +
      new Date(timestamp).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';
    tooltip.hidden = false;
    tooltip.style.left = Math.max(0, Math.min(point.x + 12, host.clientWidth - tooltip.offsetWidth)) + 'px';
    tooltip.style.top = Math.max(0, point.y - tooltip.offsetHeight - 10) + 'px';
  }
  chart.subscribeCrosshairMove(hover);

  function refresh() {
    // Most frames only replace the open bucket. Reproject history on a time-axis change or history merge.
    const { book, status } = feed.getSnapshot();
    const tail = cells.at(-1);
    if ((status === 'Live' || status === 'Empty') && book && tail && cells.length === feed.samples.size
      && book.timestamp >= tail.book.timestamp && book.timestamp < tail.start + duration
      && Math.floor(tail.book.timestamp / (settings.seconds * 1000)) === Math.floor(book.timestamp / (settings.seconds * 1000))) {
      tail.book = book;
      tail.peak = peak(book);
      const time = candleTime(tail.start);
      const value = summarize(book).imbalance;
      if (obi && values.get(time) !== value) {
        obi.update(value == null ? { time } : { time, value, color: value < 0 ? askColor : bidColor });
        values.set(time, value);
      }
      repaint?.();
      return;
    }
    const aligned = alignBooks(bars, duration, feed.samples.values());
    cells = aligned.cells;
    if (obi) {
      const next = new Map<UTCTimestamp, number | undefined>();
      const data = Array.from(aligned.last, ([time, book]) => {
        const value = summarize(book).imbalance;
        next.set(time, value);
        return value == null ? { time } : { time, value, color: value < 0 ? askColor : bidColor };
      });
      const lastRow = data.at(-1);
      if (!lastRow || next.size !== values.size || data.some(row => !values.has(row.time)
        || (row !== lastRow && values.get(row.time) !== next.get(row.time)))) obi.setData(data);
      else if (values.get(lastRow.time) !== next.get(lastRow.time)) obi.update(lastRow);
      values = next;
    }
    repaint?.();
  }
  const release = feed.subscribe(refresh);
  return {
    sync(candles: readonly Bar[]) {
      if (bars.length !== candles.length || bars.some((bar, index) => bar.start !== candles[index].start)) {
        bars = candles;
        cells = [];
        refresh();
      }
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      release();
      chart.unsubscribeCrosshairMove(hover);
      series.detachPrimitive(primitive);
      if (obi) chart.removeSeries(obi);
      tooltip.remove();
    },
  };
}
