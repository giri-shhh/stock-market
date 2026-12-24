export function validTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function interval(value: unknown, fallback: number) {
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const ms = Number(value);
  return Number.isInteger(ms) && ms >= 250 && ms <= 60000 ? ms : fallback;
}

export function readConfig(env: Record<string, string | undefined>) {
  const number = (value: string | undefined, min: number, max: number, fallback: number) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const base = (env.VITE_API_BASE_URL || '/api/v1/device').replace(/\/$/, '');
  const width = Number(env.VITE_DISPLAY_WIDTH);
  const height = Number(env.VITE_DISPLAY_HEIGHT);
  const validSize = Number.isInteger(width) && Number.isInteger(height)
    && width >= 640 && width <= 7680 && width * 3 === height * 8;
  return {
    deviceMode: env.VITE_DEVICE_MODE === 'DEVICE' ? 'DEVICE' as const : 'SIMULATOR' as const,
    marketMode: env.VITE_MARKET_DATA_MODE === 'LIVE' ? 'LIVE' as const : 'MOCK' as const,
    width: validSize ? width : 1920,
    height: validSize ? height : 720,
    timezone: validTimezone(env.VITE_DEFAULT_TIMEZONE) ? env.VITE_DEFAULT_TIMEZONE : 'Asia/Kolkata',
    tickMs: interval(env.VITE_MARKET_UPDATE_INTERVAL_MS, 1000),
    sampleMs: interval(env.VITE_SPARKLINE_INTERVAL_MS, 10000),
    base,
    stream: env.VITE_MARKET_STREAM_URL || base + '/market/stream',
    points: number(env.VITE_MARKET_HISTORY_POINTS, 4, 150, 120),
    cacheMs: number(env.VITE_MARKET_CACHE_INTERVAL_MS, 30000, 300000, 30000),
    retryMs: number(env.VITE_RECONNECT_MAX_DELAY_MS, 1000, 120000, 30000),
  };
}

export const config = readConfig(import.meta.env);
