import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import { evaluateStockAlert, runStockAlertCheck } from '../server/src/services/stockAlerts.js';
import {
  alignReturns,
  relativeStrengthIndex,
  simpleMovingAverage,
} from '../shared/src/analytics/technicals.js';
import type { AlertsResponse } from '../shared/src/types/api.js';

describe('technicals', () => {
  it('computes simple moving average with null warmup', () => {
    expect(simpleMovingAverage([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(simpleMovingAverage([1, 2], 3)).toEqual([null, null]);
  });

  it('computes RSI: 100 for monotonic gains, lower after a drop', () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    const rsiUp = relativeStrengthIndex(up, 14);
    expect(rsiUp[13]).toBeNull();
    expect(rsiUp[14]).toBe(100);
    const rsiDrop = relativeStrengthIndex([...up, 90], 14);
    expect(rsiDrop[20]!).toBeLessThan(100);
    expect(rsiDrop[20]!).toBeGreaterThan(0);
  });

  it('aligns benchmark returns with carry-forward and rebases to 0%', () => {
    const stock = [
      { timestamp: 100, date: 'd1', close: 10 },
      { timestamp: 200, date: 'd2', close: 11 },
      { timestamp: 300, date: 'd3', close: 12 },
    ];
    const bench = [
      { timestamp: 100, date: 'd1', close: 200 },
      { timestamp: 250, date: 'd2b', close: 220 },
    ];
    const out = alignReturns(stock, bench);
    expect(out.map((p) => p.stockPct)).toEqual([0, 10, 20]);
    expect(out.map((p) => p.benchPct)).toEqual([0, 0, 10]);
  });
});

describe('evaluateStockAlert', () => {
  const snap = { price: 100, changePct: -6, currency: 'USD', fiftyTwoWeekHigh: 101, fiftyTwoWeekLow: 60 };
  it('handles above / below', () => {
    expect(evaluateStockAlert({ kind: 'above', threshold: 99 }, snap)).toMatch(/at or above/);
    expect(evaluateStockAlert({ kind: 'above', threshold: 101 }, snap)).toBeNull();
    expect(evaluateStockAlert({ kind: 'below', threshold: 100 }, snap)).toMatch(/at or below/);
    expect(evaluateStockAlert({ kind: 'below', threshold: 90 }, snap)).toBeNull();
  });
  it('handles daily move in either direction', () => {
    expect(evaluateStockAlert({ kind: 'move_pct', threshold: 5 }, snap)).toMatch(/-6\.00%/);
    expect(evaluateStockAlert({ kind: 'move_pct', threshold: 7 }, snap)).toBeNull();
  });
  it('handles 52-week proximity', () => {
    expect(evaluateStockAlert({ kind: 'near_52w_high', threshold: 1 }, snap)).toMatch(/52-week high/);
    expect(evaluateStockAlert({ kind: 'near_52w_low', threshold: 1 }, snap)).toBeNull();
    expect(
      evaluateStockAlert({ kind: 'near_52w_high', threshold: 1 }, { ...snap, fiftyTwoWeekHigh: null }),
    ).toBeNull();
  });
});

describe('stock alerts, plans, and bell integration', () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  it('creates, fires, surfaces in the bell, re-arms, and deletes an alert', async () => {
    const created = await request(app)
      .post('/api/stocks/alerts')
      .send({ symbol: 'aapl', kind: 'above', threshold: 150 })
      .expect(201);
    expect(created.body.symbol).toBe('AAPL');
    expect(created.body.triggeredAt).toBeNull();

    // Stale data must never fire an alert.
    let fired = await runStockAlertCheck(db, async () => ({
      symbol: 'AAPL', name: 'Apple', currency: 'USD', price: 200, previousClose: 190, change: 10, changePct: 5.2, stale: true,
    }));
    expect(fired).toBe(0);

    fired = await runStockAlertCheck(db, async () => ({
      symbol: 'AAPL', name: 'Apple', currency: 'USD', price: 160, previousClose: 150, change: 10, changePct: 6.7,
    }));
    expect(fired).toBe(1);

    const bell = (await request(app).get('/api/system/alerts').expect(200)).body as AlertsResponse;
    const stockAlert = bell.alerts.find((a) => a.category === 'stock');
    expect(stockAlert?.title).toBe('AAPL price alert');
    expect(stockAlert?.href).toBe('/stocks?symbol=AAPL&tab=plan');

    // Fired alerts are not re-evaluated until re-armed.
    expect(
      await runStockAlertCheck(db, async () => {
        throw new Error('should not fetch');
      }),
    ).toBe(0);

    await request(app).post(`/api/stocks/alerts/${created.body.id}/rearm`).expect(200);
    const listed = await request(app).get('/api/stocks/alerts?symbol=AAPL').expect(200);
    expect(listed.body.alerts[0].triggeredAt).toBeNull();

    await request(app).delete(`/api/stocks/alerts/${created.body.id}`).expect(200);
    expect((await request(app).get('/api/stocks/alerts').expect(200)).body.alerts).toHaveLength(0);
  });

  it('rejects invalid alert payloads', async () => {
    await request(app).post('/api/stocks/alerts').send({ symbol: 'AAPL', kind: 'nope', threshold: 1 }).expect(400);
    await request(app).post('/api/stocks/alerts').send({ symbol: 'AAPL', kind: 'above', threshold: -5 }).expect(400);
  });

  it('saves and merges My Plan fields per symbol', async () => {
    const empty = await request(app).get('/api/stocks/plan/msft').expect(200);
    expect(empty.body).toMatchObject({ symbol: 'MSFT', targetBuy: null, thesis: '', tags: [] });

    await request(app)
      .put('/api/stocks/plan/MSFT')
      .send({ targetBuy: 380, targetSell: 520, thesis: 'Cloud + AI', tags: ['Core', 'Dividend'] })
      .expect(200);
    // Partial update keeps the other fields.
    const merged = await request(app).put('/api/stocks/plan/MSFT').send({ targetBuy: 370 }).expect(200);
    expect(merged.body).toMatchObject({
      targetBuy: 370,
      targetSell: 520,
      thesis: 'Cloud + AI',
      tags: ['Core', 'Dividend'],
    });
    // Explicit null clears a target.
    const cleared = await request(app).put('/api/stocks/plan/MSFT').send({ targetSell: null }).expect(200);
    expect(cleared.body.targetSell).toBeNull();

    const all = await request(app).get('/api/stocks/plans').expect(200);
    expect(all.body.plans).toHaveLength(1);
  });
});
