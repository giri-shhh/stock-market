import { create } from 'zustand';
import { config, interval, validTimezone } from '../config';

export interface Settings {
  timezone: string;
  format: '12h' | '24h';
  smooth: boolean;
  theme: 'classic' | 'black';
  showDate: boolean;
  showTimezone: boolean;
  tickMs: number;
}

export const defaults: Settings = {
  timezone: config.timezone, format: '24h', smooth: true, theme: 'classic',
  showDate: true, showTimezone: true, tickMs: config.tickMs,
};

const storageKey = 'market-pulse-device.settings.v1';

export function readSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return {
      timezone: validTimezone(raw.timezone) ? raw.timezone : defaults.timezone,
      format: raw.format === '12h' ? '12h' : '24h',
      theme: raw.theme === 'black' ? 'black' : 'classic',
      smooth: raw.smooth !== false,
      showDate: raw.showDate !== false,
      showTimezone: raw.showTimezone !== false,
      tickMs: interval(raw.tickMs, defaults.tickMs),
    };
  } catch {
    return defaults;
  }
}

export const useSettingsStore = create<Settings>(() => readSettings());

useSettingsStore.subscribe(settings => {
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  } catch {
    // A locked-down kiosk may only allow in-memory settings.
  }
});
