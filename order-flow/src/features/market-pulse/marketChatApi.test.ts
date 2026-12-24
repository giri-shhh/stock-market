import { afterEach, expect, it, vi } from 'vitest';
import { streamMarketChat } from './marketChatApi';

afterEach(() => vi.unstubAllGlobals());

function sse(chunks: Uint8Array[]) {
  return new Response(new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

it('parses split CRLF, bare CR, multiline data and split UTF-8 while carrying the session and conversation', async () => {
  const bytes = new TextEncoder().encode(
    '\uFEFF: heartbeat\r\r' +
    'event: start\r\ndata: {"conversationId":\r\ndata: "conversation-1"}\r\n\r\n' +
    'event: delta\ndata: {"text":"₹ 200"}\n\n' +
    'event: delta\rdata: {"text":" today"}\r\r' +
    'event: done\r\ndata: {}\r\n\r\n',
  );
  const fetch = vi.fn().mockResolvedValue(sse(Array.from(bytes, (byte) => Uint8Array.of(byte))));
  vi.stubGlobal('fetch', fetch);
  const onStart = vi.fn();
  const onDelta = vi.fn();
  const { signal } = new AbortController();
  await streamMarketChat('session-1', 'Continue', 'conversation-1', signal, { onStart, onDelta });
  expect(onStart).toHaveBeenCalledExactlyOnceWith('conversation-1');
  expect(onDelta.mock.calls).toEqual([['₹ 200'], [' today']]);
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe('/api/ai/chat');
  expect(init).toMatchObject({ method: 'POST', signal, headers: { 'X-Portfolio-Session': 'session-1' } });
  expect(JSON.parse(init.body)).toEqual({ message: 'Continue', conversationId: 'conversation-1' });
});

it('retains emitted text but rejects an EOF without a complete done frame', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse([new TextEncoder().encode(
    'event:start\ndata:{"conversationId":"chat"}\n\nevent:delta\ndata:{"text":"Partial"}\n\nevent:done\ndata:{}\n',
  )])));
  const onDelta = vi.fn();
  await expect(streamMarketChat('session', 'hello', undefined, new AbortController().signal, {
    onStart: vi.fn(), onDelta,
  })).rejects.toThrow('The reply was interrupted.');
  expect(onDelta).toHaveBeenCalledExactlyOnceWith('Partial');
});
