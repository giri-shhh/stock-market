export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

export function number(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export function barVolume(value: unknown) {
  const volume = number(value);
  return volume !== null && volume >= 0 ? volume : null;
}

export function timestamp(value: unknown) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export class SpotHttpError extends Error {
  constructor(readonly status: number) { super(`Spot API returned HTTP ${status}`); }
}

export async function getSpotJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new SpotHttpError(response.status);
  return response.json();
}

export function subscribeSpot(path: string, listeners: Record<string, (data: unknown) => void>, onError: () => void,
  onOpen?: () => void) {
  if (typeof EventSource === 'undefined') {
    queueMicrotask(onError);
    return () => {};
  }
  const stream = new EventSource(path);
  for (const [name, handle] of Object.entries(listeners)) {
    stream.addEventListener(name, (event: MessageEvent<string>) => {
      let data: unknown;
      try { data = JSON.parse(event.data); } catch { return; }
      handle(data);
    });
  }
  stream.onerror = onError;
  if (onOpen) stream.onopen = onOpen;
  return () => stream.close();
}
