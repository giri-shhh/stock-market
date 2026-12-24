import { Dropdown } from '@/components/common/Dropdown';
import { useState } from 'react';
import { colors, flags, keys, numbers, presets, priceActionSettings, styles, type Options } from '@/features/market-pulse/indicators/price-action/settings';
import type { Trend } from '@/features/market-pulse/indicators/price-action/engine';

const tabs = ['Inputs', 'Visibility', 'Style', 'Advanced'] as const;
export function PriceActionSettings({ value, change, cancel }: {
  value: Options; change: (value: Options) => void; cancel: () => void;
}) {
  const [tab, setTab] = useState<typeof tabs[number]>('Inputs');
  return <>
    <div className="mp-pa-tabs" role="tablist">
      {tabs.map(name => <button type="button" key={name} role="tab" aria-selected={tab === name}
        onClick={() => setTab(name)}>{name}</button>)}
    </div>
    <div role="tabpanel">
      {tab === 'Inputs' && <label>Sensitivity preset
        <Dropdown className="mp-nifty-control" value="" onChange={e => {
          const [bars, distance] = presets[e.target.value];
          change({ ...value, left: bars, right: bars, distance });
        }}>
          <option disabled value="">Choose</option>
          {keys(presets).map(key => <option key={key}>{key}</option>)}
        </Dropdown>
      </label>}
      {keys(numbers).map(key => {
        const group = ['limit', 'spacing'].includes(key) ? 'Advanced' : ['width', 'opacity', 'font'].includes(key) ? 'Style' : 'Inputs';
        if (tab !== group) return null;
        const [name, , min, max, decimal] = numbers[key];
        return <label key={key}>{name}
          <input type="number" min={min} max={max} step={decimal ? 'any' : 1}
            value={Number.isFinite(value[key]) ? value[key] : ''}
            onChange={e => change({ ...value, [key]: e.target.valueAsNumber })} />
        </label>;
      })}
      {keys(flags).map(key => {
        if (tab !== (['current', 'previous', 'provisional', 'volume', 'notify'].includes(key) ? 'Advanced' : 'Visibility')) return null;
        return <label key={key}>{flags[key][0]}
          <input type="checkbox" checked={value[key]} disabled={key === 'previous' && value.current}
            onChange={e => change({ ...value, [key]: e.target.checked })} />
        </label>;
      })}
      {tab === 'Style' && <>
        <label>Line style<Dropdown className="mp-nifty-control" value={value.style}
          onChange={e => change({ ...value, style: e.target.value as Options['style'] })}>
          {styles.map(style => <option key={style}>{style}</option>)}
        </Dropdown></label>
        {keys(colors).map(key => <label key={key}>{colors[key][0]} color
          <input type="color" value={value[key]} onChange={e => change({ ...value, [key]: e.target.value })} />
        </label>)}
      </>}
    </div>
    <div className="mp-pa-actions">
      <button type="button" onClick={() => change(priceActionSettings())}>Reset to defaults</button>
      <button type="button" onClick={cancel}>Cancel</button>
      <button className="mp-nifty-control" type="submit">Apply</button>
    </div>
  </>;
}

const trends = { BULLISH: '↗ Bullish', BEARISH: '↘ Bearish', SIDEWAYS: '↔ Sideways', NEUTRAL: 'Neutral' };
export function TrendBadge({ trend = 'NEUTRAL', options }: { trend?: Trend; options: Options }) {
  const color = { BULLISH: options.up, BEARISH: options.down, SIDEWAYS: '#FBBF24', NEUTRAL: '#9ca3af' }[trend];
  return <span className="mp-pa-badge" style={{ color }}>{trends[trend]}</span>;
}

export const descriptions = {
  HH: 'Higher high', HL: 'Higher low', LH: 'Lower high', LL: 'Lower low', BOS: 'Break of structure', CHoCH: 'Change of character',
};

export function PriceActionLegend({ options: s }: { options: Options }) {
  const palette = { HH: s.up, HL: s.up, LH: s.down, LL: s.down, BOS: s.bullBreak, CHoCH: s.change };
  return <div className="mp-pa-key">
    {keys(descriptions).map(key => <span key={key} title={descriptions[key]}>
      <b style={{ color: palette[key] }}>{key}</b><span>{descriptions[key]}</span>
    </span>)}
  </div>;
}
