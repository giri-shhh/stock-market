import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useDeviceStore } from './stores/deviceStore';
import { ScreenManager } from './core/ScreenManager';
import './styles/display.css';
import './styles/device.css';

async function start() {
  const Screen = useDeviceStore.getState().mode === 'SIMULATOR'
    ? (await import('./simulator/Simulator')).default
    : ScreenManager;
  createRoot(document.getElementById('root')!).render(
    <StrictMode><App><Screen /></App></StrictMode>,
  );
}

void start();
