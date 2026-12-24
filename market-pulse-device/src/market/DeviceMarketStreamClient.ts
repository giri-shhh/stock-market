import { config } from '../config';
import { endpoint, SessionRequired } from './DeviceMarketApiClient';

// Fetch exposes authorization failures and lets one AbortController close both REST and SSE.
export async function stream(signal: AbortSignal, receive: (event: string, frame: unknown) => void) {
  const response = await fetch(endpoint(config.stream), {
    signal, redirect: 'error', cache: 'no-store', headers: { Accept: 'text/event-stream' },
  });
  if ([401, 403].includes(response.status)) throw new SessionRequired();
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Stream unavailable');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + value).replaceAll('\r\n', '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const lines = buffer.slice(0, end).split('\n');
        buffer = buffer.slice(end + 2);
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message';
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (data && !signal.aborted) receive(event, JSON.parse(data));
      }
      if (buffer.length > 65536) throw new Error('Oversized market event');
    }
  } finally {
    await reader.cancel();
  }
}
