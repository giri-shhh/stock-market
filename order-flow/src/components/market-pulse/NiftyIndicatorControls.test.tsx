import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createIndicator, indicatorDefinitions, parseIndicators } from '@/features/market-pulse/indicators/definitions';
import { IndicatorLegend, IndicatorPicker } from './NiftyIndicatorControls';

it('searches by name and abbreviation and applies the selected study with the keyboard', () => {
  const onAdd = vi.fn();
  render(<IndicatorPicker instances={[]} onAdd={onAdd} />);
  const trigger = screen.getByRole('button', { name: 'Indicators' });
  fireEvent.click(trigger);
  const search = screen.getByRole('combobox', { name: 'Search indicators' });
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onAdd).toHaveBeenLastCalledWith(indicatorDefinitions[1]);
  for (const query of ['exponential moving average', 'EMA']) {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onAdd).toHaveBeenLastCalledWith(indicatorDefinitions[0]);
  }
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('validates settings and restores independent instance styles, visibility, and panes', () => {
  const ema = createIndicator(indicatorDefinitions[0], []);
  const second = createIndicator(indicatorDefinitions[0], [ema]);
  const rsi = createIndicator(indicatorDefinitions[1], [ema, second]);
  expect(second.color).not.toEqual(ema.color);
  const onChange = vi.fn();
  render(<IndicatorLegend instance={second} onChange={onChange} onRemove={() => {}} valueRef={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'EMA 9 settings' }));
  const settings = within(screen.getByRole('dialog'));
  const length = settings.getByRole('spinbutton', { name: 'Length' });
  const apply = settings.getByRole('button', { name: 'Apply' });
  fireEvent.change(length, { target: { value: '1.5' } });
  fireEvent.click(apply);
  expect(settings.getByRole('alert')).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(length, { target: { value: '21' } });
  fireEvent.change(settings.getByLabelText('Color'), { target: { value: '#38dcb4' } });
  fireEvent.click(apply);
  const edited = { ...second, period: 21, color: '#38dcb4' };
  expect(onChange).toHaveBeenCalledWith(edited);
  const layout = [ema, { ...edited, visible: false }, rsi];
  expect(parseIndicators(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  expect(parseIndicators([{ ...rsi, definitionVersion: 0 }, { ...ema, period: -1 }])).toEqual([]);
});
