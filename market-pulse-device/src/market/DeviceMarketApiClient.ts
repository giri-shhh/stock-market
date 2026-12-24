import { config } from '../config';

export class SessionRequired extends Error {}

export function endpoint(path: string) {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || (url.protocol !== 'https:' &&
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
    throw new Error('Use a same-origin HTTPS endpoint or loopback.');
  }
  return url;
}

async function read(path: string, signal: AbortSignal) {
  const response = await fetch(endpoint(config.base + '/market/' + path), {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if ([401, 403].includes(response.status)) throw new SessionRequired();
  if (!response.ok) throw new Error('Market request failed');
  return response.json();
}

export const api = {
  snapshot: (signal: AbortSignal) => read('snapshot', signal),
  history: (signal: AbortSignal, symbols?: string[]) =>
    read('history?points=' + config.points + (symbols?.length ? '&symbols=' + symbols.join(',') : ''), signal),
  async unlock(pin: string) {
    const response = await fetch(endpoint(config.base + '/unlock'), {
      method: 'POST', redirect: 'error', headers: { 'X-Portfolio-Pin': pin }, signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(response.status === 429 ? 'Try again later' : 'Unlock failed');
  },
};
