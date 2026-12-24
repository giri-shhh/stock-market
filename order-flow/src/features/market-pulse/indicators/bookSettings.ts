export const intervals = [5, 15, 30, 60, 300];

export function bookSettings(value?: Partial<BookSettings> | null): BookSettings {
  return {
    heatmap: value?.heatmap !== false,
    intensity: percentage(value?.intensity, 65),
    profile: value?.profile !== false,
    walls: value?.walls !== false,
    threshold: percentage(value?.threshold, 30),
    imbalance: value?.imbalance !== false,
    seconds: intervals.find(interval => interval === value?.seconds) ?? 15,
    collapsed: value?.collapsed === true,
  };
}

export interface BookSettings {
  heatmap: boolean;
  intensity: number;
  profile: boolean;
  walls: boolean;
  threshold: number;
  imbalance: boolean;
  seconds: number;
  collapsed: boolean;
}

function percentage(value: number | undefined, fallback: number) {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 100 ? value : fallback;
}
