import { createContext, useContext, useState, type ReactNode } from 'react';
import type { ConstituentCloses } from '@/features/market-pulse/indexDataService';
import type { MovementRange } from '@/features/market-pulse/niftyMovementRange';
import type { MovementStock } from '@/features/market-pulse/niftyMovementModel';

type Selection = { id: string; focusDetails: boolean } | null;
const MovementSelectionContext = createContext<{
  selection: Selection;
  select: (selection: Selection) => void;
  range?: MovementRange;
  history: readonly ConstituentCloses[];
  closed: boolean;
} | null>(null);

export function MovementSelection({ children, stocks, range, history = [], closed = false }: {
  children: ReactNode; stocks: MovementStock[]; range?: MovementRange;
  history?: readonly ConstituentCloses[]; closed?: boolean;
}) {
  const [selection, select] = useState<Selection>(null);
  if (selection && !stocks.some(({ id }) => id === selection.id)) select(null);
  return <MovementSelectionContext.Provider value={{ selection, select, range, history, closed }}>
    {children}
  </MovementSelectionContext.Provider>;
}

export function useMovementSelection() {
  return useContext(MovementSelectionContext)!;
}
