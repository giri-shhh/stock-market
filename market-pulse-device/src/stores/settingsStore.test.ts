// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { readConfig } from '../config';
import { defaults, readSettings, useSettingsStore } from './settingsStore';

afterEach(() => {
  useSettingsStore.setState(defaults);
  localStorage.clear();
});

it('validates each environment value and keeps LIVE explicit', () => {
  expect(readConfig({
    VITE_DISPLAY_WIDTH: '1920', VITE_DISPLAY_HEIGHT: '1080',
    VITE_DEFAULT_TIMEZONE: 'Bad/Zone', VITE_SPARKLINE_INTERVAL_MS: '-1',
    VITE_MARKET_DATA_MODE: 'LIVE', VITE_MARKET_UPDATE_INTERVAL_MS: 'Infinity',
  })).toEqual({ ...readConfig({}), marketMode: 'LIVE' });
});

it('persists settings and recovers from corrupt storage', () => {
  useSettingsStore.setState({ format: '12h', smooth: false });
  expect(readSettings()).toMatchObject({ format: '12h', smooth: false });
  const key = localStorage.key(0)!;
  localStorage.setItem(key, '{broken');
  expect(readSettings()).toEqual(defaults);
  localStorage.setItem(key, JSON.stringify({ timezone: 'not-a-zone', tickMs: {}, smooth: 'no', showDate: false }));
  expect(readSettings()).toEqual({ ...defaults, showDate: false });
});
