import { portfolioSessionRequest } from '@/features/portfolio/portfolioApi';

export const marketChatMessageLimit = 4000;
const interrupted = 'The reply was interrupted. Please try again.';

export class ChatStreamError extends Error {}

async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data: string[] = [];
  // A CR ends the line. A following LF, even in the next chunk, belongs to that same ending.
  let afterCr = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      let chunk = decoder.decode(value, { stream: true });
      if (chunk.length === 0) continue;
      if (afterCr && chunk[0] === '\n') chunk = chunk.slice(1);
      afterCr = chunk.endsWith('\r');
      buffer += chunk;
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) {
          const frame = data.length ? { event: event || 'message', data: data.join('\n') } : null;
          event = '';
          data = [];
          if (frame) yield frame;
          continue;
        }
        const separator = line.indexOf(':');
        const field = separator < 0 ? line : line.slice(0, separator);
        const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        if (field === 'data') data.push(value);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function streamMarketChat(token: string, message: string, conversationId: string | undefined,
  signal: AbortSignal, { onStart, onDelta }: { onStart: (id: string) => void; onDelta: (text: string) => void },
) {
  const response = await portfolioSessionRequest(token, '/api/ai/chat', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/problem+json' },
    body: JSON.stringify({ message, conversationId }),
  }, 'Market Pulse AI is unavailable.');
  if (!response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
    throw new ChatStreamError(interrupted);
  }

  let started = false;
  try {
    for await (const { event, data } of readEvents(response.body)) {
      signal.throwIfAborted();
      switch (event) {
        case 'start': {
          const payload = JSON.parse(data);
          if (started || typeof payload?.conversationId !== 'string' || !payload.conversationId) throw new ChatStreamError(interrupted);
          started = true;
          onStart(payload.conversationId);
          break;
        }
        case 'delta': {
          const payload = JSON.parse(data);
          if (!started || typeof payload?.text !== 'string') throw new ChatStreamError(interrupted);
          onDelta(payload.text);
          break;
        }
        case 'done':
          if (started) return;
          throw new ChatStreamError(interrupted);
        case 'error': {
          const payload = JSON.parse(data);
          throw new ChatStreamError(typeof payload?.message === 'string' ? payload.message : interrupted);
        }
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ChatStreamError) throw error;
  }
  throw new ChatStreamError(interrupted);
}
