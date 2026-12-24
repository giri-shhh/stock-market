import { afterEach, describe, expect, it, vi } from 'vitest';
import { cryptoDataService, defaultCryptoAssets } from './cryptoDataService';

afterEach(() => vi.restoreAllMocks());

describe('cryptoDataService', () => {
  it('discovers each tracked asset once across quote currencies', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([
      { pair: 'I-BTC_INR', asset: 'BTC', quoteCurrency: 'INR', tracked: true, history: true, primary: true },
      { pair: 'B-BTC_USDT', asset: 'BTC', quoteCurrency: 'USDT', tracked: true },
      { pair: 'I-TON_INR', asset: 'TON', quoteCurrency: 'INR', tracked: true },
      { pair: 'I-SOL_INR', asset: 'SOL', quoteCurrency: 'INR', tracked: false },
    ]));
    const { signal } = new AbortController();
    await expect(cryptoDataService.loadAssets(signal)).resolves.toEqual(['BTC', 'TON']);
    expect(fetch).toHaveBeenCalledWith('/api/v1/market/spot', expect.objectContaining({ signal }));
  });

  it('requests USD prices and USD changes for every default asset in one batch', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      bitcoin: { usd: 60_000, usd_24h_change: -2, last_updated_at: 1_800_000_000 },
      tether: { usd: 0.9987, usd_24h_change: null, last_updated_at: 1_800_000_000 },
      ethereum: { usd: 1600, last_updated_at: null },
    }));
    const { signal } = new AbortController();
    const quotes = await cryptoDataService.loadQuotes(defaultCryptoAssets, signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetch.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://api.coingecko.com/api/v3/simple/price');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ids: 'bitcoin,ethereum,tether,binancecoin,usd-coin,ripple,solana,tron,hyperliquid,zcash,dogecoin,chainlink',
      vs_currencies: 'usd', include_24hr_change: 'true', include_last_updated_at: 'true',
    });
    expect(quotes).toEqual(new Map([
      ['BTC', { value: 60_000, change24h: -2, timestamp: 1_800_000_000_000 }],
      ['USDT', { value: 0.9987, change24h: null, timestamp: 1_800_000_000_000 }],
    ]));
  });

  it('looks up a custom asset by symbol in USD', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      ton: { usd: 2.1, usd_24h_change: 0.3, last_updated_at: 1_800_000_000 },
    }));
    const quotes = await cryptoDataService.loadQuotes(['TON'], new AbortController().signal);
    const url = new URL(String(fetch.mock.calls[0][0]));
    expect(url.searchParams.get('symbols')).toBe('ton');
    expect(quotes.get('TON')).toEqual({ value: 2.1, change24h: 0.3, timestamp: 1_800_000_000_000 });
  });
});
