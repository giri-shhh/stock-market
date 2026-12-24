import { useCallback, useEffect, useRef, useState } from 'react';
import { dashboardDataService, type DashboardDataService } from './dashboardDataService';
import type { DashboardSnapshot, MarketRange } from './marketTypes';

interface DashboardState {
  snapshot: DashboardSnapshot | null;
  lastRefreshed: string | null;
  loading: boolean;
  error: string | null;
}

export function useDashboard(service: DashboardDataService = dashboardDataService) {
  const [range, setRange] = useState<MarketRange>('1D');
  const [state, setState] = useState<DashboardState>({
    snapshot: null, lastRefreshed: null, loading: true, error: null,
  });
  const currentRequest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++currentRequest.current;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const snapshot = await service.loadSnapshot();
      if (request !== currentRequest.current) return;
      setState({ snapshot, lastRefreshed: new Date().toISOString(), loading: false, error: null });
    } catch {
      if (request !== currentRequest.current) return;
      setState((previous) => ({
        ...previous, loading: false,
        error: previous.snapshot ? 'Refresh failed. Showing the previous snapshot.' : 'Could not load the market snapshot.',
      }));
    }
  }, [service]);

  useEffect(() => {
    void refresh();
    return () => { currentRequest.current += 1; };
  }, [refresh]);

  return { ...state, range, setRange, refresh };
}
