import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSettingsStore } from '../stores/settingsStore';
import { createClockReader, handAngles } from './time';

const Markers = memo(function Markers() {
  return Array.from({ length: 60 }, (_, i) => {
    const cardinal = i % 15 === 0;
    const major = i % 5 === 0;
    return (
      <line key={i} transform={`rotate(${i * 6})`} x1="0" x2="0" y1="-323"
        y2={cardinal ? -257 : major ? -265 : -298}
        stroke={major ? 'var(--clock-hand)' : 'var(--clock-marker)'}
        strokeWidth={cardinal ? 7 : major ? 6 : 1.7} strokeLinecap="round" />
    );
  });
});

export const AnalogClock = memo(function AnalogClock() {
  const hour = useRef<SVGLineElement>(null);
  const minute = useRef<SVGLineElement>(null);
  const second = useRef<SVGLineElement>(null);
  const pivot = useId();
  const timezone = useSettingsStore(s => s.timezone);
  const format = useSettingsStore(s => s.format);
  const smooth = useSettingsStore(s => s.smooth);
  const showDate = useSettingsStore(s => s.showDate);
  const showZone = useSettingsStore(s => s.showTimezone);
  const read = useMemo(() => createClockReader(timezone, format), [timezone, format]);
  const [display, setDisplay] = useState(() => read(Date.now()));

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let timer = 0;
    let wall = read(Date.now());
    let lastMinute = -1;

    function draw() {
      const now = Date.now();
      const currentMinute = Math.floor(now / 60000);
      if (currentMinute !== lastMinute) {
        lastMinute = currentMinute;
        wall = read(now);
        setDisplay(wall);
      }
      const sweep = smooth && !motion.matches;
      const angles = handAngles(wall.hour, wall.minute, Math.floor(now / 1000) % 60, sweep ? now % 1000 : 0);
      // Absolute SVG transforms have no CSS interpolation across the 360° boundary.
      hour.current?.setAttribute('transform', `rotate(${angles.hour})`);
      minute.current?.setAttribute('transform', `rotate(${angles.minute})`);
      second.current?.setAttribute('transform', `rotate(${angles.second})`);
      if (sweep) frame = requestAnimationFrame(draw);
      else timer = window.setTimeout(draw, 1000 - now % 1000);
    }

    function stop() {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    }

    function sync() {
      stop();
      if (!document.hidden) draw();
    }

    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      stop();
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [read, smooth]);

  const label = [display.meridiem, showZone && display.zone].filter(Boolean).join(' ');
  return (
    <svg className="clock size-full" viewBox="-360 -360 720 720" role="img"
      aria-label={`${display.time} ${label} ${showDate ? display.date : ''}`}>
      <defs>
        <linearGradient id={pivot} x2="0.4" y2="1">
          <stop stopColor="#ffcf80" />
          <stop offset=".32" stopColor="var(--clock-accent)" />
          <stop offset="1" stopColor="#cf5000" />
        </linearGradient>
      </defs>
      <Markers />
      <g stroke="var(--clock-hand)" strokeLinecap="round">
        <line ref={hour} y2="-146" strokeWidth="21" />
        <line ref={minute} y2="-240" strokeWidth="12" />
        <line ref={second} y1="38" y2="-284" stroke="var(--clock-accent)" strokeWidth="4.2" />
      </g>
      <circle r="18" stroke="#572100" strokeWidth="2" fill={`url(#${pivot})`} />
      <circle r="14.5" fill="#f97700" />
      {/* Dim passing hands only behind the readout, leaving the dial transparent. */}
      <g fill="var(--background)" opacity=".78">
        <rect x="-96" y="107" width="192" height="61" rx="20" />
        {label && <rect x={-label.length * 8} y="177" width={label.length * 16} height="26" rx="10" />}
        {showDate && <rect x="-96" y={label ? 214 : 187} width="192" height="28" rx="10" />}
      </g>
      <g textAnchor="middle" className="clock-text">
        <text y="163" className="time">{display.time}</text>
        {label && <text y="199" className="zone">{label}</text>}
        {showDate && <text y={label ? 237 : 210} className="date">{display.date}</text>}
      </g>
    </svg>
  );
});
