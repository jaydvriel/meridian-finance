import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import type {
  BudgetOverviewResponse,
  CopyMonthLimitsResponse,
} from '../shared/src/types/api.js';

describe('Budget per-month limits, copy-month, and 6-month trend', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      // Ignore already closed DB
    }
  });

  it('saves a per-month limit override without overwriting adjacent months', async () => {
    const initialRes = await request(app).get('/api/budget?month=2026-12').expect(200);
    const initial = initialRes.body as BudgetOverviewResponse;
    const cat = initial.categories.find((c) => !c.parentId);
    expect(cat).toBeDefined();
    const originalLimit = cat!.monthlyLimit;

    // Override 2026-12 limit only
    const putRes = await request(app)
      .put(`/api/budget/categories/${encodeURIComponent(cat!.id)}/limit`)
      .send({ month: '2026-12', monthlyLimit: originalLimit + 125 })
      .expect(200);
    expect(putRes.body.month).toBe('2026-12');
    expect(putRes.body.monthlyLimit).toBe(originalLimit + 125);

    const decRes = await request(app).get('/api/budget?month=2026-12').expect(200);
    const decCat = (decRes.body as BudgetOverviewResponse).categories.find(
      (c) => c.id === cat!.id,
    );
    expect(decCat?.monthlyLimit).toBe(originalLimit + 125);
    expect(decCat?.hasLimitOverride).toBe(true);

    // Adjacent month 2026-11 remains unchanged
    const novRes = await request(app).get('/api/budget?month=2026-11').expect(200);
    const novCat = (novRes.body as BudgetOverviewResponse).categories.find(
      (c) => c.id === cat!.id,
    );
    expect(novCat?.monthlyLimit).toBe(originalLimit);
    expect(novCat?.hasLimitOverride).toBe(false);
  });

  it('copies effective limits from one month to another via copy-month', async () => {
    const initialRes = await request(app).get('/api/budget?month=2026-11').expect(200);
    const initial = initialRes.body as BudgetOverviewResponse;
    const cat = initial.categories.find((c) => !c.parentId);
    expect(cat).toBeDefined();
    const targetLimit = cat!.monthlyLimit + 200;

    // Set override in 2026-11
    await request(app)
      .put(`/api/budget/categories/${encodeURIComponent(cat!.id)}/limit`)
      .send({ month: '2026-11', monthlyLimit: targetLimit })
      .expect(200);

    // Copy 2026-11 -> 2026-12
    const copyRes = await request(app)
      .post('/api/budget/limits/copy-month')
      .send({ fromMonth: '2026-11', toMonth: '2026-12' })
      .expect(200);
    const copyBody = copyRes.body as CopyMonthLimitsResponse;
    expect(copyBody.fromMonth).toBe('2026-11');
    expect(copyBody.toMonth).toBe('2026-12');
    expect(copyBody.copiedCount).toBe(initial.categories.length);

    // Confirm 2026-12 now reflects copied limit and hasLimitOverride=true
    const decRes = await request(app).get('/api/budget?month=2026-12').expect(200);
    const decCat = (decRes.body as BudgetOverviewResponse).categories.find(
      (c) => c.id === cat!.id,
    );
    expect(decCat?.monthlyLimit).toBe(targetLimit);
    expect(decCat?.hasLimitOverride).toBe(true);
  });

  it('returns 6 points in sixMonthTrend plus MoM fields on GET /api/budget', async () => {
    const res = await request(app).get('/api/budget?month=2026-12').expect(200);
    const body = res.body as BudgetOverviewResponse;

    expect(Array.isArray(body.sixMonthTrend)).toBe(true);
    expect(body.sixMonthTrend).toHaveLength(6);
    expect(body.sixMonthTrend![0]!.month).toBe('2026-07');
    expect(body.sixMonthTrend![5]!.month).toBe('2026-12');
    for (const pt of body.sixMonthTrend!) {
      expect(typeof pt.label).toBe('string');
      expect(typeof pt.budgetedCad).toBe('number');
      expect(typeof pt.spentCad).toBe('number');
    }

    expect(body.categories.length).toBeGreaterThan(0);
    for (const c of body.categories) {
      expect(typeof c.hasLimitOverride).toBe('boolean');
      expect(typeof c.prevMonthSpentCad).toBe('number');
      expect(c.momDeltaPct === null || typeof c.momDeltaPct === 'number').toBe(true);
    }
  });

  it('rejects invalid month formats on limit override and copy-month endpoints', async () => {
    const initialRes = await request(app).get('/api/budget?month=2026-12').expect(200);
    const cat = (initialRes.body as BudgetOverviewResponse).categories[0]!;

    await request(app)
      .put(`/api/budget/categories/${encodeURIComponent(cat.id)}/limit`)
      .send({ month: '2026-13', monthlyLimit: 500 })
      .expect(400);

    await request(app)
      .post('/api/budget/limits/copy-month')
      .send({ fromMonth: 'invalid', toMonth: '2026-12' })
      .expect(400);
  });
});
