import { useEffect, type ReactNode } from 'react';
import { isShortcut, toggleFullscreen, useDeviceStore } from './stores/deviceStore';
import { MarketFeed, useMarketStore } from './stores/marketStore';

export function App({ children }: { children: ReactNode }) {
  const generation = useMarketStore(s => s.generation);

  useEffect(() => {
    const sync = () => useDeviceStore.setState({ fullscreen: Boolean(document.fullscreenElement) });
    function keydown(event: KeyboardEvent) {
      if (isShortcut(event) && event.key.toLowerCase() === 'f' && !event.repeat) toggleFullscreen();
    }
    document.addEventListener('fullscreenchange', sync);
    window.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      window.removeEventListener('keydown', keydown);
    };
  }, []);

  return (
    <>
      <MarketFeed key={generation} />
      {children}
    </>
  );
}
