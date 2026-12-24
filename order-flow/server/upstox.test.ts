import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUpstoxProvider } from './providers/upstox.mjs';

const nifty = { symbol: 'NIFTY', exch: 'NSE' };
const sensex = { symbol: 'SENSEX', exch: 'BSE' };
const tcs = { symbol: 'TCS', exch: 'NSE' };
const session = '2026-11-23';
const expiry = '2026-11-24';
const at = (date: string, time: string) => `${date}T${time}:00+05:30`;
const instrument = (exchange: string, symbol: string, key: string, id: string, type: string) => ({
  segment: `${exchange}_FO`,
  underlying_symbol: symbol,
  underlying_key: key,
  instrument_key: `${exchange}_FO|${id}`,
  instrument_type: type,
  expiry: Date.parse(at(expiry, '23:59')),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Upstox provider', () => {
  it('maps configured instruments by exchange and reuses baselines across polls', async () => {
    vi.stubEnv('UPSTOX_SYMBOLS', 'nifty, sensex');
    vi.stubEnv('UPSTOX_ACCESS_TOKEN', 'test-token');
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at(session, '10:00')));
    const niftyKey = 'NSE_INDEX|Nifty 50';
    const sensexKey = 'BSE_INDEX|SENSEX';
    const apiCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'assets.upstox.com') {
        expect(init.headers).toBeUndefined();
        const rows = url.pathname.endsWith('NSE.json.gz')
          ? [instrument('NSE', 'NIFTY', niftyKey, '1', 'CE'), instrument('NSE', 'NIFTY', niftyKey, '2', 'FUT')]
          : [instrument('BSE', 'SENSEX', sensexKey, '3', 'PE')];
        const json = JSON.stringify(rows);
        return url.pathname.endsWith('NSE.json.gz')
          ? new Response(new Uint8Array(gzipSync(json)))
          : new Response(json);
      }
      expect(init.headers).toMatchObject({ Authorization: 'Bearer test-token' });
      apiCalls.push(url.pathname);
      let data;
      if (url.pathname.endsWith('/quotes')) {
        expect(url.searchParams.get('instrument_key')).toBe(`${niftyKey},${sensexKey}`);
        data = {
          'BSE_INDEX:SENSEX': { instrument_token: sensexKey, prev_close_price: 80000 },
          'NSE_INDEX:Nifty 50': { instrument_token: niftyKey, prev_close_price: 24000 },
        };
      } else if (url.pathname.endsWith('/chain')) {
        expect(url.searchParams.get('expiry_date')).toBe(expiry);
        data = [{ underlying_spot_price: 24100, strike_price: 24100, call_options: { market_data: { ltp: 100, oi: 1200, prev_oi: 900 } } }];
      } else if (url.pathname.includes('/intraday/')) {
        data = { candles: [[at(session, '09:16'), 0, 0, 0, 24200, 50, 1040], [at(session, '09:15'), 0, 0, 0, 24180, 50, 1000]] };
      } else {
        expect(url.pathname).toContain('/days/1/2026-11-22/2026-11-08');
        data = { candles: [[at('2026-11-19', '00:00'), 0, 0, 0, 24000, 50, 800], [at('2026-11-20', '00:00'), 0, 0, 0, 24120, 50, 960]] };
      }
      return Response.json({ status: 'success', data });
    }));
    const provider = createUpstoxProvider([nifty, sensex, tcs]);
    await provider.init();
    expect(await provider.expiries(nifty)).toEqual([expiry]);
    expect(await provider.expiries(sensex)).toEqual([expiry]);
    expect(await provider.expiries(tcs)).toEqual([]);
    expect(await provider.futures(tcs, session)).toEqual([]);
    expect(await provider.optionChain(nifty, expiry)).toMatchObject({
      spot: 24100, prevClose: 24000, strikes: [{ strike: 24100, call: { ltp: 100, oi: 1200, prevOi: 900 } }],
    });
    const [months] = await Promise.all([provider.futures(nifty, session), provider.futures(nifty, session)]);
    expect(months).toEqual([{
      date: expiry, prevClose: 24120, prevOi: 960,
      candles: [{ at: Date.parse(at(session, '09:15')), close: 24180, oi: 1000 }, { at: Date.parse(at(session, '09:16')), close: 24200, oi: 1040 }],
    }]);
    expect(apiCalls.filter(path => path.endsWith('/quotes'))).toHaveLength(1);
    expect(apiCalls.filter(path => path.includes('/days/'))).toHaveLength(1);
  });

  it('reports a missing or rejected token without surfacing the upstream body', async () => {
    vi.stubEnv('UPSTOX_SYMBOLS', 'NIFTY');
    vi.stubEnv('UPSTOX_ACCESS_TOKEN', '');
    await expect(createUpstoxProvider([nifty]).init()).rejects.toThrow('Set UPSTOX_ACCESS_TOKEN');
    vi.stubEnv('UPSTOX_ACCESS_TOKEN', 'expired-token');
    vi.stubGlobal('fetch', vi.fn(async (input: string) => input.includes('assets.upstox.com')
      ? Response.json([instrument('NSE', 'NIFTY', 'NSE_INDEX|Nifty 50', '1', 'CE')])
      : new Response('private API response', { status: 401 })));
    await expect(createUpstoxProvider([nifty]).init()).rejects.toThrow(/^Upstox rejected the access token\./);
  });
});
