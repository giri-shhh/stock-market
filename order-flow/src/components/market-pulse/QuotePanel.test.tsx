import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ChangeIndicator, QuotePanel } from './QuotePanel';

it('matches overview quote colors to gains and losses and keeps flat or unknown moves neutral', () => {
  const quotes = [
    { label: 'Gain', value: '101.00', percent: 1 },
    { label: 'Loss', value: '99.00', percent: -1 },
    { label: 'Flat', value: '100.00', percent: 0 },
    { label: 'Unknown', value: '102.00', percent: null },
  ];
  render(<div className="mp-overview">
    <style>{readFileSync('src/styles/market-pulse.css', 'utf8')}</style>
    <QuotePanel title="Test quotes" icon={null} rows={quotes.map(({ label, value, percent }) => ({
      id: label, label, value, freshness: { label, source: 'Test feed', status: 'Snapshot' },
      change: <ChangeIndicator percent={percent} arrows={false} />,
    }))} />
  </div>);

  const color = (label: string) => getComputedStyle(screen.getByText(label)).color;
  const neutral = color('Flat');
  expect(color('+1.00%')).not.toBe(neutral);
  expect(color('−1.00%')).not.toBe(neutral);
  expect(color('101.00')).toBe(color('+1.00%'));
  expect(color('99.00')).toBe(color('−1.00%'));
  expect(color('100.00')).toBe(neutral);
  expect(color('102.00')).toBe(neutral);
});
