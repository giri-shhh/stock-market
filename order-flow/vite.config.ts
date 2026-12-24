/// <reference types="vitest" />
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { loadEnv, type Connect, type UserConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import proxy from 'http2-proxy';
import { homedir } from 'node:os';
import react from '@vitejs/plugin-react';
import path from 'path';
// @ts-expect-error Shared ESM middleware for the Node host and Vite.
import { serveGlobalIndices } from './server/globalIndices.mjs';
// @ts-expect-error Shared ESM middleware for the Node host and Vite.
import { stockLogoMiddleware } from './server/stockLogos.mjs';
// @ts-expect-error The demo middleware is a development-only ESM script.
import { calendarDemo } from './scripts/calendarDemo.mjs';
// @ts-expect-error Local ESM plugin is intentionally authored in JavaScript.
import widgetScope from './scripts/postcss-widget-scope.mjs';
// @ts-expect-error Local ESM plugin is intentionally authored in JavaScript.
import bucketSelectors from './scripts/postcss-bucket-selectors.mjs';

function tradingProxy(mode: string) {
  const { TRADING_API_TARGET } = loadEnv(mode, process.cwd(), 'TRADING_');
  return {
    '^/api/ai/chat(?:\\?|$)': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/v1/market/us/': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '^/api/admin/ipos/(?:extraction/statistics|documents/[a-f0-9-]+/reprocess)$': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/v1/screener/': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/v1/portfolio/': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/youtube/': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/v1/market/market-wars/stream': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '/api/v1/market/delta/': { target: TRADING_API_TARGET || 'http://127.0.0.1:8080', changeOrigin: true },
    '^/api/v1/market/forex(?:/[a-z]{3}-[a-z]{3}/candles)?(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/v1/market/upstox/mcx/(?:contracts|quotes|history|stream)(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/v1/market/upstox/indices/nifty-50/option-candles(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/v1/market/ipos(?:/[a-z0-9-]+(?:/documents(?:/(?:latest|status|[a-f0-9-]+/(?:view|download|extraction|quality|extraction-runs|search|pages/[0-9]+|(?:sections|tables)(?:/[a-z0-9-]+)?)))?)?|/documents/summary)?(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/v1/market/mutual-funds(?:/(?:categories|[0-9]+(?:/holdings)?))?(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/v1/market/treasury-yields(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
    '^/api/(?:v1/market/(?:btc/(?:quote|history(?:/coverage)?|stream)|eth/(?:quote|stream)|spot(?:/stream|/[A-Za-z0-9_-]+/(?:quote|stream|candles|history(?:/coverage)?|trades(?:/history)?|storage/status))?|watchlist(?:/[a-z0-9-]+/history)?|upstox(?:/order-book/(?:stream|history)|/stream|/pivot-history|/(?:nifty-50|usd-inr|wti)/candles|/stocks(?:/catalog|/screener|/[a-z0-9-]+/(?:listing|history|quote|stream|minute|daily|stats|depth|fundamentals|financials|corporate-actions|news|expiries|chain|futures|contract-depth))?|/indices(?:/[a-z0-9-]+/(?:summary|daily|minute|constituents|constituent-history|constituent-movement|expiries|chain(?:/stream)?|futures|depth(?:/stream)?))?)?|crude/brent(?:/history)?|commodities/[a-z0-9-]+(?:/(?:candles|status|metrics))?)|market-news/latest|market-events(?:/range)?)(?:\\?|$)': {
      target: TRADING_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
  };
}

// Vite 6 switches to HTTP/1.1 whenever server.proxy is set, even with TLS.
function httpsProxy(routes: Record<string, string | { target: string }>): Connect.NextHandleFunction {
  const upstreams = Object.entries(routes).map(([pattern, route]) => {
    const target = new URL(typeof route === 'string' ? route : route.target);
    const regex = pattern.startsWith('^') ? new RegExp(pattern) : null;
    return {
      matches: (url: string) => regex ? regex.test(url) : url.startsWith(pattern),
      target,
    };
  });
  return (req, res, next) => {
    const url = req.url ?? '/';
    const upstream = upstreams.find(route => route.matches(url));
    if (!upstream) return next();

    const { hostname, port, protocol, pathname } = upstream.target;
    proxy.web(req, res, {
      hostname,
      protocol: protocol === 'https:' ? 'https' : 'http',
      port: Number(port || (protocol === 'https:' ? 443 : 80)),
      path: pathname.replace(/\/$/, '') + url,
    }, error => {
      if (!error || res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502).end('API unavailable');
    });
  };
}

function devServer(mode: string, serve: boolean) {
  const env = loadEnv(mode, process.cwd(), ['DEV_WEB_', 'PORT']);
  const https = serve && env.DEV_WEB_HTTPS === 'true';
  const routes = { ...tradingProxy(mode), '/api': `http://127.0.0.1:${env.PORT || 8787}` };
  return {
    server: {
      host: env.DEV_WEB_HOST || '127.0.0.1',
      port: 5195,
      proxy: https ? undefined : routes,
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'market-dev-dependencies',
        config(config: UserConfig) {
          if (!serve || config.optimizeDeps?.noDiscovery) return;
          // Another dev server running with --force must not invalidate lazy imports here.
          // Read the merged port so a CLI --port override gets its own optimizer cache.
          return {
            cacheDir: config.cacheDir ?? 'node_modules/.vite-market-' + config.server?.port,
            optimizeDeps: { include: ['three', '@react-three/fiber', '@react-three/drei'] },
          };
        },
      },
      {
        name: 'global-indices',
        configureServer(server: import('vite').ViteDevServer) { server.middlewares.use('/api/global-indices', serveGlobalIndices); },
        configurePreviewServer(server: import('vite').PreviewServer) { server.middlewares.use('/api/global-indices', serveGlobalIndices); },
      },
      {
        name: 'stock-logos',
        configureServer(server: import('vite').ViteDevServer) { server.middlewares.use(stockLogoMiddleware); },
        configurePreviewServer(server: import('vite').PreviewServer) { server.middlewares.use(stockLogoMiddleware); },
      },
      ...(mode === 'calendar-demo' ? [calendarDemo()] : []),
      ...(https ? [
        basicSsl({ certDir: path.join(homedir(), '.order-flow', 'certs') }),
        {
          name: 'local-https-proxy',
          configureServer(server: import('vite').ViteDevServer) {
            server.middlewares.use(httpsProxy(routes));
          },
        },
      ] : []),
    ],
  };
}

export default defineConfig(({ mode, command, isPreview }) => ({
  define: { __UI_TOOL_ONLY__: JSON.stringify('market-flow') },
  ...devServer(mode, command === 'serve' && !isPreview && mode !== 'test'),
  css: { postcss: { plugins: [widgetScope(), bucketSelectors()] } },
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: {
    rollupOptions: {
      input: {
        markews: path.resolve(__dirname, 'index.html'),
        orderFlow: path.resolve(__dirname, 'order-flow.html'),
      },
    },
  },
  preview: { proxy: tradingProxy(mode) },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'server/**/*.test.ts'],
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    setupFiles: './src/setupTests.ts',
    testTimeout: 30000,
    hookTimeout: 30000,
  },
}));
