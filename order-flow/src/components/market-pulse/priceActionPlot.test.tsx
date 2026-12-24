import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import type { IChartApi, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import { expect, it, vi } from 'vitest';
import { createIndicator, indicatorDefinition, parseIndicators } from '@/features/market-pulse/indicators/definitions';
import { priceActionId, priceActionSettings } from '@/features/market-pulse/indicators/price-action/settings';
import { createPriceActionPlot } from './priceActionPlot';
import { IndicatorLegend, IndicatorPicker } from './NiftyIndicatorControls';
import { PriceActionLegend } from './PriceActionControls';

it('finds the overlay by alias, validates drafts, cancels, resets and restores applied preferences independently', () => {
  const definition = indicatorDefinition(priceActionId)!;
  const instance = createIndicator(definition, []);
  const onChange = vi.fn();
  render(<>
    <IndicatorPicker instances={[]} onAdd={vi.fn()} />
    <IndicatorLegend instance={instance} trend="BULLISH" onChange={onChange} onRemove={vi.fn()} valueRef={vi.fn()} />
    <PriceActionLegend options={instance.priceAction!} />
  </>);
  fireEvent.click(screen.getByLabelText('Indicators'));
  const input = screen.getByLabelText('Search indicators');
  for (const term of definition.aliases) {
    fireEvent.change(input, { target: { value: term } });
    expect(screen.getByRole('option', { name: /Price Action Strategy/ })).toBeVisible();
  }
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.getByText('↗ Bullish')).toBeVisible();
  expect(screen.getByTitle('Higher high')).toHaveTextContent('HH');
  const open = () => fireEvent.click(screen.getByLabelText('Price Action Strategy settings'));
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  open();
  fireEvent.change(screen.getByLabelText('Swing right bars'), { target: { value: '-1' } });
  click('Apply');
  expect(screen.getByRole('alert')).toBeVisible();
  click('Cancel');
  expect(onChange).not.toHaveBeenCalled();
  open();
  click('Reset to defaults');
  fireEvent.change(screen.getByLabelText('Sensitivity preset'), { target: { value: '1m' } });
  click('Visibility');
  click('Show liquidity sweeps');
  click('Style');
  fireEvent.change(screen.getByLabelText('Line width'), { target: { value: '4' } });
  click('Advanced');
  click('Current session only');
  click('Apply');
  const [saved] = parseIndicators(JSON.parse(JSON.stringify([onChange.mock.calls[0][0]])))!;
  expect(saved.priceAction).toMatchObject({ right: 5, sweeps: true, width: 4, current: true });
  expect(instance.priceAction).toEqual(priceActionSettings());
  fireEvent.click(screen.getByLabelText('Hide Price Action Strategy'));
  expect(onChange).toHaveBeenLastCalledWith({ ...instance, visible: false });
});

it('allows the plot and legend to shrink while the chart still has its fullscreen dimensions', () => {
  const { container } = render(<>
    <style>{readFileSync('src/styles/market-pulse.css', 'utf8')}</style>
    <div className="mp-nifty-plot" style={{ width: 1072 }}>
      <div className="mp-nifty-canvas"><div style={{ width: 2152, height: 800 }} /></div>
      <PriceActionLegend options={priceActionSettings()} />
    </div>
  </>);
  const plot = container.querySelector('.mp-nifty-plot')!;
  expect(getComputedStyle(plot).gridTemplateColumns).toBe('minmax(0, 1fr)');
  expect(getComputedStyle(plot.querySelector('.mp-nifty-canvas')!).overflow).toBe('clip');
});

function surface(instrument: string, timeframe: '5m' | '1m') {
  let primitive: ISeriesPrimitive | undefined;
  const host = document.createElement('div');
  const scale = { options: () => ({ barSpacing: 30 }), timeToCoordinate: (n: number) => n * 30 + 10,
    getVisibleRange: () => ({ from: 0, to: 100 }) };
  const series = {
    attachPrimitive: vi.fn((value: ISeriesPrimitive) => { primitive = value; }),
    detachPrimitive: vi.fn(), priceToCoordinate: (n: number) => 400 - n * 15,
  };
  const context = { beginPath: vi.fn(), save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), moveTo: vi.fn(),
    lineTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 15 }), fill: vi.fn(), fillRect: vi.fn() };
  const trend = vi.fn();
  const plot = createPriceActionPlot({ timeScale: () => scale } as unknown as IChartApi,
    series as unknown as ISeriesApi<'Candlestick'>, host, { instrument, timeframe, tick: 0.01 }, 2, trend);
  function paint(width = 600) {
    context.fillText.mockClear();
    for (const view of primitive!.paneViews!()) {
      view.renderer()?.draw({ useMediaCoordinateSpace: (draw: (input: unknown) => void) =>
        draw({ context, mediaSize: { width, height: 410 } }) } as never);
    }
    return context.fillText.mock.calls.map(([text]) => text);
  }
  return { series, host, scale, plot, trend, paint, context };
}

it('reprojects on zoom, pan and fullscreen resize, isolates symbols and timeframes, and detaches on hide or removal', () => {
  const a = surface('A', '5m'), b = surface('B', '1m');
  const settings = priceActionSettings({ period: 1, left: 1, right: 1, separation: 1, distance: 0, notify: true });
  const bars = [10, 14, 11, 16, 13, 15, 17, 18, 16.2].map((close, i) => ({
    start: i * 1000, open: close, close, high: close + 0.1, low: close - 0.1, completed: true,
  }));
  const notify = vi.fn();
  a.host.addEventListener('price-action', notify);
  a.plot.sync(settings, [], bars.slice(0, 6));
  a.plot.sync(settings, [], bars);
  b.plot.sync(settings, [], bars.slice(0, 3));
  expect(notify.mock.calls[0][0].detail).toMatchObject({ instrument: 'A', timeframe: '5m', type: 'BULLISH_BOS' });
  expect(a.trend).toHaveBeenLastCalledWith('BULLISH');
  expect(b.trend).toHaveBeenLastCalledWith('NEUTRAL');
  expect(b.paint()).toEqual([]);
  expect(a.paint()).toContain('HH');
  const [, x, y] = a.context.fillText.mock.calls.find(([text]) => text === 'HH')!;
  fireEvent.pointerMove(a.host, { clientX: x, clientY: y });
  expect(a.host.querySelector('.mp-pa-tip')).toHaveTextContent('Higher high');
  a.scale.timeToCoordinate = n => n * 70 + 10;
  expect(a.paint(140)).not.toContain('HH');
  expect(a.paint(1400)).toContain('HH');
  a.scale.getVisibleRange = () => ({ from: 8, to: 10 });
  expect(a.paint()).not.toContain('HH');
  a.plot.sync(undefined, [], bars);
  expect(a.host.childElementCount).toBe(0);
  expect(a.series.detachPrimitive).toHaveBeenCalledOnce();
  expect(b.series.detachPrimitive).not.toHaveBeenCalled();
  a.plot.destroy();
  b.plot.destroy();
  expect(b.series.detachPrimitive).toHaveBeenCalledOnce();
});
