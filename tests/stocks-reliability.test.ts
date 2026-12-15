import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import { fetchYahooJson } from '../server/src/routes/stocks.js';

function chartBody(price: number) {
  return {
    chart: {
      result: [
        {
          meta: {
            symbol: 'ZZTEST',
            longName: 'ZZ Test Corp',
            currency: 'USD',
            regularMarketPrice: price,
            regularMarketPreviousClose: price - 1,
          },
          timestamp: [1700000000, 1700086400],
          indicators: { quote: [{ close: [price - 1, price], volume: [100, 200] }] },
        },
      ],
    },
  };
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

describe('Stocks reliability: backoff and stale fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retries transient Yahoo failures with backoff then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce(okResponse({ hello: 'world' }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await fetchYahooJson<{ hello: string }>('https://example.test/x', {
      retries: 2,
      baseDelayMs: 1,
    });
    expect(out.hello).toBe('world');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 404 symbol-not-found', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      fetchYahooJson('https://example.test/x', { retries: 2, baseDelayMs: 1 }),
    ).rejects.toMatchObject({ code: 'SYMBOL_NOT_FOUND' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe('persisted last-known cache', () => {
    let app: ReturnType<typeof createApp>;
    beforeEach(() => {
      app = createApp(openDatabase(':memory:'));
    });

    it('serves the persisted quote as stale when Yahoo later fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okResponse(chartBody(50))));
      const live = await request(app).get('/api/stocks/quote/ZZTEST?range=1M').expect(200);
      expect(live.body.price).toBe(50);
      expect(live.body.stale).toBeUndefined();

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okResponse(chartBody(51))));
      await request(app).get('/api/stocks/quote/ZZTEST?range=3M').expect(200);

      // Jump the clock so the 30s in-memory cache is expired; only the persisted row remains.
      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow + 5 * 60 * 1000);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({}) }),
      );
      const stale = await request(app).get('/api/stocks/quote/ZZTEST?range=3M').expect(200);
      expect(stale.body.stale).toBe(true);
      expect(stale.body.price).toBe(51);
      expect(typeof stale.body.asOf).toBe('string');
    });

    it('returns an error when Yahoo fails and nothing is persisted', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({}) }),
      );
      await request(app).get('/api/stocks/quote/NEVERSEEN?range=1M').expect(502);
    });
  });
});
