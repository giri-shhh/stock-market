import { useEffect, useLayoutEffect, useRef } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { ClassicClockScreen } from '../ClassicClockScreen';
import { isShortcut, useDeviceStore } from '../stores/deviceStore';
import { resetMarket, useMarketStore } from '../stores/marketStore';
import { Controls } from './Controls';
import './simulator.css';

function toggleControls() {
  useDeviceStore.setState(s => ({ controls: !s.controls }));
}

function handleKey(event: KeyboardEvent) {
  if (!isShortcut(event)) return;
  const key = event.key.toLowerCase();
  if (event.repeat && !key.startsWith('arrow')) return;
  if (key === 's') toggleControls();
  if (key === 'arrowup' || key === 'arrowdown') {
    const delta = key === 'arrowup' ? 5 : -5;
    useDeviceStore.setState(s => ({ brightness: Math.min(100, Math.max(10, s.brightness + delta)) }));
  }
  if (useMarketStore.getState().mode !== 'MOCK') return;
  if (key === 'r') resetMarket();
  if (key === ' ') {
    event.preventDefault();
    useMarketStore.setState(s => ({ paused: !s.paused }));
  }
}

function Device() {
  const stage = useRef<HTMLDivElement>(null);
  const device = useRef<HTMLDivElement>(null);
  const brightness = useDeviceStore(s => s.brightness);
  const width = useDeviceStore(s => s.width);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || !device.current) return;
      const box = entry.contentRect;
      const scale = Math.min(1, box.width / device.current.offsetWidth, box.height / device.current.offsetHeight);
      device.current.style.transform = `scale(${scale})`;
    });
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div className="stage grid place-items-center" ref={stage}>
      <div className="device" ref={device} style={{ width: width * 2040 / 1920 }}>
        <div className="chassis" aria-hidden="true" />
        <div className="top-plate" aria-hidden="true" />
        <div className="hardware" aria-hidden="true">
          <i /><i /><div className="knob" />
        </div>
        <div className="bezel" aria-hidden="true">MARKET PULSE</div>
        <div className="glass">
          <div style={{ opacity: brightness / 100 }}><ClassicClockScreen /></div>
        </div>
      </div>
    </div>
  );
}

export default function Simulator() {
  const open = useDeviceStore(s => s.controls);
  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);
  return (
    <div className="simulator flex h-dvh w-screen">
      <Device />
      <button className="controls-toggle flex items-center gap-2" aria-expanded={open}
        aria-label="Simulator controls" onClick={toggleControls}>
        {open ? <X size={17} /> : <SlidersHorizontal size={16} />}
        {open ? 'Close' : 'Controls'}
      </button>
      {open && <Controls />}
    </div>
  );
}
