import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../server/src/db/connection.js';
import { createApp } from '../server/src/app.js';

describe('Review queue, rule preview, duplicates, saved views', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  let accountId: string;

  const tx = (body: Record<string, unknown>, ws = 'live') =>
    request(app)
      .post(`/api/transactions?workspace=${ws}`)
      .send({ accountId, ...body });

  beforeEach(async () => {
    db = openDatabase(':memory:');
    app = createApp(db);
    const acc = await request(app)
      .post('/api/accounts?workspace=live')
      .send({
        institution: 'Bank',
        name: 'Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 100,
      })
      .expect(201);
    accountId = (acc.body as { account: { id: string } }).account.id;
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  it('lists pending items and accept clears them', async () => {
    await tx({ date: '2026-12-01', description: 'ZZQ MYSTERY SHOP 1', amount: -12.5 }).expect(201);
    await tx({ date: '2026-12-02', description: 'ZZQ MYSTERY SHOP 2', amount: -7 }).expect(201);

    const q = await request(app).get('/api/transactions/review?workspace=live').expect(200);
    expect(q.body.pendingCount).toBe(2);
    expect(q.body.items).toHaveLength(2);
    expect(q.body.items[0].transaction.date >= q.body.items[1].transaction.date).toBe(true);
    expect(Array.isArray(q.body.items[0].suggestions)).toBe(true);

    const ids = q.body.items.map((i: { transaction: { id: string } }) => i.transaction.id);
    const acc = await request(app)
      .post('/api/transactions/review/accept?workspace=live')
      .send({ ids, category: 'Shopping', bucket: 'wants' })
      .expect(200);
    expect(acc.body.updatedCount).toBe(2);
    expect(acc.body.pendingCount).toBe(0);

    const after = await request(app).get('/api/transactions/review?workspace=live').expect(200);
    expect(after.body.items).toHaveLength(0);
    await request(app)
      .post('/api/transactions/review/accept?workspace=live')
      .send({ ids: [], category: 'x', bucket: 'wants' })
      .expect(400);
  });

  it('previews rule impact on other transactions', async () => {
    await tx({ date: '2026-12-01', description: 'ZZQ CAFE #123', amount: -5, category: 'Groceries', bucket: 'needs' }).expect(201);
    await tx({ date: '2026-12-02', description: 'ZZQ CAFE #456', amount: -6, category: 'Dining & Coffee', bucket: 'wants' }).expect(201);
    const res = await request(app)
      .get('/api/transactions/rules/preview?workspace=live&merchant=ZZQ%20CAFE&category=Dining%20%26%20Coffee')
      .expect(200);
    expect(res.body.matchCount).toBeLessThanOrEqual(1);
    const all = await request(app)
      .get('/api/transactions/rules/preview?workspace=live&merchant=ZZQ%20CAFE&category=Nothing')
      .expect(200);
    expect(all.body.matchCount).toBeGreaterThanOrEqual(res.body.matchCount);
  });

  it('detects duplicates and dismisses them', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const a = await tx({ date: today, description: 'DUP STORE', merchant: 'Dup Store', amount: -42.11, category: 'Shopping', bucket: 'wants' }).expect(201);
    await tx({ date: today, description: 'DUP STORE', merchant: 'Dup Store', amount: -42.11, category: 'Shopping', bucket: 'wants' }).expect(201);

    const d = await request(app).get('/api/transactions/duplicates?workspace=live').expect(200);
    expect(d.body.pairs).toHaveLength(1);
    const pair = d.body.pairs[0];
    expect(pair.id).toBe(`${pair.a.id}:${pair.b.id}`);

    await request(app)
      .post(`/api/transactions/${a.body.transaction.id}/dismiss-duplicate?workspace=live`)
      .expect(200, { ok: true });
    const d2 = await request(app).get('/api/transactions/duplicates?workspace=live').expect(200);
    expect(d2.body.pairs).toHaveLength(0);
  });

  it('round-trips saved views and isolates workspaces', async () => {
    const empty = await request(app).get('/api/transactions/views?workspace=live').expect(200);
    expect(empty.body.views).toEqual([]);
    const put = await request(app)
      .put('/api/transactions/views?workspace=live')
      .send({ views: [{ id: 'v1', name: 'Big', filters: { search: 'x', pending: true }, builtIn: true }] })
      .expect(200);
    expect(put.body.views[0].builtIn).toBeUndefined();
    const got = await request(app).get('/api/transactions/views?workspace=live').expect(200);
    expect(got.body.views).toEqual([{ id: 'v1', name: 'Big', filters: { search: 'x', pending: true } }]);
    const demo = await request(app).get('/api/transactions/views?workspace=demo').expect(200);
    expect(demo.body.views).toEqual([]);

    await tx({ date: '2026-12-01', description: 'ZZQ ISOLATED', amount: -3 }).expect(201);
    const demoQ = await request(app).get('/api/transactions/review?workspace=demo').expect(200);
    expect(demoQ.body.items.some((i: { transaction: { description: string } }) => i.transaction.description === 'ZZQ ISOLATED')).toBe(false);
    await request(app)
      .put('/api/transactions/views?workspace=live')
      .send({ views: [{ id: 'v', name: '', filters: {} }] })
      .expect(400);
  });
});
