import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useDeviceStore } from './stores/deviceStore';
import { ClassicClockScreen } from './ClassicClockScreen';
import './styles/display.css';

async function start() {
  const Screen = useDeviceStore.getState().mode === 'SIMULATOR'
    ? (await import('./simulator/Simulator')).default
    : ClassicClockScreen;
  createRoot(document.getElementById('root')!).render(
    <StrictMode><App><Screen /></App></StrictMode>,
  );
}

void start();
