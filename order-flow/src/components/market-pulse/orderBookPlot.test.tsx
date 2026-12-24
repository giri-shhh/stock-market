import { fireEvent, render, screen } from '@testing-library/react';
import type { IChartApi, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import { expect, it, vi } from 'vitest';
import { askColor, bidColor, type Book, type BookFeed } from '@/features/market-pulse/orderBook';
import { createIndicator, indicatorDefinition, parseIndicators } from '@/features/market-pulse/indicators/definitions';
import { bookSettings } from '@/features/market-pulse/indicators/bookSettings';
import { IndicatorLegend, IndicatorPicker } from './NiftyIndicatorControls';
import { OrderBookPanel } from './OrderBookPanel';
import { createOrderBookPlot } from './orderBookPlot';

const book: Book = { timestamp: 65000, live: true, bids: [{ price: 98, quantity: 30 }], asks: [{ price: 102, quantity: 10 }] };

function source() {
  const release = vi.fn();
  const snapshot = { status: 'Live' as const, book };
  const feed: BookFeed = {
    subscribe: () => release, getSnapshot: () => snapshot,
    samples: new Map([[1, { ...book, timestamp: 5000, bids: [] }], [2, book], [3, { ...book, timestamp: 150000 }]]),
  };
  return { feed, release };
}

it('paints bands below candles, uses only chart times for OBI, shows profile, walls and hover, and detaches', () => {
  const { feed, release } = source();
  const host = document.createElement('div');
  const obi = { setData: vi.fn(), createPriceLine: vi.fn(), attachPrimitive: vi.fn() };
  const pane = { addSeries: vi.fn(() => obi), setStretchFactor: vi.fn() };
  const scale = { getVisibleRange: () => ({ from: 0, to: 60 }), options: () => ({ barSpacing: 40 }),
    timeToCoordinate: (time: number) => time === 0 ? 30 : 70 };
  const chart = { timeScale: () => scale, addPane: () => pane, removeSeries: vi.fn(),
    subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn() };
  const series = { attachPrimitive: vi.fn(), detachPrimitive: vi.fn(), priceToCoordinate: (price: number) => 500 - price * 4 };
  const plot = createOrderBookPlot(chart as unknown as IChartApi, series as unknown as ISeriesApi<'Candlestick'>,
    host, feed, bookSettings(), 60000, 2);
  plot.sync([{ start: 0 }, { start: 60000 }, { start: 180000 }]);
  expect(obi.setData).toHaveBeenCalledWith([{ time: 0, value: -1, color: askColor }, { time: 60, value: 0.5, color: bidColor }]);
  expect(obi.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ price: 0 }));
  expect(pane.addSeries.mock.calls[0]).toHaveLength(2);
  const primitive = series.attachPrimitive.mock.calls[0][0] as ISeriesPrimitive;
  const [background, foreground] = primitive.paneViews!();
  expect(background.zOrder?.()).toBe('bottom');
  const colors: [string, number][] = [];
  const context = { save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), strokeRect: vi.fn(),
    lineTo: vi.fn(), moveTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 80 }),
    fillStyle: '', globalAlpha: 1, fillRect: vi.fn(() => { colors.push([context.fillStyle, context.globalAlpha]); }) };
  const target = { useMediaCoordinateSpace: (draw: (input: unknown) => void) =>
    draw({ context, mediaSize: { width: 600, height: 300 } }) };
  background.renderer()!.draw(target as never);
  expect(colors.map(([color]) => color)).toEqual([askColor, bidColor, askColor]);
  expect(colors[1][1]).toBeGreaterThan(colors[2][1]);
  foreground.renderer()!.draw(target as never);
  expect(context.fillText).toHaveBeenCalledWith('Bid wall  98.00 · 30', expect.any(Number), expect.any(Number));
  const hover = chart.subscribeCrosshairMove.mock.calls[0][0];
  hover({ point: { x: 55, y: 108 }, paneIndex: 0 });
  expect(host.querySelector('[role=tooltip]')).toHaveTextContent(/Bid 98.00 · Qty 30 .*IST/);
  hover({ paneIndex: 1 });
  expect(host.querySelector('[role=tooltip]')).toHaveAttribute('hidden');
  plot.destroy();
  expect(release).toHaveBeenCalledOnce();
  expect(chart.removeSeries).toHaveBeenCalledWith(obi);
  expect(series.detachPrimitive).toHaveBeenCalledWith(primitive);
  expect(chart.unsubscribeCrosshairMove).toHaveBeenCalledWith(hover);
  expect(host.childElementCount).toBe(0);
});

it('renders totals and depth, collapses and restores independently validated layout settings', () => {
  const { feed } = source();
  const toggle = vi.fn(), change = vi.fn(), add = vi.fn();
  const definition = indicatorDefinition('order-book')!;
  const instance = createIndicator(definition, []);
  render(<>
    <OrderBookPanel feed={feed} precision={2} collapsed={false} toggle={toggle} />
    <IndicatorPicker instances={[]} onAdd={add} />
    <IndicatorLegend instance={instance} onChange={change} onRemove={vi.fn()} valueRef={vi.fn()} />
  </>);
  expect(screen.getByText('+50.0%')).toBeVisible();
  expect(screen.getByText('100.000')).toBeVisible();
  expect(screen.getByRole('img', { name: /Cumulative quantity/ })).toBeVisible();
  fireEvent.click(screen.getByLabelText('Collapse order book'));
  expect(toggle).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText('Indicators'));
  fireEvent.click(screen.getByRole('option', { name: /Order Book/ }));
  expect(add).toHaveBeenCalledWith(definition);
  fireEvent.click(screen.getByLabelText('Order Book settings'));
  fireEvent.click(screen.getByLabelText('Depth profile'));
  fireEvent.click(screen.getByText('Apply'));
  const saved = change.mock.calls[0][0];
  const items = parseIndicators([saved, { ...instance, id: 'other', layout: 'four', book: { threshold: -1 } }])!;
  expect(items[0].book?.profile).toBe(false);
  expect(items[1].book).toEqual(bookSettings());
});
