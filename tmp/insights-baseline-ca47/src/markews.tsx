import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { MarketPulseRoutes } from '@/features/market-pulse/MarketPulseRoutes';
import { applyTheme, readStoredTheme } from '@/lib/applyTheme';
import '@/styles/market-pulse.css';
import '@/styles/market-flags.css';
import '@/styles/market-pulse-index.css';
import '@/styles/market-pulse-detail.css';
import '@/styles/market-pulse-stock.css';
import '@/styles/market-pulse-tradingview.css';

applyTheme(readStoredTheme('dark'), false);

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><MarketPulseRoutes /></BrowserRouter></StrictMode>,
);
