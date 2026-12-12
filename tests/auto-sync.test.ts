import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../server/src/db/connection.js';
import { ensureSeeded } from '../server/src/db/seedDemo.js';
import { encryptSecret } from '../server/src/security/vault.js';
import { saveApiCredentials } from '../server/src/services/plaidService.js';
import {
  getAutoSyncStatus,
  runAutoSyncNow,
  startAutoSyncScheduler,
  updateAutoSyncConfig,
} from '../server/src/services/autoSync.js';
import { createConnectionsRouter } from '../server/src/routes/connections.js';
import type { AutoSyncStatusResponse } from '../shared/src/types/api.js';

describe('Daily Auto-Sync Service, Scheduler & Routes', () => {
  let db: DatabaseSync;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    db = openDatabase(':memory:');
    ensureSeeded(db);
    db.prepare(
      `INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('active_workspace', 'live', ?)`,
    ).run('2026-12-11T17:00:00.000Z');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
  });

  it('reports defaults, clamps intervalHours, toggles enabled, and counts only eligible live connections', () => {
    const initial = getAutoSyncStatus(db, 'live');
    expect(initial.enabled).toBe(true);
    expect(initial.intervalHours).toBe(24);
    expect(initial.running).toBe(false);
    expect(initial.lastRunAt).toBeNull();
    expect(initial.eligibleConnections).toBe(0);

    // Demo workspace always reports 0 eligible connections even though demo seed has 2 connections
    const demoStatus = getAutoSyncStatus(db, 'demo');
    expect(demoStatus.eligibleConnections).toBe(0);

    // Insert 1 connected Plaid, 1 needs_reauth Plaid, 1 disconnected SnapTrade in live
    const now = '2026-12-11T17:00:00.000Z';
    const creds = encryptSecret({ accessToken: 'tok-1', itemId: 'item-1' });
    db.prepare(`
      INSERT INTO connections
        (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, created_at, updated_at)
      VALUES
        ('conn-p-ok', 'live', 'plaid', 'National Bank', 'ins_nbc', 'connected', ?, ?, ?),
        ('conn-p-reauth', 'live', 'plaid', 'NBC Reauth', 'ins_nbc2', 'needs_reauth', ?, ?, ?),
        ('conn-s-off', 'live', 'snaptrade', 'NBDB Off', 'NBDB', 'disconnected', ?, ?, ?)
    `).run(creds, now, now, creds, now, now, creds, now, now);

    const withOneEligible = getAutoSyncStatus(db, 'live');
    expect(withOneEligible.eligibleConnections).toBe(1);

    const clampedHigh = updateAutoSyncConfig(db, { intervalHours: 500 }, 'live');
    expect(clampedHigh.intervalHours).toBe(168);

    const clampedLow = updateAutoSyncConfig(db, { intervalHours: 0, enabled: false }, 'live');
    expect(clampedLow.intervalHours).toBe(1);
    expect(clampedLow.enabled).toBe(false);
    expect(clampedLow.nextRunAt).toBeNull();

    const reEnabled = updateAutoSyncConfig(db, { intervalHours: 12, enabled: true }, 'live');
    expect(reEnabled.enabled).toBe(true);
    expect(reEnabled.intervalHours).toBe(12);
  });

  it('syncs Plaid & SnapTrade together, skips needs_reauth & demo, isolates failures, and respects workspace scoping', async () => {
    saveApiCredentials(db, {
      plaidClientId: 'cid-auto',
      plaidSecret: 'sec-auto',
      plaidEnv: 'sandbox',
      snaptradeClientId: 'PER-AUTO-KEY',
      snaptradeConsumerKey: 'snap-sec-auto',
    });

    const now = '2026-12-11T17:00:00.000Z';
    const plaidOkCreds = encryptSecret({ accessToken: 'tok-plaid-ok', itemId: 'item-ok' });
    const plaidFailCreds = encryptSecret({ accessToken: 'tok-plaid-fail', itemId: 'item-fail' });
    const plaidReauthCreds = encryptSecret({ accessToken: 'tok-plaid-reauth', itemId: 'item-reauth' });
    const snapCreds = encryptSecret({ mode: 'personal', clientId: 'PER-AUTO-KEY' });

    db.prepare(`
      INSERT INTO connections
        (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, created_at, updated_at)
      VALUES
        ('conn-live-plaid-ok', 'live', 'plaid', 'National Bank', 'ins_nbc', 'connected', ?, ?, ?),
        ('conn-live-plaid-fail', 'live', 'plaid', 'Broken Bank', 'ins_broken', 'connected', ?, ?, ?),
        ('conn-live-plaid-reauth', 'live', 'plaid', '2FA Bank', 'ins_2fa', 'needs_reauth', ?, ?, ?),
        ('conn-live-snap', 'live', 'snaptrade', 'NBDB Brokerage', 'NBDB', 'connected', ?, ?, ?),
        ('conn-userb-plaid', 'u:user-b:live', 'plaid', 'Other User Bank', 'ins_other', 'connected', ?, ?, ?)
    `).run(
      plaidOkCreds,
      now,
      now,
      plaidFailCreds,
      now,
      now,
      plaidReauthCreds,
      now,
      now,
      snapCreds,
      now,
      now,
      plaidOkCreds,
      now,
      now,
    );

    const calledUrls: string[] = [];
    const calledTokens: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calledUrls.push(url);
      const u = new URL(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (typeof body.access_token === 'string') {
        calledTokens.push(body.access_token);
      }

      if (u.pathname.endsWith('/accounts/get')) {
        if (body.access_token === 'tok-plaid-fail') {
          return new Response(
            JSON.stringify({
              error_type: 'INSTITUTION_ERROR',
              error_code: 'INSTITUTION_DOWN',
              error_message: 'Bank maintenance window',
            }),
            { status: 500 },
          );
        }
        return new Response(
          JSON.stringify({
            accounts: [
              {
                account_id: 'auto-chq-1',
                name: 'Auto Chequing',
                mask: '4321',
                type: 'depository',
                subtype: 'checking',
                balances: { current: 2500.0, iso_currency_code: 'CAD' },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (u.pathname.endsWith('/transactions/sync')) {
        return new Response(
          JSON.stringify({
            added: [],
            modified: [],
            removed: [],
            next_cursor: 'auto-cursor-1',
            has_more: false,
          }),
          { status: 200 },
        );
      }

      if (u.pathname === '/accounts/all') {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'snap-auto-tfsa',
                kind: 'investment',
                connection_id: 'auth-1',
                display_name: 'NBDB TFSA',
                masked_account_number: '****7788',
                raw_type: 'TFSA',
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (u.pathname === '/authorizations') {
        return new Response(
          JSON.stringify([{ id: 'auth-1', brokerage: { name: 'National Bank Direct Brokerage' } }]),
          { status: 200 },
        );
      }

      if (u.pathname === '/accounts/snap-auto-tfsa/balances/v2') {
        return new Response(
          JSON.stringify({ cash: [{ currency: 'CAD', amount: '410.00' }] }),
          { status: 200 },
        );
      }

      if (u.pathname === '/accounts/snap-auto-tfsa/positions/all') {
        return new Response(
          JSON.stringify({
            results: [
              {
                instrument: {
                  kind: 'etf',
                  symbol: 'XEQT',
                  raw_symbol: 'XEQT',
                  description: 'iShares Core Equity ETF',
                  currency: 'CAD',
                  exchange: 'XTSE',
                },
                units: '20',
                price: '35.10',
                cost_basis: '31.00',
                currency: 'CAD',
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (u.pathname === '/accounts/snap-auto-tfsa/transactions') {
        return new Response(JSON.stringify({ data: [], pagination: { total: 0 } }), {
          status: 200,
        });
      }

      if (u.hostname === 'www.bankofcanada.ca') {
        return new Response(
          JSON.stringify({ observations: [{ d: '2026-12-11', FXUSDCAD: { v: '1.4150' } }] }),
          { status: 200 },
        );
      }

      if (u.hostname.includes('finance.yahoo.com')) {
        return new Response(JSON.stringify({ chart: { result: [] } }), { status: 200 });
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    // Demo workspace is always skipped
    const demoRun = await runAutoSyncNow(db, { workspace: 'demo' });
    expect(demoRun.skipped).toBe(true);
    expect(demoRun.reason).toBe('DEMO_WORKSPACE');

    // Run for 'live' workspace only: should NOT sync conn-userb-plaid or needs_reauth
    const liveRun = await runAutoSyncNow(db, { workspace: 'live' });
    expect(liveRun.skipped).toBeUndefined();
    expect(liveRun.syncedConnections).toBe(2); // Plaid OK + SnapTrade
    expect(liveRun.failedConnections).toBe(1); // Broken Bank
    expect(liveRun.needsReauth).toBe(0);
    expect(liveRun.quotesRefreshed).toBe(true);
    expect(liveRun.status.running).toBe(false);
    expect(liveRun.status.lastRunAt).toBeTruthy();
    expect(liveRun.status.eligibleConnections).toBe(3);

    expect(calledTokens).not.toContain('tok-plaid-reauth');
    expect(calledUrls.some((u) => u.includes('/accounts/all'))).toBe(true);

    const chqRow = db
      .prepare(`SELECT balance FROM accounts WHERE workspace = 'live' AND external_account_id = 'auto-chq-1'`)
      .get() as { balance: number };
    expect(chqRow.balance).toBe(2500);

    const otherUserAcc = db
      .prepare(`SELECT id FROM accounts WHERE workspace = 'u:user-b:live'`)
      .get();
    expect(otherUserAcc).toBeUndefined();

    const xeqtRow = db
      .prepare(`SELECT quantity FROM holdings WHERE workspace = 'live' AND symbol = 'XEQT.TO'`)
      .get() as { quantity: number };
    expect(xeqtRow.quantity).toBe(20);

    // User B status does not expose User A's summary details
    const userBStatus = getAutoSyncStatus(db, 'u:user-b:live' as never);
    expect(userBStatus.eligibleConnections).toBe(1);
    expect(userBStatus.lastSummary).toBeNull();
  });

  it('starts scheduler, runs when due, and stops cleanly', async () => {
    saveApiCredentials(db, {
      snaptradeClientId: 'PER-SCHED-1',
      snaptradeConsumerKey: 'sched-sec',
    });
    const now = '2026-12-11T17:00:00.000Z';
    const snapCreds = encryptSecret({ mode: 'personal', clientId: 'PER-SCHED-1' });
    db.prepare(`
      INSERT INTO connections
        (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, created_at, updated_at)
      VALUES ('conn-sched-snap', 'live', 'snaptrade', 'NBDB', 'NBDB', 'connected', ?, ?, ?)
    `).run(snapCreds, now, now);

    let accountsAllCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname === '/accounts/all') {
        accountsAllCalls += 1;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (u.pathname === '/authorizations') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const handle = startAutoSyncScheduler(db, {
      initialDelayMs: 25,
      pollIntervalMs: 60_000,
      skipQuotes: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 120));
    handle.stop();

    expect(accountsAllCalls).toBe(1);
    const status = getAutoSyncStatus(db, 'live');
    expect(status.lastRunAt).toBeTruthy();
  });

  it('serves GET, PATCH, and POST /api/connections/auto-sync HTTP endpoints', async () => {
    saveApiCredentials(db, {
      plaidClientId: 'cid-http',
      plaidSecret: 'sec-http',
      plaidEnv: 'sandbox',
    });
    const now = '2026-12-11T17:00:00.000Z';
    const creds = encryptSecret({ accessToken: 'tok-http', itemId: 'item-http' });
    db.prepare(`
      INSERT INTO connections
        (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, created_at, updated_at)
      VALUES ('conn-http-p', 'live', 'plaid', 'National Bank', 'ins_nbc', 'connected', ?, ?, ?)
    `).run(creds, now, now);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname.endsWith('/accounts/get')) {
        return new Response(
          JSON.stringify({
            accounts: [
              {
                account_id: 'http-acc-1',
                name: 'NBC Savings',
                mask: '1111',
                type: 'depository',
                subtype: 'savings',
                balances: { current: 5100, iso_currency_code: 'CAD' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.pathname.endsWith('/transactions/sync')) {
        return new Response(
          JSON.stringify({ added: [], modified: [], removed: [], next_cursor: 'c1', has_more: false }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const app = express();
    app.use(express.json());
    app.use('/api/connections', createConnectionsRouter(db));

    const getRes = await request(app).get('/api/connections/auto-sync?workspace=live');
    expect(getRes.status).toBe(200);
    const body = getRes.body as AutoSyncStatusResponse;
    expect(body.enabled).toBe(true);
    expect(body.eligibleConnections).toBe(1);

    const patchRes = await request(app)
      .patch('/api/connections/auto-sync?workspace=live')
      .send({ enabled: true, intervalHours: 6 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.intervalHours).toBe(6);

    const runRes = await request(app).post('/api/connections/auto-sync/run?workspace=live');
    expect(runRes.status).toBe(200);
    expect(runRes.body.ok).toBe(true);
    expect(runRes.body.syncedConnections).toBe(1);
    expect(runRes.body.status.lastRunAt).toBeTruthy();
  });
});
