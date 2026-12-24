import type { CandlestickData, IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from 'lightweight-charts';
import { describe, expect, it, vi } from 'vitest';
import { createNiftyDrawings, parseChartDrawings, trendBarTime, type ChartDrawing, type TrendLine } from './niftyTrendLines';

const time = (iso: string) => (Date.parse(iso) / 1000) as UTCTimestamp;
const minutes = [0, 5, 10, 15, 20].map((offset) => (time('2026-12-04T09:15:00+05:30') + 60 * offset) as UTCTimestamp);

const candle = (time: UTCTimestamp, prices = { high: 158, low: 80, open: 126, close: 112 }): CandlestickData<UTCTimestamp> =>
  ({ time, ...prices });

function setup(initialSlots = minutes, displayed = initialSlots, basePrice = 200, priceStep = 1) {
  const host = document.createElement('div');
  document.body.append(host);
  let primitive: ISeriesPrimitive | undefined;
  let drawings: ChartDrawing[] = [];
  let pan = 0;
  let spacing = 40;
  let slots = initialSlots;
  const captured = new Set<number>();
  host.setPointerCapture = (id) => { captured.add(id); };
  host.releasePointerCapture = (id) => { captured.delete(id); };
  host.hasPointerCapture = (id) => captured.has(id);
  const chart = {
    chartElement: () => host,
    paneSize: () => ({ width: 240, height: 180 }),
    priceScale: () => ({ width: () => 0 }),
    timeScale: () => ({
      options: () => ({ barSpacing: spacing }),
      coordinateToTime: (x: number) => slots[Math.round((x - 30 - pan) / spacing)] ?? null,
      timeToCoordinate: (time: UTCTimestamp) => 30 + slots.indexOf(time) * spacing + pan,
    }),
  } as unknown as IChartApi;
  const series = {
    priceToCoordinate: (price: number) => (basePrice - price) / priceStep,
    coordinateToPrice: (y: number) => basePrice - y * priceStep,
    options: () => ({ priceFormat: { type: 'price', precision: 2 } }),
    priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    attachPrimitive: (next: ISeriesPrimitive) => { primitive = next; },
    detachPrimitive: vi.fn(),
  } as unknown as ISeriesApi<'Candlestick'>;
  const onTool = vi.fn();
  const selection = vi.fn();
  const textAnchor = vi.fn();
  const drawing = createNiftyDrawings(chart, series, host, '5m', 'nifty-50', (change) => {
    drawings = change(drawings);
    drawing.sync(drawings);
  }, onTool, selection, textAnchor);
  const setCandles = (candles: CandlestickData<UTCTimestamp>[], projected: UTCTimestamp[] = []) => {
    const byTime = new Map(candles.map((point) => [point.time, point]));
    drawing.setPoints(slots.map((time) => byTime.get(time) ?? (projected.includes(time) ? { time, projected: true } : { time })));
  };
  setCandles(displayed.map((time) => candle(time)));
  const stroke = vi.fn();
  const context = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke, arc: vi.fn(), fill: vi.fn(),
    save: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), roundRect: vi.fn(), restore: vi.fn(), fillText: vi.fn(),
    measureText: (label: string) => ({ width: 6 * label.length }) };
  const paint = () => {
    for (const view of primitive?.paneViews?.() ?? []) view.renderer()?.draw({
      useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: chart.paneSize(0) }),
    } as Parameters<IPrimitivePaneRenderer['draw']>[0]);
  };
  const pointer = (action: string, x: number, y: number, target: Element = host, pointerType = 'mouse') =>
    target.dispatchEvent(new PointerEvent(action === 'lostpointercapture' ? action : `pointer${action}`, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, pointerId: 1, isPrimary: true, pointerType,
    }));
  const tap = (x: number, y: number, pointerType = 'mouse') => {
    pointer('down', x, y, host, pointerType);
    pointer('up', x, y, host, pointerType);
  };
  return { drawing, host, onTool, selection, tap, pointer, paint, context, stroke, captured, series, textAnchor, setCandles,
    drawings: () => drawings,
    lines: () => drawings.filter((drawing): drawing is TrendLine => 'anchors' in drawing && !('kind' in drawing)),
    rectangles: () => drawings.filter((drawing) => 'kind' in drawing && drawing.kind === 'rectangle'),
    brushes: () => drawings.filter((drawing) => 'kind' in drawing && drawing.kind === 'brush'),
    notes: () => drawings.filter((drawing) => 'kind' in drawing && drawing.kind === 'text'),
    retracements: () => drawings.filter((drawing) => 'kind' in drawing && drawing.kind === 'fibonacci'),
    positions: () => drawings.filter((drawing) => 'direction' in drawing),
    pan: (x: number) => { pan = x; },
    zoom: (value: number) => { spacing = value; },
    setTimes(next: UTCTimestamp[], candles = next) { slots = next; setCandles(candles.map((time) => candle(time))); },
    destroy: () => { drawing.destroy(); host.remove(); } };
}

describe('Nifty trend lines', () => {
  it('draws on future slots while keeping magnet snaps on actual candles', () => {
    const chart = setup();
    try {
      chart.setCandles(minutes.slice(0, 2).map((time) => candle(time)), minutes.slice(2));
      chart.drawing.setMagnet(true);
      chart.drawing.activate('rectangle');
      chart.tap(110, 42);
      chart.tap(190, 90);
      expect(chart.rectangles()[0].anchors).toEqual([
        { time: minutes[2], price: 158 }, { time: minutes[4], price: 110 },
      ]);
      chart.drawing.activate('long');
      chart.tap(110, 85);
      chart.tap(110, 120);
      chart.tap(190, 42);
      expect(chart.positions()[0]).toMatchObject({ startTime: minutes[2], endTime: minutes[4], entry: 115, target: 158 });
      chart.setCandles(minutes.slice(0, 3).map((time) => candle(time)), minutes.slice(3));
      chart.paint();
      expect(chart.context.fillRect).toHaveBeenCalledWith(110, 42, 80, 48);
      expect(chart.context.strokeRect).not.toHaveBeenCalled();
    } finally { chart.destroy(); }
  });

  it('projects original times onto coarser bars and leaves unloaded sessions outside the chart', () => {
    const coarse = [minutes[0], minutes[3]];
    expect(trendBarTime(minutes[2], coarse, '15m')).toBe(minutes[0]);
    expect(trendBarTime(minutes[2], minutes, '5m')).toBe(minutes[2]);
    const daily = time('2026-12-04T15:30:00+05:30');
    expect(trendBarTime(minutes[2], [daily], '1D')).toBe(daily);
    expect(trendBarTime(minutes[2], [time('2026-12-03T09:15:00+05:30')], '15m')).toBeUndefined();
  });

  it('previews, rejects coincident and out-of-pane points, and keeps the segment through a pan', () => {
    const chart = setup();
    try {
      chart.drawing.activate('trend');
      chart.tap(255, 25);
      expect(chart.onTool).toHaveBeenLastCalledWith('trend', 'Choose the first point.');
      chart.tap(30, 50, 'touch');
      chart.tap(30, 50, 'touch');
      expect(chart.onTool).toHaveBeenLastCalledWith('trend', 'Choose the second point.');
      expect(chart.lines()).toHaveLength(0);
      chart.pointer('move', 150, 90);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(30, 50);
      expect(chart.context.lineTo).toHaveBeenCalledWith(150, 90);
      chart.tap(150, 90, 'touch');
      expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
      expect(chart.lines()).toEqual([{ id: expect.any(String), instrument: 'nifty-50',
        anchors: [{ time: minutes[0], price: 150 }, { time: minutes[3], price: 110 }] }]);
      chart.pan(-60);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(-30, 50);
      expect(chart.context.lineTo).toHaveBeenCalledWith(90, 90);
      chart.drawing.activate('trend');
      chart.tap(90, 55);
      expect(chart.drawing.cancel()).toBe(true);
      expect(chart.lines()).toHaveLength(1);
    } finally {
      chart.destroy();
    }
    expect(chart.series.detachPrimitive).toHaveBeenCalledOnce();
  });

  it('captures handles, preserves the other endpoint, cancels edits, and erases only the targeted drawing', () => {
    const chart = setup();
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 50);
      chart.tap(150, 90);
      chart.drawing.activate('trend');
      chart.tap(30, 120);
      chart.tap(150, 40);
      chart.tap(50, 57);
      chart.paint();
      const handle = chart.host.querySelector<HTMLElement>('.mp-trend-handle')!;
      expect(handle).toBeVisible();
      const original = chart.lines()[0];
      chart.pointer('down', 30, 50, handle);
      chart.pointer('move', 70, 62);
      expect(chart.captured.has(1)).toBe(true);
      chart.pointer('cancel', 70, 62);
      expect(chart.lines()[0]).toBe(original);
      expect(chart.captured.size).toBe(0);
      chart.pointer('down', 30, 50, handle);
      chart.pointer('up', 70, 62);
      expect(chart.lines()[0]).toEqual({ ...original, anchors: [{ time: minutes[1], price: 138 }, original.anchors[1]] });
      expect(chart.drawing.deleteSelected()).toBe(true);
      expect(chart.lines()).toHaveLength(1);
      chart.drawing.activate('eraser');
      chart.tap(50, 60);
      expect(chart.lines()).toHaveLength(1);
      chart.tap(90, 80);
      expect(chart.lines()).toHaveLength(0);
      expect(chart.drawing.cancel()).toBe(true);
      expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
    } finally {
      chart.destroy();
    }
  });
});

describe('Line tools', () => {
  it.each([
    ['horizontalLine', [0, 100], [240, 100], [15, 100]],
    ['horizontalRay', [110, 100], [240, 100], [215, 100]],
    ['verticalLine', [110, 0], [110, 180], [110, 20]],
    ['crossLine', [0, 100], [240, 100], [110, 20]],
  ] as const)('previews and places %s with one tap, then edits and deletes it', (tool, start, end, hit) => {
    const chart = setup();
    try {
      chart.drawing.activate(tool);
      chart.pointer('move', 110, 100);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(...start);
      expect(chart.context.lineTo).toHaveBeenCalledWith(...end);
      expect(chart.drawings()).toHaveLength(0);
      chart.tap(110, 100, 'touch');
      expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
      expect(chart.drawings()[0]).toMatchObject({ kind: tool, anchor: { time: minutes[2], price: 100 } });
      if (tool === 'horizontalRay') {
        chart.tap(30, 100);
        expect(chart.drawing.deleteSelected()).toBe(false);
      }
      chart.tap(hit[0], hit[1]);
      chart.paint();
      const handles = chart.host.querySelectorAll<HTMLElement>('.mp-trend-handle:not([hidden])');
      expect(handles).toHaveLength(1);
      chart.pointer('down', 110, 100, handles[0]);
      chart.pointer('up', 150, 80);
      expect(chart.drawings()[0]).toMatchObject({ kind: tool, anchor: { time: minutes[3], price: 120 } });
      expect(parseChartDrawings(chart.drawings())).toEqual(chart.drawings());
      expect(chart.drawing.deleteSelected()).toBe(true);
      expect(chart.drawings()).toHaveLength(0);
    } finally { chart.destroy(); }
  });

  it('clips rays in their chosen direction and extended lines in both directions, including vertical lines', () => {
    const chart = setup();
    try {
      chart.drawing.activate('ray');
      chart.tap(150, 90);
      chart.tap(110, 70);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(150, 90);
      expect(chart.context.lineTo).toHaveBeenCalledWith(0, 15);
      chart.drawing.activate('eraser');
      chart.tap(190, 110);
      expect(chart.drawings()).toHaveLength(1);
      chart.tap(30, 30);
      expect(chart.drawings()).toHaveLength(0);
      chart.drawing.activate('extendedLine');
      chart.tap(70, 80);
      chart.tap(70, 120);
      chart.pan(40);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(110, 0);
      expect(chart.context.lineTo).toHaveBeenCalledWith(110, 180);
      chart.tap(110, 20);
      expect(chart.drawing.deleteSelected()).toBe(true);
    } finally { chart.destroy(); }
  });

  it.each(['infoLine', 'trendAngle'] as const)('updates %s measurements on preview, placement and zoom', (tool) => {
    const chart = setup();
    try {
      chart.drawing.activate(tool);
      chart.tap(30, 100);
      chart.pointer('move', 70, 60);
      chart.paint();
      expect(chart.context.fillText.mock.calls.map(([text]) => text)).toContain('45.00°');
      chart.tap(70, 60);
      chart.zoom(80);
      chart.context.fillText.mockClear();
      chart.paint();
      expect(chart.context.fillText.mock.calls.map(([text]) => text)).toEqual(tool === 'trendAngle' ? ['26.57°'] :
        ['+40.00 (+40.00%) · 4,000 ticks', '1 bar (5m) · 89 px', '26.57°']);
      expect(parseChartDrawings(chart.drawings())).toEqual(chart.drawings());
    } finally { chart.destroy(); }
  });

  it('loads saved rays and legacy trends while rejecting missing or invalid anchors', () => {
    const anchor = { time: minutes[1], price: 20 };
    const trend = { id: '1', instrument: 'nifty-50', anchors: [anchor, { time: minutes[2], price: 25 }] };
    const ray = { ...trend, id: '2', kind: 'ray' };
    expect(parseChartDrawings([trend, ray, { ...ray, anchors: [anchor] }, { ...ray, kind: 'verticalLine' },
      { ...ray, kind: 'crossLine', anchor: { ...anchor, price: NaN } }])).toEqual([trend, ray]);
  });
});

describe('Drawing Magnet', () => {
  it('snaps exactly 8 CSS pixels from a wick and leaves a point just outside the threshold free', () => {
    const chart = setup(minutes, minutes, 300, 2);
    try {
      chart.drawing.setMagnet(true);
      chart.drawing.activate('trend');
      chart.pointer('move', 34, 63);
      chart.paint();
      expect(chart.context.arc).toHaveBeenCalledWith(30, 71, 5, 0, Math.PI * 2);
      chart.pointer('leave', 34, -1);
      chart.context.arc.mockClear();
      chart.paint();
      expect(chart.context.arc).not.toHaveBeenCalled();
      chart.tap(34, 63, 'touch');
      chart.tap(150, 62.99);
      expect(chart.lines()[0].anchors).toEqual([{ time: minutes[0], price: 158 }, { time: minutes[3], price: 300 - 62.99 * 2 }]);
      const saved = chart.lines()[0];
      chart.drawing.setMagnet(false);
      chart.drawing.setMagnet(true);
      expect(chart.lines()[0]).toBe(saved);
    } finally { chart.destroy(); }
  });

  it.each([
    [{ high: 158, low: 142, open: 142, close: 158 }, 50, 158],
    [{ high: 190, low: 142, open: 158, close: 190 }, 50, 142],
    [{ high: 190, low: 110, open: 142, close: 158 }, 50, 142],
    [{ high: 190, low: 110, open: 142, close: 158 }, 45, 158],
  ])('chooses the nearest price with high, low, open, close precedence for %o', (prices, y, price) => {
    const chart = setup();
    try {
      chart.setCandles([candle(minutes[0], prices)]);
      chart.drawing.setMagnet(true);
      chart.drawing.activate('text');
      chart.tap(30, y);
      expect(chart.textAnchor).toHaveBeenCalledWith({ time: minutes[0], price });
    } finally { chart.destroy(); }
  });

  it('leaves whitespace free and resolves the revised candle when the gesture commits', () => {
    const chart = setup(minutes, [minutes[0]]);
    try {
      chart.drawing.setMagnet(true);
      chart.drawing.activate('trend');
      chart.pointer('move', 70, 45);
      chart.paint();
      expect(chart.context.arc).not.toHaveBeenCalled();
      chart.tap(70, 45);
      chart.pointer('move', 30, 45);
      chart.paint();
      expect(chart.context.arc).toHaveBeenCalledWith(30, 42, 5, 0, Math.PI * 2);
      chart.pointer('down', 30, 45);
      chart.setCandles([candle(minutes[0], { high: 162, low: 80, open: 126, close: 112 })]);
      chart.context.arc.mockClear();
      chart.paint();
      expect(chart.context.arc).toHaveBeenCalledWith(30, 38, 5, 0, Math.PI * 2);
      chart.pointer('up', 30, 45);
      expect(chart.lines()[0].anchors).toEqual([{ time: minutes[1], price: 155 }, { time: minutes[0], price: 162 }]);
      chart.context.arc.mockClear();
      chart.paint();
      expect(chart.context.arc).not.toHaveBeenCalled();
    } finally { chart.destroy(); }
  });

  it('keeps time and free placement for line observations without OHLC', () => {
    const chart = setup();
    try {
      chart.drawing.setPoints(minutes.map((time) => candle(time, { high: 158, low: 158, open: 158, close: 158 })), false);
      chart.drawing.setMagnet(true);
      chart.drawing.activate('rectangle');
      chart.tap(30, 45);
      chart.tap(70, 49);
      expect(chart.rectangles()[0].anchors).toEqual([{ time: minutes[0], price: 155 }, { time: minutes[1], price: 151 }]);
    } finally { chart.destroy(); }
  });

  it('snaps only the dragged rectangle corner and restores free placement with Magnet off', () => {
    const chart = setup();
    try {
      chart.drawing.activate('rectangle');
      chart.tap(30, 40);
      chart.tap(150, 140);
      chart.tap(70, 40);
      chart.paint();
      const handle = chart.host.querySelector('.mp-rectangle-handle[data-handle="a-a"]')!;
      const [, opposite] = chart.rectangles()[0].anchors;
      chart.drawing.setMagnet(true);
      chart.pointer('down', 30, 40, handle);
      chart.pointer('up', 70, 115);
      expect(chart.rectangles()[0].anchors).toEqual([{ time: minutes[1], price: 80 }, opposite]);
      chart.paint();
      chart.drawing.setMagnet(false);
      chart.pointer('down', 70, 120, handle);
      chart.pointer('up', 110, 115);
      expect(chart.rectangles()[0].anchors).toEqual([{ time: minutes[2], price: 85 }, opposite]);
    } finally { chart.destroy(); }
  });

  it('updates a captured anchor preview when a candle is revised', () => {
    const chart = setup();
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 65);
      chart.tap(150, 100);
      chart.tap(90, 82);
      chart.paint();
      const handle = chart.host.querySelector('.mp-trend-handle[data-handle="0"]')!;
      chart.drawing.setMagnet(true);
      chart.pointer('down', 30, 65, handle);
      chart.pointer('move', 70, 44);
      chart.setCandles([candle(minutes[1], { high: 161, low: 80, open: 126, close: 112 })]);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenLastCalledWith(70, 39);
      chart.pointer('up', 70, 44);
      expect(chart.lines()[0].anchors[0]).toEqual({ time: minutes[1], price: 161 });
    } finally { chart.destroy(); }
  });

  it('snaps position prices and keeps valid geometry on an invalid stop release', () => {
    const chart = setup();
    chart.setCandles(minutes.map((time, index) => candle(time, { high: 158, low: 80 - index * 5, open: 126, close: 112 })));
    try {
      chart.drawing.setMagnet(true);
      chart.drawing.activate('long');
      chart.tap(33, 72);
      chart.tap(73, 126);
      chart.tap(154, 45);
      const position = chart.positions()[0];
      expect(position).toMatchObject({ entry: 126, stop: 75, target: 158, startTime: minutes[0], endTime: minutes[3] });
      chart.paint();
      const handle = chart.host.querySelector('.mp-position-handle[data-handle="stop"]')!;
      chart.pointer('down', 90, 125, handle);
      chart.pointer('move', 190, 137);
      chart.pointer('up', 190, 45);
      expect(chart.positions()[0]).toEqual({ ...position, stop: 60 });
      chart.paint();
      chart.pointer('down', 90, 140, handle);
      chart.pointer('up', 30, 44);
      expect(chart.positions()[0]).toEqual({ ...position, stop: 60 });
      chart.paint();
      const width = chart.host.querySelector('.mp-position-handle[data-handle="end"]')!;
      chart.pointer('down', 150, 74, width);
      chart.pointer('up', 190, 44);
      expect(chart.positions()[0]).toEqual({ ...position, stop: 60, endTime: minutes[4] });
    } finally { chart.destroy(); }
  });

  it('snaps Fibonacci, Text and the temporary Ruler, and keeps Brush samples freehand', () => {
    const chart = setup();
    try {
      chart.drawing.setMagnet(true);
      chart.drawing.activate('fibonacci');
      chart.tap(34, 46);
      chart.tap(152, 116);
      expect(chart.retracements()[0].anchors).toEqual([{ time: minutes[0], price: 158 }, { time: minutes[3], price: 80 }]);
      chart.tap(70, 42);
      chart.paint();
      const handle = () => chart.host.querySelector('.mp-trend-handle[data-handle="0"]')!;
      chart.pointer('down', 30, 42, handle());
      chart.pointer('up', 73, 70);
      expect(chart.retracements()[0].anchors[0]).toEqual({ time: minutes[1], price: 126 });
      chart.drawing.activate('text');
      chart.tap(150, 45);
      expect(chart.textAnchor).toHaveBeenCalledWith({ time: minutes[3], price: 158 });
      chart.drawing.addText(chart.textAnchor.mock.lastCall?.[0], 'Wick high');
      chart.tap(150, 42);
      chart.paint();
      chart.pointer('down', 150, 42, handle());
      chart.pointer('up', 190, 116);
      expect(chart.notes()[0].anchor).toEqual({ time: minutes[4], price: 80 });
      chart.drawing.activate('brush');
      chart.pointer('down', 34, 46);
      chart.pointer('up', 150, 116);
      expect(chart.brushes()[0].paths[0][0]).toEqual({ time: minutes[0], price: 154, offset: 0.1 });
      chart.drawing.setFlags({ hidden: true, locked: true });
      chart.drawing.activate('ruler');
      chart.tap(30, 46, 'touch');
      chart.tap(150, 116, 'touch');
      chart.paint();
      const readout = chart.host.querySelector('.mp-ruler-readout');
      expect(readout).toHaveTextContent(/78\.00 pts/);
      chart.pointer('down', 30, 42, handle());
      chart.pointer('up', 70, 72);
      chart.paint();
      expect(readout).toHaveTextContent(/46\.00 pts/);
    } finally { chart.destroy(); }
  });
});

describe('Drawing management', () => {
  it('keeps locked drawings selectable, cancels a captured resize, and blocks Eraser and deletion', () => {
    const chart = setup();
    try {
      chart.drawing.activate('rectangle');
      chart.tap(30, 40);
      chart.tap(150, 120);
      chart.tap(70, 40);
      chart.paint();
      const saved = chart.rectangles()[0];
      const handle = chart.host.querySelector('.mp-rectangle-handle[data-handle="a-a"]')!;
      chart.pointer('down', 30, 40, handle);
      chart.pointer('move', 70, 55);
      expect(chart.captured.size).toBe(1);
      chart.drawing.setFlags({ hidden: false, locked: true });
      expect(chart.captured.size).toBe(0);
      chart.pointer('up', 70, 55);
      chart.paint();
      expect(handle).not.toBeVisible();
      expect(chart.rectangles()).toEqual([saved]);
      chart.drawing.activate('eraser');
      chart.tap(70, 40);
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      expect(chart.drawing.deleteSelected()).toBe(false);
      chart.drawing.setFlags({ hidden: false, locked: false });
      expect(chart.drawing.deleteSelected()).toBe(true);
      expect(chart.drawing.deleteSelected()).toBe(false);
      expect(chart.rectangles()).toHaveLength(0);
    } finally { chart.destroy(); }
  });

  it('hides saved drawings from rendering and hit testing while keeping Ruler available', () => {
    const chart = setup();
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 60);
      chart.tap(150, 60);
      chart.tap(70, 60);
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      chart.drawing.setFlags({ hidden: true, locked: true });
      expect(chart.selection).toHaveBeenLastCalledWith(false);
      chart.selection.mockClear();
      chart.tap(70, 60);
      chart.paint();
      expect(chart.selection).not.toHaveBeenCalled();
      expect(chart.context.lineTo).not.toHaveBeenCalled();
      expect(chart.drawing.deleteSelected()).toBe(false);
      chart.drawing.activate('ruler');
      chart.tap(30, 70);
      chart.tap(150, 80);
      chart.paint();
      expect(chart.host.querySelector('.mp-ruler-readout')).toBeVisible();
      chart.drawing.setFlags({ hidden: false, locked: true });
      chart.tap(70, 60);
      chart.paint();
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      expect(chart.host.querySelector('.mp-ruler-readout')).toBeVisible();
      expect(chart.lines()).toHaveLength(1);
    } finally { chart.destroy(); }
  });
});

describe('Nifty Brush', () => {
  it('retains fractional positions and reversals and erases by the middle of a segment', () => {
    const chart = setup();
    try {
      chart.drawing.activate('brush');
      chart.pointer('down', 38, 50);
      chart.pointer('move', 146, 50);
      chart.pointer('move', 104, 85);
      chart.pointer('up', 34, 80);
      expect(chart.brushes()).toHaveLength(1);
      expect(chart.brushes()[0].paths[0].map(({ time }) => time)).toEqual([minutes[0], minutes[3], minutes[2], minutes[0]]);
      expect(chart.brushes()[0].paths[0][0].offset).toBe(0.2);
      expect(chart.brushes()[0].paths[0].at(-1)?.offset).toBe(0.1);
      chart.zoom(80);
      chart.paint();
      expect(chart.context.moveTo).toHaveBeenCalledWith(46, 50);
      chart.drawing.activate('eraser');
      chart.tap(130, 50);
      expect(chart.brushes()).toHaveLength(0);
    } finally { chart.destroy(); }
  });

  it('cleans up after a tap, Escape, touch cancel, capture loss, tool change, and release outside', () => {
    const chart = setup();
    try {
      chart.drawing.activate('brush');
      chart.tap(40, 70);
      expect(chart.onTool).toHaveBeenLastCalledWith('brush', 'Drag to draw.');
      for (const cancel of [
        () => chart.drawing.cancel(),
        () => chart.pointer('cancel', 85, 90, chart.host, 'touch'),
        () => chart.pointer('lostpointercapture', 85, 90),
        () => chart.drawing.activate('trend'),
        () => chart.pointer('up', 85, 182),
      ]) {
        chart.drawing.activate('brush');
        chart.pointer('down', 40, 70, chart.host, 'touch');
        chart.pointer('move', 85, 90, chart.host, 'touch');
        expect(chart.captured.has(1)).toBe(true);
        cancel();
        expect(chart.captured.size).toBe(0);
        chart.pointer('up', 85, 90);
        expect(chart.brushes()).toHaveLength(0);
      }
    } finally { chart.destroy(); }
  });

  it('starts a separate path when a captured pointer re-enters', () => {
    const chart = setup();
    try {
      chart.drawing.activate('brush');
      chart.pointer('down', 40, 40);
      chart.pointer('move', 75, 40);
      chart.pointer('move', 75, -5);
      chart.pointer('move', 120, 40);
      chart.pointer('up', 155, 40);
      expect(chart.brushes()[0].paths.map((path) => path.length)).toEqual([2, 2]);
      chart.drawing.activate('eraser');
      chart.tap(97, 40);
      expect(chart.brushes()).toHaveLength(1);
    } finally { chart.destroy(); }
  });
});

describe('Nifty rectangles', () => {
  it('draws identical bounds in all four directions and keeps the first corner after a collapsed attempt', () => {
    const chart = setup();
    try {
      for (const [x, y, oppositeX, oppositeY] of [[30, 40, 150, 120], [150, 120, 30, 40], [30, 120, 150, 40], [150, 40, 30, 120]]) {
        chart.drawing.activate('rectangle');
        expect(chart.onTool).toHaveBeenLastCalledWith('rectangle', 'Choose the first corner.');
        chart.tap(x, y, 'touch');
        chart.tap(x, oppositeY, 'touch');
        chart.tap(oppositeX, y);
        expect(chart.onTool).toHaveBeenLastCalledWith('rectangle', 'Choose the opposite corner');
        expect(chart.rectangles()).toHaveLength(0);
        chart.pointer('move', oppositeX, oppositeY);
        chart.paint();
        expect(chart.context.fillRect).toHaveBeenLastCalledWith(30, 40, 120, 80);
        chart.tap(oppositeX, oppositeY, 'touch');
        expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
        chart.paint();
        expect(chart.context.fillRect).toHaveBeenLastCalledWith(30, 40, 120, 80);
        expect(chart.context.strokeRect).not.toHaveBeenCalled();
        chart.drawing.activate('eraser');
        chart.tap(70, 40);
        expect(chart.rectangles()).toHaveLength(0);
      }
    } finally { chart.destroy(); }
  });

  it('keeps the diagonal fixed when dragging past both axes and restores valid bounds on a collapsed release', () => {
    const chart = setup();
    const handle = (id: string) => chart.host.querySelector(`.mp-rectangle-handle[data-handle="${id}"]`)!;
    try {
      chart.drawing.activate('rectangle');
      chart.tap(30, 40);
      chart.tap(150, 120);
      chart.tap(75, 40);
      chart.paint();
      expect(chart.host.querySelectorAll('.mp-rectangle-handle:not([hidden])')).toHaveLength(4);
      const saved = chart.rectangles()[0];
      chart.pointer('down', 30, 40, handle('a-a'));
      expect(chart.captured.has(1)).toBe(true);
      chart.pointer('move', 150, 120);
      chart.paint();
      expect(handle('a-a')).toHaveStyle({ transform: 'translate(150px, 120px) translate(-50%, -50%)' });
      chart.pointer('up', 190, 155);
      chart.paint();
      expect(chart.rectangles()[0]).toEqual({ ...saved, anchors: [{ time: minutes[4], price: 45 }, { time: minutes[3], price: 80 }] });
      expect(handle('a-a')).toHaveStyle({ transform: 'translate(190px, 155px) translate(-50%, -50%)' });
      chart.pointer('down', 190, 155, handle('a-a'));
      chart.pointer('move', 70, 95);
      chart.pointer('up', 70, 120);
      expect(chart.rectangles()[0].anchors).toEqual([{ time: minutes[1], price: 105 }, saved.anchors[1]]);
      chart.paint();
      chart.pointer('down', 70, 120, handle('a-b'));
      chart.pointer('up', 30, 140);
      expect(chart.rectangles()[0].anchors).toEqual([{ time: minutes[0], price: 105 }, { time: minutes[3], price: 60 }]);
      expect(chart.captured.size).toBe(0);
    } finally { chart.destroy(); }
  });

  it('selects a trend through an overlapping rectangle and erases from the clipped fill', () => {
    const chart = setup();
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 80);
      chart.tap(150, 80);
      chart.drawing.activate('rectangle');
      chart.tap(30, 40);
      chart.tap(150, 120);
      chart.tap(90, 80);
      chart.paint();
      expect(chart.host.querySelector('.mp-trend-handle')).toBeVisible();
      chart.pan(-60);
      chart.drawing.activate('eraser');
      chart.tap(1, 135);
      expect(chart.rectangles()).toHaveLength(1);
      chart.tap(1, 99);
      expect(chart.rectangles()).toHaveLength(0);
      expect(chart.lines()).toHaveLength(1);
    } finally { chart.destroy(); }
  });
});

describe('Nifty area drawing moves', () => {
  it('selects and moves a rectangle from its interior, and cancels a subsequent drag', () => {
    const chart = setup();
    try {
      chart.drawing.activate('rectangle');
      chart.tap(30, 40);
      chart.tap(150, 120);
      chart.pointer('down', 90, 80);
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      chart.pointer('up', 130, 100);
      const moved = [{ time: minutes[1], price: 140 }, { time: minutes[4], price: 60 }];
      expect(chart.rectangles()[0].anchors).toEqual(moved);
      chart.pointer('down', 130, 100);
      chart.pointer('move', 90, 80);
      chart.pointer('cancel', 90, 80);
      expect(chart.rectangles()[0].anchors).toEqual(moved);
    } finally { chart.destroy(); }
  });

  it.each(['long', 'short'] as const)('moves the entire %s position from its fill', (direction) => {
    const chart = setup();
    const stopY = direction === 'long' ? 120 : 40;
    const targetY = direction === 'long' ? 40 : 120;
    try {
      chart.drawing.activate(direction);
      chart.tap(30, 80);
      chart.tap(30, stopY);
      chart.tap(150, targetY);
      const saved = chart.positions()[0];
      chart.tap(210, 150);
      chart.pointer('down', 90, 65);
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      chart.pointer('up', 130, 75);
      expect(chart.positions()[0]).toEqual({ ...saved, startTime: minutes[1], endTime: minutes[4],
        entry: saved.entry - 10, stop: saved.stop - 10, target: saved.target - 10 });
      chart.paint();
      expect(chart.stroke).not.toHaveBeenCalled();
    } finally { chart.destroy(); }
  });

  it('reselects a ruler from its fill and moves both endpoints together', () => {
    const chart = setup();
    try {
      chart.drawing.activate('ruler');
      chart.tap(30, 40);
      chart.tap(150, 120);
      chart.tap(220, 150);
      expect(chart.selection).toHaveBeenLastCalledWith(false);
      chart.pointer('down', 90, 80, chart.host, 'touch');
      expect(chart.selection).toHaveBeenLastCalledWith(true);
      chart.pointer('up', 130, 100, chart.host, 'touch');
      chart.paint();
      expect(chart.context.fillRect).toHaveBeenLastCalledWith(70, 60, 120, 80);
      expect(chart.context.strokeRect).not.toHaveBeenCalled();
    } finally { chart.destroy(); }
  });
});

describe('Nifty position tools', () => {
  it('previews and validates three points, edits either axis without panning, and commits only the valid levels', () => {
    const chart = setup(minutes, minutes.filter((bar) => bar !== minutes[2]), 25_800, 2);
    const readout = () => chart.host.querySelector('.mp-position-readout');
    const handle = (name: string) => chart.host.querySelector(`.mp-position-handle[data-handle="${name}"]`)!;
    try {
      chart.drawing.activate('long');
      chart.tap(30, 100);
      chart.tap(110, 95);
      expect(chart.onTool).toHaveBeenLastCalledWith('long', 'Choose a stop below entry for a long position.');
      chart.tap(110, 125); // The stop can be placed over a whitespace slot.
      expect(chart.onTool).toHaveBeenLastCalledWith('long', 'Choose target and end candle.');
      chart.tap(150, 125);
      expect(chart.onTool).toHaveBeenLastCalledWith('long', 'Choose a target above entry for a long position.');
      chart.tap(30, 50);
      expect(chart.onTool).toHaveBeenLastCalledWith('long', 'Choose an ending candle after the entry candle.');
      chart.pointer('move', 150, 50);
      chart.paint();
      expect(readout()).toHaveTextContent('Risk 50.00 pts (0.20%) · Reward 100.00 pts (0.39%) · Reward / risk 2.00:1');
      expect(chart.positions()).toHaveLength(0);
      chart.tap(150, 50);
      expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
      expect(chart.positions()).toEqual([expect.objectContaining({ direction: 'long', startTime: minutes[0], endTime: minutes[3],
        entry: 25_600, stop: 25_550, target: 25_700 })]);
      chart.paint();
      expect(handle('end')).toBeVisible();
      const originalReadout = readout()?.textContent;
      chart.pointer('down', 150, 100, handle('end'));
      expect(chart.captured.has(1)).toBe(true);
      chart.pointer('up', 190, 155);
      chart.paint();
      expect(chart.positions()[0].endTime).toBe(minutes[4]);
      expect(readout()?.textContent).toBe(originalReadout);

      chart.pointer('down', 110, 125, handle('stop'));
      chart.pointer('move', 225, 150);
      chart.paint();
      expect(readout()).toHaveTextContent('Reward / risk 1.00:1');
      expect(chart.positions()[0].stop).toBe(25_550);
      chart.pointer('up', 225, 90);
      expect(chart.positions()[0]).toMatchObject({ entry: 25_600, stop: 25_500, target: 25_700 });

      chart.pointer('down', 30, 100, handle('entry'));
      chart.pointer('up', 200, 90);
      expect(chart.positions()[0]).toMatchObject({ entry: 25_620, stop: 25_520, target: 25_720 });
      chart.pointer('down', 110, 40, handle('target'));
      chart.pointer('up', 30, 35);
      expect(chart.positions()[0]).toMatchObject({ entry: 25_620, stop: 25_520, target: 25_730 });
      expect(chart.drawing.deleteSelected()).toBe(true);
      expect(chart.positions()).toHaveLength(0);
    } finally {
      chart.destroy();
    }
  });

  it('places a short with touch, passes interior clicks to a trend line, and erases only the targeted drawing', () => {
    const chart = setup(minutes, minutes, 25_800, 2);
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 122);
      chart.tap(190, 122);
      chart.drawing.activate('short');
      chart.tap(30, 100, 'touch');
      chart.tap(30, 75, 'touch');
      chart.tap(190, 150, 'touch');
      chart.paint();
      expect(chart.host.querySelector('.mp-position-readout')).toHaveTextContent('Short Position · Risk 50.00 pts (0.20%) · Reward 100.00 pts (0.39%)');
      expect(chart.context.fillRect).toHaveBeenCalledWith(30, 100, 160, 50);
      chart.tap(115, 122);
      chart.paint();
      expect(chart.host.querySelector('.mp-trend-handle')).toBeVisible();
      chart.drawing.activate('eraser');
      chart.tap(115, 150);
      expect(chart.positions()).toHaveLength(0);
      expect(chart.lines()).toHaveLength(1);
      chart.drawing.activate('short');
      chart.tap(30, 100, 'touch');
      expect(chart.drawing.cancel()).toBe(true);
      expect(chart.positions()).toHaveLength(0);
    } finally {
      chart.destroy();
    }
  });
});

describe('Nifty ruler placement', () => {
  it('ignores whitespace and axes, previews, completes via touch and reprojects after data and view changes', () => {
    const overnight = time('2026-12-07T09:15:00+05:30');
    const chart = setup([...minutes, overnight], minutes.filter((bar) => bar !== minutes[2]).concat(overnight));
    const readout = () => chart.host.querySelector('.mp-ruler-readout');
    try {
      chart.drawing.activate('ruler');
      chart.tap(110, 75);
      chart.tap(70, 180);
      expect(chart.onTool).toHaveBeenLastCalledWith('ruler', 'Choose the first point.');
      chart.tap(190, 100, 'touch');
      chart.tap(110, 75, 'touch');
      expect(chart.onTool).toHaveBeenLastCalledWith('ruler', 'Choose the second point.');
      chart.pointer('move', 230, 90);
      chart.paint();
      expect(readout()).toHaveTextContent('+10.00 pts · +10.00% · 1 bar');
      expect(readout()).toHaveAttribute('aria-live', 'off');
      chart.tap(230, 85, 'touch');
      expect(chart.onTool).toHaveBeenLastCalledWith('cursor', undefined);
      chart.paint();
      expect(readout()).toBeVisible();
      expect(readout()).toHaveTextContent('+15.00 pts · +15.00% · 1 bar');
      expect(chart.lines()).toHaveLength(0);
      expect(chart.context.fillRect).toHaveBeenLastCalledWith(190, 85, 40, 15);

      chart.pan(-60);
      chart.zoom(32);
      chart.setTimes([time('2026-12-03T15:29:00+05:30'), ...minutes, overnight]);
      chart.paint();
      expect(chart.context.fillRect).toHaveBeenLastCalledWith(130, 85, 32, 15);
      expect(readout()).toHaveTextContent('+15.00 pts · +15.00% · 1 bar');
      expect(chart.drawing.isInteracting()).toBe(true);
      expect(chart.drawing.cancel()).toBe(true);
      chart.paint();
      expect(readout()).not.toBeVisible();
    } finally {
      chart.destroy();
    }
  });

  it('retains a result until a valid new first point and leaves trend line selection available', () => {
    const chart = setup();
    const readout = () => chart.host.querySelector('.mp-ruler-readout');
    try {
      chart.drawing.activate('trend');
      chart.tap(30, 60);
      chart.tap(150, 60);
      chart.drawing.activate('ruler');
      chart.tap(150, 60);
      chart.tap(30, 60);
      chart.paint();
      expect(chart.context.fillRect).toHaveBeenLastCalledWith(30, 59, 120, 2);
      chart.tap(70, 60);
      chart.paint();
      expect(chart.host.querySelector('.mp-trend-handle')).toBeVisible();
      chart.drawing.activate('ruler');
      chart.tap(240, 60);
      chart.paint();
      expect(readout()).toBeVisible();
      chart.tap(70, 60, 'touch');
      chart.paint();
      expect(readout()).not.toBeVisible();
      chart.tap(70, 80, 'touch');
      chart.paint();
      expect(readout()).toHaveTextContent('−20.00 pts · −14.29% · 0 bars');
      expect(chart.context.fillRect).toHaveBeenLastCalledWith(69, 60, 2, 20);
      expect(chart.lines()).toHaveLength(1);
    } finally {
      chart.destroy();
    }
  });
});
