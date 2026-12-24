import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import { expect, it, vi } from 'vitest';
import { pivotSettings, traditionalPivots } from '@/features/market-pulse/indicators/pivots';
import type { NiftyCandle } from '@/features/market-pulse/indicators/niftyCandles';
import { createPivotPlot } from './niftyPivotPlot';

it('draws independent horizontal strokes and projects to the active close without adding time points', () => {
  const minutes = 60_000;
  const first = Date.parse('2026-12-03T09:15:00+05:30');
  const second = Date.parse('2026-12-04T09:15:00+05:30');
  const candles: NiftyCandle[] = [first, first + 15 * minutes, second, second + 15 * minutes].map((start, index) => ({
    start, open: 100, high: 110, low: 90, close: 101, completed: true, session: index < 2 ? '2026-12-03' : '2026-12-04',
  }));
  let primitive: ISeriesPrimitive | undefined;
  const scale = { logicalToCoordinate: (index: number) => 20 * (index + 1), timeToCoordinate: (time: number) =>
    20 * (candles.findIndex(({ start }) => start === time * 1000) + 1), setVisibleLogicalRange: vi.fn() };
  const repaint = vi.fn();
  const price = { attachPrimitive: vi.fn((value: ISeriesPrimitive) => {
    primitive = value;
    value.attached?.({ requestUpdate: repaint } as never);
  }), detachPrimitive: vi.fn(), priceToCoordinate: (value: number) => 185 - value, setData: vi.fn() };
  const plot = createPivotPlot({ timeScale: () => scale } as unknown as IChartApi,
    price as unknown as ISeriesApi<'Candlestick'>, '15m');
  const initial = traditionalPivots({ high: 110, low: 90, close: 106 });
  const next = traditionalPivots({ high: 122, low: 98, close: 110 });
  plot.sync({ settings: pivotSettings({ levels: ['P'] }), color: '#ffab42',
    sets: [{ date: '2026-12-03', next: '2026-12-04', values: initial }, { date: '2026-12-04', next: '2026-12-05', values: next }],
    calendar: new Map([['2026-12-04', { date: '2026-12-04', open: second, close: second + 60 * minutes }]]),
  }, candles);

  const context = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn() };
  const target = { useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: { width: 180, height: 145 } }) };
  const renderer = primitive?.paneViews?.()[0].renderer();
  renderer?.draw(target as Parameters<IPrimitivePaneRenderer['draw']>[0]);
  expect(context.moveTo.mock.calls).toEqual([[10.5, 83.5], [50.5, 75.5]]);
  expect(context.lineTo.mock.calls).toEqual([[49.5, 83.5], [129.5, 75.5]]);
  expect(context.stroke).toHaveBeenCalledTimes(2);
  expect(context.fillText.mock.calls.map(([text]) => text)).toEqual(['P', 'P']);
  expect(price.setData).not.toHaveBeenCalled();
  expect(scale.setVisibleLogicalRange).not.toHaveBeenCalled();
  plot.sync(undefined, candles);
  expect(price.detachPrimitive).toHaveBeenCalledOnce();
});
