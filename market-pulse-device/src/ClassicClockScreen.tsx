import { memo } from 'react';
import { AnalogClock } from './clock/AnalogClock';
import { MarketPanel } from './market/MarketPanel';
import { useSettingsStore } from './stores/settingsStore';

export const ClassicClockScreen = memo(function ClassicClockScreen() {
  const theme = useSettingsStore(s => s.theme);
  return (
    <main className="display grid" data-theme={theme}>
      <AnalogClock />
      <MarketPanel />
    </main>
  );
});
