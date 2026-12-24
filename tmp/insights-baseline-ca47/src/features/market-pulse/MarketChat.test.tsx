import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MarketChat } from './MarketChat';

afterEach(() => vi.unstubAllGlobals());

it('keeps the conversation on close, stops a streamed reply, and accepts a follow-up', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const encode = (text: string) => new TextEncoder().encode(text);
  const fetch = vi.fn().mockImplementation((path: string, init: RequestInit) => {
    if (path.endsWith('/unlock')) return Promise.resolve(Response.json({
      token: 'chat-session', ownerKey: 'owner', expiresInSeconds: 300,
    }));
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        stream = controller;
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } }));
  });
  vi.stubGlobal('fetch', fetch);
  render(<MarketChat />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Market Pulse AI' }));
  const dialog = screen.getByRole('dialog', { name: 'Market Pulse AI' });
  fireEvent.change(within(dialog).getByLabelText('Portfolio PIN'), { target: { value: '1234' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unlock chat' }));

  fireEvent.change(await within(dialog).findByLabelText('Message'), { target: { value: 'Define open interest' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' }));
  expect(within(dialog).getByText('Define open interest')).toBeVisible();
  await act(async () => stream.enqueue(encode('event:start\ndata:{"conversationId":"chat-1"}\n\n' +
    'event:delta\ndata:{"text":"Open contracts"}\n\n')));
  expect(within(dialog).getByText('Open contracts')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close chat' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open Market Pulse AI' }));
  expect(screen.getByText('Open contracts')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
  expect(await screen.findByText('Reply stopped.')).toBeVisible();
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);

  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Give an example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ message: 'Give an example', conversationId: 'chat-1' });
  await act(async () => {
    stream.enqueue(encode('event:start\ndata:{"conversationId":"chat-1"}\n\n' +
      'event:delta\ndata:{"text":"One example"}\n\nevent:done\ndata:{}\n\n'));
    stream.close();
  });
  expect(screen.getByText('One example')).toBeVisible();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
});
