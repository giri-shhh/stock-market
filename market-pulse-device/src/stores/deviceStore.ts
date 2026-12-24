import { create } from 'zustand';
import { config } from '../config';

export const displayDefaults = { brightness: 100, width: config.width };

export function isShortcut(event: KeyboardEvent) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return false;
  return !(event.target instanceof Element && event.target.closest('input, select, button, textarea, [contenteditable]'));
}

export function toggleFullscreen() {
  const request = document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
  void request.catch(() => console.warn('Fullscreen is unavailable in this browser context.'));
}

interface DeviceState {
  mode: 'DEVICE' | 'SIMULATOR';
  screen: 'classic';
  brightness: number;
  width: number;
  fullscreen: boolean;
  offline: boolean;
  controls: boolean;
}

export const useDeviceStore = create<DeviceState>(() => ({
  mode: config.deviceMode === 'SIMULATOR' && /^\/simulator\/?$/.test(location.pathname)
    ? 'SIMULATOR' : 'DEVICE',
  screen: 'classic',
  ...displayDefaults,
  fullscreen: Boolean(document.fullscreenElement),
  offline: false,
  controls: false,
}));
