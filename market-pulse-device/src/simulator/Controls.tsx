import {prefs,set as setPreference} from '../core/preferences';
import {SimulatorNavigation} from './Hardware';
import { Maximize, Minimize, Pause, Play, RotateCcw } from 'lucide-react';
import { config } from '../config';
import { displayDefaults, toggleFullscreen, useDeviceStore } from '../stores/deviceStore';
import { resetMarket, switchMode, useMarketStore } from '../stores/marketStore';
import { order } from '../market/liveData';
import { defaults, useSettingsStore } from '../stores/settingsStore';

function Toggle({ label, on, change }: { label: string; on: boolean; change: (on: boolean) => void }) {
  return (
    <label>{label}
      <input type="checkbox" role="switch" checked={on} onChange={e => change(e.target.checked)} />
    </label>
  );
}

const widths = [...new Set([1280, 1920, 2560, config.width])].sort((a, b) => a - b);
const intervals = [...new Set([500, 1000, 2000, 5000, config.tickMs])].sort((a, b) => a - b);

function LiveControls() {
  const { live, instruments, lastUpdated, health } = useMarketStore();
  const format = (time: number) => time ? new Date(time).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' }) : '—';
  return (
    <div className="diagnostics">
      <dl>
        <dt>Backend</dt><dd>{health.backend}</dd>
        <dt>Upstox{health.backend !== 'CONNECTED' && ' (last)'}</dt><dd>{health.provider}</dd>
        <dt>Last quote · IST</dt><dd>{format(lastUpdated)}</dd>
        <dt>Last SSE event · IST</dt><dd>{format(health.lastHeartbeat)}</dd>
        <dt>Messages / retries</dt><dd>{health.messages} / {health.retries}</dd>
        <dt>Snapshot round trip</dt><dd>{health.latency === undefined ? '—' : health.latency + ' ms'}</dd>
      </dl>
      <h2>{health.backend === 'CONNECTED' ? 'Subscribed' : 'Requested'} · {order.length}</h2>
      {Object.values(instruments).map(q => <div key={q.id}>
        <div className="flex justify-between"><strong>{q.symbol}</strong> {q.marketStatus} · {q.dataStatus}</div>
        {q.contract && <div>{q.contract.tradingSymbol} · {q.contract.instrumentKey}</div>}
        <div>{q.sessionDate} {format(q.lastUpdated)} {q.contract && '· Exp ' + q.contract.expiry}</div>
      </div>)}
      <div className="flex gap-2">
        <button disabled={health.backend !== 'CONNECTED'} onClick={() => void live?.refresh()}>Refresh snapshot</button>
        <button disabled={health.backend !== 'CONNECTED'} onClick={() => void live?.history()}>Reload history</button>
      </div>
      <button onClick={() => {if(confirm("Clear cached market data?"))live?.clearCache()}}>Clear cached market data</button>
    </div>
  );
}

export function Controls() {
  const brightness=prefs(p=>p.brightness);
  const { width, offline, fullscreen } = useDeviceStore();
  const paused = useMarketStore(s => s.paused);
  const mode = useMarketStore(s => s.mode);
  const closed = useMarketStore(s => s.closed);
  const settings = useSettingsStore();
  const set = useSettingsStore.setState;
  return (
    <aside className="controls" aria-label="Simulator controls">
      <h1>Simulator</h1>
      <fieldset>
        <legend>Display</legend>
        <label>Resolution
          <select value={width} onChange={e => useDeviceStore.setState({ width: Number(e.target.value) })}>
            {widths.map(w => <option key={w} value={w}>{w} × {w * 3 / 8}</option>)}
          </select>
        </label>
        <label>Brightness preview
          <input type="range" min="10" max="100" step="5" value={brightness}
            onChange={e => setPreference({ brightness: Number(e.target.value) })} />
          <output>{brightness}%</output>
        </label>
        <button onClick={toggleFullscreen}>
          {fullscreen ? <Minimize /> : <Maximize />} {fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        </button>
      </fieldset>
      <fieldset>
        <legend>Market feed</legend>
        <label>Data mode
          <select value={mode} onChange={e => switchMode(e.target.value === 'LIVE' ? 'LIVE' : 'MOCK')}>
            <option>MOCK</option><option>LIVE</option>
          </select>
        </label>
        <Toggle label="Network offline" on={offline} change={offline => useDeviceStore.setState({ offline })} />
        {mode === 'LIVE' ? <LiveControls /> : <>
        <Toggle label="Market closed" on={closed} change={closed => useMarketStore.setState({ closed })} />
        <label>Update every
          <select value={settings.tickMs} onChange={e => set({ tickMs: Number(e.target.value) })}>
            {intervals.map(ms => <option key={ms} value={ms}>{ms / 1000} s</option>)}
          </select>
        </label>
        <div className="flex gap-2">
          <button onClick={() => useMarketStore.setState({ paused: !paused })}>
            {paused ? <Play /> : <Pause />} {paused ? 'Resume' : 'Pause'}
          </button>
          <button onClick={resetMarket}><RotateCcw /> Reset data</button>
        </div>
        </>}
      </fieldset>
      <fieldset>
        <legend>Clock</legend>
        <Toggle label="12-hour time" on={settings.format === '12h'} change={on => set({ format: on ? '12h' : '24h' })} />
        <Toggle label="Smooth second hand" on={settings.smooth} change={smooth => set({ smooth })} />
        <Toggle label="Show date" on={settings.showDate} change={showDate => set({ showDate })} />
        <Toggle label="Show timezone" on={settings.showTimezone} change={showTimezone => set({ showTimezone })} />
        <Toggle label="Pure black" on={settings.theme === 'black'} change={on => set({ theme: on ? 'black' : 'classic' })} />
        <button onClick={() => {
          set(defaults);
          useDeviceStore.setState(displayDefaults);
        }}>Reset settings</button>
      </fieldset>
      <SimulatorNavigation/>
    </aside>
  );
}
