import { QuoteTooltip } from '@/components/market-pulse/QuoteFreshness';
import type { OptionLeg, OptionStrike } from './indexDataService';

export const putGreeks = ['delta', 'gamma', 'theta', 'vega'] as const;
export const callGreeks = [...putGreeks].reverse();
type Greek = typeof putGreeks[number];

const greeks = {
  delta: { name: 'Delta', symbol: 'Δ', centered: true, unit: '₹ per index point' },
  gamma: { name: 'Gamma', symbol: 'Γ', centered: false, unit: 'Delta per index point' },
  theta: { name: 'Theta', symbol: 'Θ', centered: true, unit: '₹ per day' },
  vega: { name: 'Vega', symbol: 'ν', centered: false, unit: '₹ per volatility percentage point' },
};

// Whole column widths include 6px of padding on each side of every cell.
export const greekColumnWidths = { oi: 120, ltp: 72, strike: 100, greek: 48 };
export const greekTableMinWidth = 2 * (greekColumnWidths.oi + greekColumnWidths.ltp
  + putGreeks.length * greekColumnWidths.greek) + greekColumnWidths.strike;

export function optionGreekScales(strikes: readonly OptionStrike[]) {
  const scales = { delta: 1, gamma: 0, theta: 0, vega: 0 };
  for (const { call, put } of strikes) {
    for (const leg of [call, put]) {
      for (const greek of putGreeks) {
        const value = leg?.[greek];
        if (greek !== 'delta' && value != null && Number.isFinite(value)) {
          scales[greek] = Math.max(scales[greek], Math.abs(value));
        }
      }
    }
  }
  return scales;
}

export function OptionGreekHeader({ greek, side }: { greek: Greek; side: 'Call' | 'Put' }) {
  const { name, symbol } = greeks[greek];
  return <th scope="col" className="mp-option-greek" title={name} aria-label={`${side} ${name}`}>{symbol}</th>;
}

export function OptionGreekCell({ greek, leg, scale }: { greek: Greek; leg: OptionLeg | null; scale: number }) {
  const value = leg?.[greek];
  if (value == null || !Number.isFinite(value)) return <td className="mp-option-greek mp-option-greek-missing">
    <span aria-hidden="true">—</span><span className="mp-sr-only">Unavailable</span>
  </td>;

  const { centered, name, unit } = greeks[greek];
  const detail = `${name} ${value > 0 ? '+' : ''}${value} ${unit}`;
  const width = Math.min(1, Math.abs(value) / (scale || 1)) * (centered ? 50 : 100);
  return <td className="mp-option-greek">
    <QuoteTooltip renderAnchor={(props) => <span {...props} className="mp-option-greek-indicator"
      tabIndex={0} role="img" aria-label={detail}>
      <span className="mp-option-greek-track" aria-hidden="true" data-centered={centered || undefined}>
        {value !== 0 && <span className="mp-option-greek-bar" data-greek={greek}
          data-direction={centered ? (value < 0 ? 'negative' : 'positive') : 'magnitude'} style={{ width: `${width}%` }} />}
      </span>
    </span>}>{detail}</QuoteTooltip>
  </td>;
}
