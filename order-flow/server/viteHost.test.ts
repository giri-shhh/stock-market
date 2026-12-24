// @vitest-environment node

import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { createServer as createViteServer, resolveConfig } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Vite development host', () => {
  beforeEach(() => { vi.stubEnv('DEV_WEB_HTTPS', 'false'); });
  afterEach(() => vi.unstubAllEnvs());

  it('keeps lazy 3D dependencies stable when a second dev server rebuilds its cache', async () => {
    const main = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const preview = await resolveConfig({
      configFile: 'vite.config.ts', server: { port: 5198 }, optimizeDeps: { force: true },
    }, 'serve');
    expect(main.cacheDir).not.toBe(preview.cacheDir);
    for (const config of [main, preview]) {
      expect(config.optimizeDeps.include).toEqual(expect.arrayContaining(['three', '@react-three/fiber', '@react-three/drei']));
    }
  });

  it('negotiates HTTP/2 and streams API responses through the HTTPS dev server', async () => {
    const api = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${req.url}\n\n`);
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    try {
      vi.stubEnv('DEV_WEB_HTTPS', 'true');
      vi.stubEnv('TRADING_API_TARGET', `http://127.0.0.1:${(api.address() as AddressInfo).port}`);
      const vite = await createViteServer({
        configFile: 'vite.config.ts',
        optimizeDeps: { noDiscovery: true, include: [] },
        server: { watch: null, hmr: false },
      });
      try {
        const server = vite.httpServer!;
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const client = connect(`https://127.0.0.1:${(server.address() as AddressInfo).port}`, {
          ca: vite.config.server.https?.cert as string,
        });
        try {
          await once(client, 'connect');
          expect(client.alpnProtocol).toBe('h2');
          const path = '/api/v1/market/spot/stream?test=1';
          const request = client.request({ ':path': path });
          const [chunk] = await once(request, 'data');
          expect(chunk.toString()).toBe(`data: ${path}\n\n`);
        } finally {
          client.destroy();
        }
      } finally {
        await vite.close();
      }
    } finally {
      api.closeAllConnections();
      api.close();
    }
  });

  it.each([
    ['', '127.0.0.1'],
    ['0.0.0.0', '0.0.0.0'],
  ])('resolves DEV_WEB_HOST=%j to %s', async (configuredHost, expectedHost) => {
    vi.stubEnv('DEV_WEB_HOST', configuredHost);

    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');

    expect(config.server.host).toBe(expectedHost);
  });

  it('routes Treasury and mutual fund data to Trading in development and preview', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');

    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      const routes = Object.entries(proxy ?? {});
      for (const endpoint of ['ipos/acme/documents', 'ipos/documents/summary?ids=acme', 'ipos/acme/documents/status',
        'ipos/acme/documents/ab-cd/extraction', 'ipos/acme/documents/ab-cd/sections/ab-cd-s1?page=12',
        'ipos/acme/documents/ab-cd/search?q=offer', 'ipos/acme/documents/ab-cd/pages/12',
        'ipos/acme/documents/ab-cd/tables/ab-cd-t12-0', 'ipos/acme/documents/ab-cd/view', 'ipos/acme/documents/ab-cd/download', 'ipos/acme/documents/latest?type=RHP',
        'treasury-yields', 'mutual-funds?page=2', 'mutual-funds/categories', 'mutual-funds/120716',
        'mutual-funds/120716/holdings', 'forex', 'forex/usd-jpy/candles?interval=M15']) {
        const trading = routes.find(([path]) => path.startsWith('^') && new RegExp(path).test('/api/v1/market/' + endpoint));
        expect(trading?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
      }
    }
  });

  it('routes only the chat endpoint to Trading in development and preview', async () => {
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      const route = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^') && new RegExp(key).test('/api/ai/chat'));
      expect(route?.[1]).toEqual({ target: 'http://127.0.0.1:8080', changeOrigin: true });
      expect(new RegExp(route![0]).test('/api/ai/chat-other')).toBe(false);
    }
  });

  it('routes both market calendar endpoints to Trading outside demo mode', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const paths = ['/api/market-events?days=7', '/api/market-events/range?from=2026-10-26&to=2026-12-07'];

    expect(config.plugins.some((plugin) => plugin.name === 'market-calendar-demo')).toBe(false);
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      for (const path of paths) {
        const match = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^') && new RegExp(key).test(path));
        expect(match?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
      }
    }
    const demo = await resolveConfig({ configFile: 'vite.config.ts', mode: 'calendar-demo' }, 'serve');
    const build = await resolveConfig({ configFile: 'vite.config.ts', mode: 'calendar-demo' }, 'build');
    expect(demo.plugins.some((plugin) => plugin.name === 'market-calendar-demo')).toBe(true);
    expect(build.plugins.some((plugin) => plugin.name === 'market-calendar-demo')).toBe(false);
  });

  it('routes tracker, issuer detail and private applications to Trading in dev and preview', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const paths = ['/api/v1/market/ipos?status=all', '/api/v1/market/ipos/example-ipo', '/api/v1/market/ipos/search?q=food',
      '/api/v1/market/upstox/stocks/catalog', '/api/v1/market/upstox/indices/nifty-50/chain/stream?expiry=2026-12-08',
      '/api/v1/market/market-wars/stream', '/api/v1/market/market-wars/stream?replayStart=1796410702327',
      '/api/v1/portfolio/ipo-accounts', '/api/v1/portfolio/ipo-applications?account=UPSTOX%3Aprimary'];
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      for (const path of paths) {
        const route = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^')
          ? new RegExp(key).test(path) : path.startsWith(key));
        expect(route?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
      }
    }
  });

  it('forwards historical movement with both range dates to Trading in dev and preview', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const path = '/api/v1/market/upstox/indices/nifty-50/constituent-movement?start=2026-11-17&end=2026-12-07';
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      const route = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^') && new RegExp(key).test(path));
      expect(route?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
    }
  });

  it('routes canonical Nifty option candle requests with their date window to Trading', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const path = '/api/v1/market/upstox/indices/nifty-50/option-candles?contract=NSE_FO%7C42758&expiry=2026-12-08&from=2026-12-01&through=2026-12-08';
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      const route = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^') && new RegExp(key).test(path));
      expect(route?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
    }
  });

  it('forwards MCX contract history and streaming with the same query parameters', async () => {
    vi.stubEnv('TRADING_API_TARGET', 'http://127.0.0.1:18080');
    const config = await resolveConfig({ configFile: 'vite.config.ts' }, 'serve');
    const base = '/api/v1/market/upstox/mcx/';
    const query = '?instrumentKey=MCX_FO%7C559933&expiry=2027-02-05';
    for (const proxy of [config.server.proxy, config.preview.proxy]) {
      for (const path of ['contracts', 'quotes', `history${query}&range=minute`, `stream${query}`]) {
        const route = Object.entries(proxy ?? {}).find(([key]) => key.startsWith('^') && new RegExp(key).test(base + path));
        expect(route?.[1]).toEqual({ target: 'http://127.0.0.1:18080', changeOrigin: true });
      }
    }
  });
});
