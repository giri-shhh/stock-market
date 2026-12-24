import {Coordinator} from './market/subscriptions';
import { useEffect, type ReactNode } from 'react';
import { useDeviceStore } from './stores/deviceStore';
import { MarketFeed, useMarketStore } from './stores/marketStore';

export function App({ children }: { children: ReactNode }) {
  const generation = useMarketStore(s => s.generation);

  useEffect(() => {
    const sync = () => useDeviceStore.setState({ fullscreen: Boolean(document.fullscreenElement) });
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
    };
  }, []);

  return (
    <>
      <MarketFeed key={generation} />
      <Coordinator />
      {children}
    </>
  );
}
