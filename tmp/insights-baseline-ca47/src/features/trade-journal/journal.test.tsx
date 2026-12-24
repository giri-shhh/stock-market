import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { intensity, JournalDailySummary, JournalMonthSummary, JournalPnlCalendar, JournalSessionTrades } from './DailyReview';
import { header, parseCsv } from './TradeEntry';
import { shift, type Trade } from './journal';

it('aligns Monday first and navigates into the previous month', () => {
  const go = vi.fn();
  render(<JournalPnlCalendar calendar={{}} date="2024-03-01" go={go} />);
  const first = screen.getByLabelText('2024-03-01');
  expect(first.parentElement?.children[11]).toBe(first);
  fireEvent.keyDown(first, { key: 'ArrowLeft' });
  expect(go).toHaveBeenCalledWith('2024-02-29');
  fireEvent.doubleClick(first);
  expect(go).toHaveBeenCalledWith('2024-03-01', '', 'trades');
  expect(shift('2024-01-01', 0, -1)).toBe('2023-12-01');
});
it('caps outliers and preserves relative intensity', () => {
  expect(intensity(50, [1, -50, 500000])).toBeGreaterThan(intensity(-1, [1, -50, 500000]));
});
it('previews multiple fills and rejects duplicate identifiers', () => {
  const row = 'p,a,ABC,Manual,NSE,EQ,,,,2025-01-01T09:30:00+05:30,10,100,0,0,0';
  const exit = row.replace('p,a', 'p,b').replace(',10,', ',-5,');
  expect(parseCsv([header, row, exit].join('\n'))[0].position.fills[1].units).toBe(-5);
  expect(() => parseCsv([header, row, row].join('\n'))).toThrow();
});
it('keeps empty days and selects by trade identity', () => {
  const select = vi.fn();
  const trade = {
    key: 'test',
    fields: {},
    position: { symbol: 'ABC', fills: [{ units: 5, time: '2024-01-01T05:00Z' }] },
    result: { complete: false },
  } as Trade;
  const view = render(<JournalSessionTrades trades={[]} select={select} />);
  expect(screen.getByText(/No journal entries/)).toBeTruthy();
  view.rerender(<JournalSessionTrades trades={[trade]} select={select} />);
  fireEvent.click(screen.getByText('ABC'));
  expect(select).toHaveBeenCalledWith(trade);
});

it('shows before-fee performance consistently across Groww daily and monthly summaries', () => {
  const m = {
    beforeFees: 1, net: null, gross: 533, wins: 2, losses: 0, flat: 0, count: 2,
    winRate: 100, r: null, missingR: 2, cumulativeGross: 600, cumulative: null,
  };
  const date = '2025-03-02';
  const go = vi.fn();
  render(<>
    <JournalMonthSummary date={date} go={go} calendar={{ [date]: m }} />
    <JournalDailySummary date={date} go={go} holidays={[]} m={m} reviewed={false} toggle={vi.fn()} />
  </>);
  expect(screen.getByText(/Gross P&L/)).toBeTruthy();
  expect(screen.getByText('+₹533')).toBeTruthy();
  expect(screen.getByText('+₹600')).toBeTruthy();
  expect(screen.getByText('100.0%')).toBeTruthy();
  expect(screen.getByText('2W 0L')).toBeTruthy();
  expect(screen.getByText(/Stop or fees missing/)).toBeTruthy();
});
