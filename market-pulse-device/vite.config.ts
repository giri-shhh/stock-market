import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwind()],
  server: {
    host: '127.0.0.1', port: 5196, strictPort: true,
    proxy: {
      '^/api/(v1/(device|market)/|market-news/)': {
        target: loadEnv(mode, process.cwd(), 'TRADING_').TRADING_API_TARGET || 'http://127.0.0.1:8080',
        timeout: 45000,
      },
    },
  },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
}));
