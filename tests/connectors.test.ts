import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../server/src/db/connection.js';
import { ensureSeeded } from '../server/src/db/seedDemo.js';
import { createConnectionsRouter } from '../server/src/routes/connections.js';
import {
  getEffectiveFxRate,
  refreshMarketQuotesAndBenchmarks,
} from '../server/src/services/marketDataService.js';
import {
  createLinkToken,
  exchangePublicToken,
  getCredentialsStatus,
  saveApiCredentials,
  syncPlaidConnection,
} from '../server/src/services/plaidService.js';
import {
  createSnapTradePortalUrl,
  signSnapTradeRequest,
  syncSnapTradeAccount,
} from '../server/src/services/snaptradeService.js';

describe('Connectors (Plaid, SnapTrade, Market Data, Connections Router)', () => {
  let db: DatabaseSync;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    db = openDatabase(':memory:');
    ensureSeeded(db);
    db.prepare(`UPDATE app_settings SET value = 'live' WHERE key = 'active_workspace'`).run();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    db.close();
  });

  it('stores encrypted API credentials in app_settings and never exposes raw secrets', () => {
    const status = saveApiCredentials(db, {
      plaidClientId: 'plaid_client_12345678',
      plaidSecret: 'super_secret_plaid_key',
      plaidEnv: 'sandbox',
      snaptradeClientId: 'SNAP-CLIENT-9999',
      snaptradeConsumerKey: 'super_secret_consumer_key',
    });

    expect(status.plaidConfigured).toBe(true);
    expect(status.plaidEnv).toBe('sandbox');
    expect(status.plaidClientIdMasked).toBe('pla••••5678');
    expect(status.snaptradeConfigured).toBe(true);
    expect(status.snaptradeClientIdMasked).toBe('SNA••••9999');
    expect(JSON.stringify(status)).not.toContain('super_secret_plaid_key');
    expect(JSON.stringify(status)).not.toContain('super_secret_consumer_key');

    const rawRow = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'api_credentials_encrypted'`)
      .get() as { value: string };
    expect(rawRow.value.startsWith('v1:')).toBe(true);
    expect(rawRow.value).not.toContain('super_secret_plaid_key');
    expect(rawRow.value).not.toContain('super_secret_consumer_key');

    const statusAgain = getCredentialsStatus(db);
    expect(statusAgain.plaidConfigured).toBe(true);
    expect(statusAgain.snaptradeConfigured).toBe(true);
  });

  it('handles Plaid connect/update link tokens (NO products in update mode), duplicate institution guard, cursor sync, and ITEM_LOGIN_REQUIRED', async () => {
    saveApiCredentials(db, {
      plaidClientId: 'client-abc',
      plaidSecret: 'secret-xyz',
      plaidEnv: 'sandbox',
    });

    const recordedCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let syncStep = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      recordedCalls.push({ url, body });

      if (url.endsWith('/link/token/create')) {
        return new Response(
          JSON.stringify({
            link_token: body.access_token ? 'link-sandbox-update-1' : 'link-sandbox-connect-1',
            expiration: '2026-12-12T00:00:00Z',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/item/public_token/exchange')) {
        return new Response(
          JSON.stringify({
            access_token: 'access-sandbox-nbc-token',
            item_id: 'item-nbc-001',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/accounts/get')) {
        if (syncStep === 1) {
          return new Response(
            JSON.stringify({
              error_type: 'ITEM_ERROR',
              error_code: 'ITEM_LOGIN_REQUIRED',
              error_message: 'National Bank 2FA verification required',
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            accounts: [
              {
                account_id: 'plaid-acc-chq',
                name: 'NBC Chequing',
                mask: '4821',
                type: 'depository',
                subtype: 'checking',
                balances: { current: 4200.5, iso_currency_code: 'CAD' },
              },
              {
                account_id: 'plaid-acc-mc',
                name: 'NBC World Elite Mastercard',
                mask: '9044',
                type: 'credit',
                subtype: 'credit card',
                balances: { current: 850.25, limit: 12000, iso_currency_code: 'CAD' },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/transactions/sync')) {
        if (!body.cursor) {
          return new Response(
            JSON.stringify({
              added: [
                {
                  transaction_id: 'ptx-1',
                  account_id: 'plaid-acc-chq',
                  amount: 112.4,
                  iso_currency_code: 'CAD',
                  date: '2026-12-10',
                  name: 'IGA EXTRA MARCHE RACHEL',
                  merchant_name: 'IGA',
                  pending: false,
                },
              ],
              modified: [],
              removed: [],
              next_cursor: 'cursor-page-2',
              has_more: true,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            added: [
              {
                transaction_id: 'ptx-2',
                account_id: 'plaid-acc-chq',
                amount: -2258.16,
                iso_currency_code: 'CAD',
                date: '2026-12-04',
                name: 'PAIE EMPLOYEUR TECH MONTREAL',
                pending: false,
              },
            ],
            modified: [],
            removed: [],
            next_cursor: 'cursor-final-2',
            has_more: false,
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ error_message: 'Unexpected route' }), { status: 404 });
    }) as typeof fetch;

    // 1. Connect-mode Link Token includes `products`
    const connectToken = await createLinkToken(db, { workspace: 'live', mode: 'connect' });
    expect(connectToken.linkToken).toBe('link-sandbox-connect-1');
    expect(connectToken.mode).toBe('connect');
    expect(recordedCalls[0].body.products).toEqual(['transactions']);
    expect(recordedCalls[0].body.access_token).toBeUndefined();

    // 2. Exchange Public Token + Paginated Sync
    const synced = await exchangePublicToken(db, {
      workspace: 'live',
      publicToken: 'public-sandbox-abc',
      institutionId: 'ins_nbc_ca',
      institutionName: 'National Bank of Canada',
    });
    expect(synced.connection.status).toBe('connected');
    expect(synced.accountsSynced).toBe(2);
    expect(synced.transactionsSynced).toBe(2);

    // Check account signs (credit card stored negative, chequing positive)
    const mcAcc = db
      .prepare(`SELECT balance, account_class FROM accounts WHERE workspace = 'live' AND external_account_id = 'plaid-acc-mc'`)
      .get() as { balance: number; account_class: string };
    expect(mcAcc.account_class).toBe('credit');
    expect(mcAcc.balance).toBe(-850.25);

    // Check transaction signs & rule categorization
    const txs = db
      .prepare(`SELECT external_tx_id, amount, category, bucket FROM transactions WHERE workspace = 'live' ORDER BY date DESC`)
      .all() as Array<{ external_tx_id: string; amount: number; category: string; bucket: string }>;
    expect(txs).toHaveLength(2);
    expect(txs[0]).toMatchObject({ external_tx_id: 'ptx-1', amount: -112.4, category: 'Groceries', bucket: 'needs' });
    expect(txs[1]).toMatchObject({ external_tx_id: 'ptx-2', amount: 2258.16, category: 'Payroll', bucket: 'income' });

    // 3. Duplicate institution_id blocked BEFORE calling Plaid exchange
    await expect(
      exchangePublicToken(db, {
        workspace: 'live',
        publicToken: 'public-sandbox-dup',
        institutionId: 'ins_nbc_ca',
        institutionName: 'National Bank of Canada',
      }),
    ).rejects.toThrow(/already exists/i);

    // 4. ITEM_LOGIN_REQUIRED sets connection status = 'needs_reauth'
    syncStep = 1;
    const reauthSync = await syncPlaidConnection(db, synced.connection.id);
    expect(reauthSync.connection.status).toBe('needs_reauth');

    // 5. Update-mode Link Token sends decrypted `access_token` WITHOUT `products`
    const callsBeforeUpdate = recordedCalls.length;
    const updateToken = await createLinkToken(db, {
      workspace: 'live',
      mode: 'update',
      connectionId: synced.connection.id,
    });
    expect(updateToken.linkToken).toBe('link-sandbox-update-1');
    expect(updateToken.mode).toBe('update');
    const updatePayload = recordedCalls[callsBeforeUpdate].body;
    expect(updatePayload.access_token).toBe('access-sandbox-nbc-token');
    expect('products' in updatePayload).toBe(false);
  });

  it('saves Plaid accounts and balances immediately when /transactions/sync returns PRODUCT_NOT_READY, then imports transactions on retry', async () => {
    saveApiCredentials(db, {
      plaidClientId: 'client-prod',
      plaidSecret: 'secret-prod',
      plaidEnv: 'production',
    });

    let txSyncCall = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.endsWith('/item/public_token/exchange')) {
        return new Response(
          JSON.stringify({
            access_token: 'access-prod-nbc-token',
            item_id: 'item-nbc-not-ready',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/accounts/get')) {
        return new Response(
          JSON.stringify({
            accounts: [
              {
                account_id: 'nbc-chq-1',
                name: 'NBC Chequing',
                mask: '1011',
                type: 'depository',
                subtype: 'checking',
                balances: { current: null, available: 1845.5, iso_currency_code: 'CAD' },
              },
              {
                account_id: 'nbc-sav-1',
                name: 'NBC High Interest Savings',
                mask: '2022',
                type: 'depository',
                subtype: 'savings',
                balances: { current: 4200, iso_currency_code: 'CAD' },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/transactions/sync')) {
        txSyncCall += 1;
        if (txSyncCall === 1) {
          return new Response(
            JSON.stringify({
              error_type: 'ITEM_ERROR',
              error_code: 'PRODUCT_NOT_READY',
              error_message: 'the requested product is not yet ready',
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            added: [
              {
                transaction_id: 'ptx-ready-1',
                account_id: 'nbc-chq-1',
                amount: 48.25,
                iso_currency_code: 'CAD',
                date: '2026-12-11',
                name: 'METRO MARCHE',
                pending: false,
              },
            ],
            modified: [],
            removed: [],
            next_cursor: 'cursor-ready-1',
            has_more: false,
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ error_message: 'Unexpected route' }), { status: 404 });
    }) as typeof fetch;

    const firstSync = await exchangePublicToken(db, {
      workspace: 'live',
      publicToken: 'public-prod-1',
      institutionId: 'ins_nbc_ca',
      institutionName: 'National Bank of Canada',
    });

    expect(firstSync.connection.status).toBe('connected');
    expect(firstSync.accountsSynced).toBe(2);
    expect(firstSync.transactionsSynced).toBe(0);
    expect(firstSync.connection.lastError).toMatch(/30 seconds/i);

    const chq = db
      .prepare(
        `SELECT balance FROM accounts WHERE workspace = 'live' AND external_account_id = 'nbc-chq-1'`,
      )
      .get() as { balance: number };
    const sav = db
      .prepare(
        `SELECT balance FROM accounts WHERE workspace = 'live' AND external_account_id = 'nbc-sav-1'`,
      )
      .get() as { balance: number };
    expect(chq.balance).toBe(1845.5);
    expect(sav.balance).toBe(4200);

    const connAfterFirst = db
      .prepare(`SELECT cursor FROM connections WHERE id = ?`)
      .get(firstSync.connection.id) as { cursor: string | null };
    expect(connAfterFirst.cursor).toBeNull();

    const retrySync = await syncPlaidConnection(db, firstSync.connection.id);
    expect(retrySync.connection.status).toBe('connected');
    expect(retrySync.transactionsSynced).toBe(1);
    expect(retrySync.connection.lastError).toBeNull();

    const importedTx = db
      .prepare(
        `SELECT amount FROM transactions WHERE workspace = 'live' AND external_tx_id = 'ptx-ready-1'`,
      )
      .get() as { amount: number };
    expect(importedTx.amount).toBe(-48.25);

    const connAfterRetry = db
      .prepare(`SELECT cursor FROM connections WHERE id = ?`)
      .get(firstSync.connection.id) as { cursor: string | null };
    expect(connAfterRetry.cursor).toBe('cursor-ready-1');
  });

  it('computes SnapTrade HMAC-SHA256 signature accurately and syncs accounts, holdings (preserving target_weight), and activities', async () => {
    const consumerKey = 'my-secret-consumer-key';
    const sig = signSnapTradeRequest(
      consumerKey,
      '/api/v1/snapTrade/login',
      'clientId=SNAP123&timestamp=1700000000',
      { broker: 'NATIONAL-BANK-DIRECT-BROKERAGE', connectionType: 'read' },
    );

    const expectedCanonical = JSON.stringify({
      content: { broker: 'NATIONAL-BANK-DIRECT-BROKERAGE', connectionType: 'read' },
      path: '/api/v1/snapTrade/login',
      query: 'clientId=SNAP123&timestamp=1700000000',
    });
    const expectedSig = crypto
      .createHmac('sha256', encodeURI(consumerKey))
      .update(expectedCanonical, 'utf8')
      .digest('base64');
    expect(sig).toBe(expectedSig);

    saveApiCredentials(db, {
      snaptradeClientId: 'SNAP123',
      snaptradeConsumerKey: consumerKey,
    });

    // Seed an existing live NBDB account & holding with custom target_weight = 45 to verify preservation!
    const now = '2026-12-11T17:00:00.000Z';
    db.prepare(`
      INSERT INTO accounts
        (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, is_hidden, source, created_at, updated_at)
      VALUES ('live-nbdb-tfsa', 'live', NULL, 'snap-acc-tfsa', 'National Bank Direct Brokerage', 'NBDB TFSA', '6101', 'investment', 'tfsa', 'CAD', 100, 0, 'snaptrade', ?, ?)
    `).run(now, now);
    db.prepare(`
      INSERT INTO holdings
        (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
      VALUES ('live-hold-xeqt', 'live', 'live-nbdb-tfsa', 'XEQT.TO', 'iShares Core Equity ETF', 100, 30.0, 'CAD', 'equity', 'Broad Market ETF', 'Global', 45, 0.68, 'snaptrade', ?, ?)
    `).run(now, now);

    const seenHeaders: Array<{ url: string; signature: string | null; body: unknown }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const u = new URL(url);
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seenHeaders.push({ url, signature: headers.get('Signature'), body });

      if (u.pathname === '/snapTrade/registerUser') {
        return new Response(
          JSON.stringify({ userId: body.userId, userSecret: 'user-sec-abc' }),
          { status: 200 },
        );
      }
      if (u.pathname === '/snapTrade/login') {
        return new Response(
          JSON.stringify({ redirectURI: 'https://app.snaptrade.com/connect/portal?token=xyz' }),
          { status: 200 },
        );
      }
      if (
        u.pathname === '/accounts/all' ||
        u.pathname === '/authorizations' ||
        u.pathname === '/accounts/snap-acc-tfsa/balances/v2' ||
        u.pathname === '/accounts/snap-acc-tfsa/positions/all' ||
        u.pathname === '/accounts/snap-acc-tfsa/transactions' ||
        u.pathname === '/accounts/snap-acc-tfsa/activities'
      ) {
        return new Response('{}', { status: 404 });
      }
      if (u.pathname === '/accounts/snap-acc-tfsa/balances') {
        return new Response(
          JSON.stringify([{ currency: { code: 'CAD' }, cash: 1420.75 }]),
          { status: 200 },
        );
      }
      if (u.pathname === '/accounts/snap-acc-tfsa/positions') {
        return new Response(
          JSON.stringify([
            {
              symbol: { symbol: { symbol: 'XEQT.TO', description: 'iShares Core Equity ETF Portfolio' }, currency: { code: 'CAD' } },
              units: 125,
              average_purchase_price: 31.4,
              price: 34.8,
            },
            {
              symbol: { symbol: 'MSFT', description: 'Microsoft Corp', currency: { code: 'USD' } },
              units: 10,
              average_purchase_price: 390.0,
              price: 438.5,
            },
          ]),
          { status: 200 },
        );
      }
      if (u.pathname === '/accounts') {
        return new Response(
          JSON.stringify([
            {
              id: 'snap-acc-tfsa',
              institution_name: 'National Bank Direct Brokerage',
              name: 'NBDB TFSA',
              number: '886101',
              meta: { type: 'TFSA' },
            },
          ]),
          { status: 200 },
        );
      }
      if (u.pathname === '/activities') {
        return new Response(
          JSON.stringify([
            {
              id: 'snap-act-1',
              account: { id: 'snap-acc-tfsa' },
              type: 'DIVIDEND',
              trade_date: '2026-12-09',
              symbol: { symbol: 'XEQT.TO' },
              description: 'XEQT.TO Quarterly Distribution',
              amount: 42.5,
              currency: { code: 'CAD' },
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const portal = await createSnapTradePortalUrl(db, 'live', {});
    expect(portal.redirectUri).toContain('https://app.snaptrade.com/connect/portal');
    expect(seenHeaders[0].signature).toBeTruthy();
    expect(seenHeaders[1].body).toMatchObject({
      broker: 'NATIONAL-BANK-DIRECT-BROKERAGE',
      connectionType: 'read',
    });

    const synced = await syncSnapTradeAccount(db, 'live');
    expect(synced.connection.provider).toBe('snaptrade');
    expect(synced.accountsSynced).toBe(1);
    expect(synced.holdingsSynced).toBe(2);
    expect(synced.activitiesSynced).toBe(1);

    const tfsaAcc = db
      .prepare(`SELECT balance FROM accounts WHERE id = 'live-nbdb-tfsa'`)
      .get() as { balance: number };
    expect(tfsaAcc.balance).toBe(1420.75);

    const xeqt = db
      .prepare(`SELECT quantity, avg_cost, target_weight FROM holdings WHERE id = 'live-hold-xeqt'`)
      .get() as { quantity: number; avg_cost: number; target_weight: number };
    expect(xeqt.quantity).toBe(125);
    expect(xeqt.avg_cost).toBe(31.4);
    expect(xeqt.target_weight).toBe(45);
  });

  it('supports SnapTrade Personal API keys via canonical V2 endpoints (/accounts/all, /balances/v2, /positions/all, /transactions) without /api/v1', async () => {
    saveApiCredentials(db, {
      snaptradeClientId: 'PER-TEST-S3LC',
      snaptradeConsumerKey: 'personal-secret',
    });

    let registerUserCalls = 0;
    let loginCalls = 0;
    let legacyAccountsCalls = 0;
    let legacyPositionsCalls = 0;
    const seenUrls: URL[] = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      );
      seenUrls.push(url);

      const headers = new Headers(init?.headers);
      expect(url.pathname.startsWith('/api/v1/')).toBe(false);
      expect(url.searchParams.get('clientId')).toBe('PER-TEST-S3LC');
      expect(url.searchParams.get('timestamp')).toBeTruthy();
      expect(url.searchParams.has('userId')).toBe(false);
      expect(url.searchParams.has('userSecret')).toBe(false);
      expect(headers.get('Signature')).toBeTruthy();

      if (url.pathname === '/snapTrade/registerUser') {
        registerUserCalls += 1;
        return new Response(
          JSON.stringify({
            detail:
              'Personal SnapTrade keys are provisioned with their user automatically at signup. Use the OAuth bearer flow to access the API; registerUser is not available for personal keys.',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/snapTrade/login') {
        loginCalls += 1;
        return new Response(
          JSON.stringify({
            redirectURI: 'https://app.snaptrade.com/snapTrade/redeemToken?token=personal-portal-123',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts') {
        legacyAccountsCalls += 1;
        return new Response(
          JSON.stringify({ detail: 'This endpoint is no longer available for your account.' }),
          { status: 410, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts/all') {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'snap-pers-tfsa',
                kind: 'investment',
                connection_id: 'auth-nbdb-1',
                display_name: 'NBDB TFSA Personal',
                masked_account_number: '****1234',
                raw_type: 'TFSA',
                net_value: { amount: 7250.5, currency: 'CAD' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/authorizations') {
        return new Response(
          JSON.stringify([
            {
              id: 'auth-nbdb-1',
              brokerage: { name: 'National Bank Direct Brokerage' },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts/snap-pers-tfsa/balances/v2') {
        return new Response(
          JSON.stringify({
            account_id: 'snap-pers-tfsa',
            cash_or_margin: 'cash',
            net_value: { amount: '7250.50', currency: 'CAD' },
            cash: [{ currency: 'CAD', amount: '950.25' }],
            buying_power: null,
            margin: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts/snap-pers-tfsa/positions') {
        legacyPositionsCalls += 1;
        return new Response(
          JSON.stringify({ detail: 'This endpoint is no longer available for your account.' }),
          { status: 410, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts/snap-pers-tfsa/positions/all') {
        return new Response(
          JSON.stringify({
            results: [
              {
                instrument: {
                  kind: 'etf',
                  symbol: 'VFV',
                  raw_symbol: 'VFV',
                  description: 'Vanguard S&P 500 Index ETF',
                  currency: 'CAD',
                  exchange: 'XTSE',
                },
                units: '42.5',
                price: '148.20',
                cost_basis: '132.40',
                currency: 'CAD',
              },
              {
                instrument: {
                  kind: 'cash',
                  symbol: 'CAD',
                },
                units: '950.25',
                currency: 'CAD',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/accounts/snap-pers-tfsa/transactions') {
        return new Response(
          JSON.stringify({
            data: [
              {
                transaction_id: 'tx-v2-1',
                type: 'DIVIDEND',
                date: '2026-12-10T00:00:00Z',
                description: 'VFV Distribution',
                instrument: {
                  kind: 'etf',
                  symbol: 'VFV',
                  raw_symbol: 'VFV',
                  currency: 'CAD',
                  exchange: 'XTSE',
                },
                priced_in: { kind: 'cash', code: 'CAD' },
                amount: '18.75',
                price: null,
                units: '0',
                fee: '0',
                fx_rate: null,
              },
            ],
            pagination: { offset: 0, limit: 1000, total: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected SnapTrade URL in Personal key test: ${url.toString()}`);
    }) as typeof fetch;

    const portal1 = await createSnapTradePortalUrl(db, 'live', {});
    expect(portal1.redirectUri).toBe(
      'https://app.snaptrade.com/snapTrade/redeemToken?token=personal-portal-123',
    );
    expect(registerUserCalls).toBe(1);
    expect(loginCalls).toBe(1);

    const portal2 = await createSnapTradePortalUrl(db, 'live', {});
    expect(portal2.redirectUri).toBe(portal1.redirectUri);
    expect(registerUserCalls).toBe(1);
    expect(loginCalls).toBe(2);

    const syncRes = await syncSnapTradeAccount(db, 'live');
    expect(syncRes.accountsSynced).toBe(1);
    expect(syncRes.holdingsSynced).toBe(1);
    expect(syncRes.activitiesSynced).toBe(1);
    expect(legacyAccountsCalls).toBe(0);
    expect(legacyPositionsCalls).toBe(0);

    const syncedAcc = db
      .prepare(
        `SELECT institution, name, mask, balance, subtype FROM accounts WHERE workspace = 'live' AND external_account_id = 'snap-pers-tfsa'`,
      )
      .get() as {
      institution: string;
      name: string;
      mask: string;
      balance: number;
      subtype: string;
    };
    expect(syncedAcc.institution).toBe('National Bank Direct Brokerage');
    expect(syncedAcc.name).toBe('NBDB TFSA Personal');
    expect(syncedAcc.mask).toBe('1234');
    expect(syncedAcc.balance).toBe(950.25);
    expect(syncedAcc.subtype).toBe('tfsa');

    const vfvHoldings = db
      .prepare(`SELECT symbol, quantity, avg_cost FROM holdings WHERE workspace = 'live' AND symbol = 'VFV.TO'`)
      .all() as Array<{ symbol: string; quantity: number; avg_cost: number }>;
    expect(vfvHoldings).toHaveLength(1);
    expect(vfvHoldings[0].quantity).toBe(42.5);
    expect(vfvHoldings[0].avg_cost).toBe(132.4);

    const cashHolding = db
      .prepare(`SELECT id FROM holdings WHERE workspace = 'live' AND symbol = 'CAD'`)
      .get();
    expect(cashHolding).toBeUndefined();

    const syncedAct = db
      .prepare(
        `SELECT external_activity_id, symbol, type, amount, currency FROM investment_activities WHERE workspace = 'live' AND external_activity_id = 'tx-v2-1'`,
      )
      .get() as {
      external_activity_id: string;
      symbol: string;
      type: string;
      amount: number;
      currency: string;
    };
    expect(syncedAct.external_activity_id).toBe('tx-v2-1');
    expect(syncedAct.symbol).toBe('VFV.TO');
    expect(syncedAct.type).toBe('dividend');
    expect(syncedAct.amount).toBe(18.75);
    expect(syncedAct.currency).toBe('CAD');

    const directSync = await syncSnapTradeAccount(db, 'demo');
    expect(directSync.accountsSynced).toBe(1);
    expect(directSync.holdingsSynced).toBe(1);
    expect(directSync.activitiesSynced).toBe(1);
    expect(registerUserCalls).toBe(1);
    expect(seenUrls.some((u) => u.pathname.startsWith('/api/v1/'))).toBe(false);
    expect(seenUrls.some((u) => u.pathname === '/accounts/all')).toBe(true);
    expect(seenUrls.some((u) => u.pathname === '/accounts/snap-pers-tfsa/balances/v2')).toBe(true);
    expect(seenUrls.some((u) => u.pathname === '/accounts/snap-pers-tfsa/positions/all')).toBe(true);
    expect(seenUrls.some((u) => u.pathname === '/accounts/snap-pers-tfsa/transactions')).toBe(true);
  });

  it('refreshes BoC Valet FXUSDCAD & Yahoo benchmarks and falls back gracefully offline', async () => {
    // 1. Respect fx_override & fallback
    expect(getEffectiveFxRate(db).rate).toBe(1.385);
    db.prepare(`UPDATE app_settings SET value = '1.42' WHERE key = 'fx_override'`).run();
    expect(getEffectiveFxRate(db)).toEqual({ rate: 1.42, source: 'manual', override: 1.42 });
    db.prepare(`UPDATE app_settings SET value = 'null' WHERE key = 'fx_override'`).run();

    // 2. Online mocked fetch updates FXUSDCAD and ^GSPC
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('bankofcanada.ca')) {
        return new Response(
          JSON.stringify({
            observations: [{ d: '2026-12-11', FXUSDCAD: { v: '1.3912' } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('query1.finance.yahoo.com')) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: '^GSPC',
                    currency: 'USD',
                    regularMarketPrice: 6180.5,
                    chartPreviousClose: 4950.0,
                  },
                  timestamp: [1796947200, 1797033600],
                  indicators: { quote: [{ close: [6145.2, 6180.5] }] },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const refreshed = await refreshMarketQuotesAndBenchmarks(db, 'demo');
    expect(refreshed.fxRate).toBe(1.3912);
    expect(refreshed.updatedQuotes.length).toBeGreaterThan(0);
    const gspcQuote = refreshed.updatedQuotes.find((q) => q.symbol === '^GSPC');
    expect(gspcQuote?.previousClose).toBe(6145.2);
    expect(gspcQuote?.changePct).toBeCloseTo(((6180.5 - 6145.2) / 6145.2) * 100, 1);

    // 3. Offline failure falls back cleanly to SQLite cached quotes without throwing
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ENOTFOUND offline');
    }) as typeof fetch;

    const offline = await refreshMarketQuotesAndBenchmarks(db, 'demo');
    expect(offline.fxRate).toBe(1.3912);
    expect(offline.updatedQuotes.length).toBeGreaterThan(0);

    // 4. Intraday quote before today's daily bar appears must use yesterday's close (not 2 days ago)
    const dec21 = Math.floor(Date.UTC(2026, 11, 21, 21, 0, 0) / 1000);
    const dec22 = Math.floor(Date.UTC(2026, 11, 22, 21, 0, 0) / 1000);
    const dec23Intraday = Math.floor(Date.UTC(2026, 11, 23, 15, 26, 0) / 1000);
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('query1.finance.yahoo.com')) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    currency: 'USD',
                    regularMarketPrice: 725.44,
                    regularMarketTime: dec23Intraday,
                    gmtoffset: -18000,
                    chartPreviousClose: 500.0,
                    shortName: 'Test Index',
                  },
                  timestamp: [dec21, dec22],
                  indicators: {
                    quote: [{ close: [653.24, 718.76] }],
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const intradayRefreshed = await refreshMarketQuotesAndBenchmarks(db, 'demo');
    const intradayGspc = intradayRefreshed.updatedQuotes.find((q) => q.symbol === '^GSPC');
    expect(intradayGspc?.previousClose).toBe(718.76);
    expect(intradayGspc?.changePct).toBeCloseTo(((725.44 - 718.76) / 718.76) * 100, 2);
  });

  it('serves all /api/connections REST endpoints and preserves accounts when deleting a connection', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/connections', createConnectionsRouter(db));

    // Save credentials
    const credRes = await request(app)
      .post('/api/connections/credentials')
      .send({ plaidClientId: 'cid-test-1234', plaidSecret: 'sec-test-9999', plaidEnv: 'sandbox' });
    expect(credRes.status).toBe(200);
    expect(credRes.body.plaidConfigured).toBe(true);
    expect(credRes.body.plaidSecret).toBeUndefined();

    // List connections in demo workspace (seeded has 2 connections)
    const demoList = await request(app).get('/api/connections?workspace=demo');
    expect(demoList.status).toBe(200);
    expect(demoList.body.connections).toHaveLength(2);
    expect(JSON.stringify(demoList.body)).not.toContain('encrypted_credentials');

    // Delete connection preserves accounts safely as manual with connection_id = NULL
    const delRes = await request(app).delete('/api/connections/demo-conn-nbc-plaid?workspace=demo');
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);

    const preservedAcc = db
      .prepare(`SELECT connection_id, source FROM accounts WHERE id = 'demo-acc-nbc-chequing'`)
      .get() as { connection_id: string | null; source: string };
    expect(preservedAcc.connection_id).toBeNull();
    expect(preservedAcc.source).toBe('seed');

    // Import preview & confirm over HTTP in live workspace
    const createAccNow = '2026-12-11T17:00:00.000Z';
    db.prepare(`
      INSERT INTO accounts
        (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, is_hidden, source, created_at, updated_at)
      VALUES ('live-http-chq', 'live', NULL, NULL, 'NBC', 'NBC Chequing', '1000', 'banking', 'chequing', 'CAD', 1000, 0, 'manual', ?, ?)
    `).run(createAccNow, createAccNow);

    const previewRes = await request(app)
      .post('/api/connections/import/preview')
      .send({
        accountId: 'live-http-chq',
        content: 'Date;Description;Retrait;Dépôt\n05/12/2026;IGA EXTRA;"45,20";\n',
      });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.totalRows).toBe(1);

    const confirmRes = await request(app)
      .post('/api/connections/import/confirm')
      .send({
        accountId: 'live-http-chq',
        sourceType: previewRes.body.sourceType,
        rows: previewRes.body.rows,
      });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.importedTransactions).toBe(1);
  });

  it('prunes sold snaptrade, import, and manual holdings when missing or zero-unit in SnapTrade positions', async () => {
    saveApiCredentials(db, {
      snaptradeClientId: 'PER-PRUNE-TEST',
      snaptradeConsumerKey: 'prune-secret',
    });

    const now = '2026-12-15T12:00:00.000Z';
    db.prepare(`
      INSERT INTO accounts
        (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, is_hidden, source, created_at, updated_at)
      VALUES ('live-prune-tfsa', 'live', NULL, 'ext-prune-1', 'NBDB', 'USD TFSA', '9999', 'investment', 'tfsa', 'USD', 5000, 0, 'snaptrade', ?, ?)
    `).run(now, now);

    const insertHolding = db.prepare(`
      INSERT INTO holdings
        (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
      VALUES (?, 'live', 'live-prune-tfsa', ?, ?, ?, 100, 'USD', 'equity', 'Broad Market ETF', 'US', 0, 0, ?, ?, ?)
    `);
    insertHolding.run('h-bwet-import', 'BWET', 'Breakwave Tanker', 3, 'import', now, now);
    insertHolding.run('h-sold-snap', 'SOLD', 'Sold Snap ETF', 2, 'snaptrade', now, now);
    insertHolding.run('h-qqq-keep', 'QQQ', 'Invesco QQQ', 5, 'snaptrade', now, now);
    insertHolding.run('h-man-prune', 'MANU', 'Manual Sold', 1, 'manual', now, now);

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      );
      if (url.pathname === '/accounts/all') {
        return new Response(
          JSON.stringify([{ id: 'ext-prune-1', name: 'USD TFSA', kind: 'registered', institution: 'NBDB', currency: 'USD', balance: 5000 }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/accounts/ext-prune-1/balances/v2') {
        return new Response(JSON.stringify([{ currency: 'USD', cash: 5000 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/accounts/ext-prune-1/positions/all') {
        return new Response(
          JSON.stringify([
            { symbol: 'QQQ', name: 'Invesco QQQ', units: 5, average_purchase_price: 500, price: 510, currency: 'USD' },
            { symbol: 'SOLD', name: 'Sold Snap ETF', units: 0, average_purchase_price: 100, price: 100, currency: 'USD' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/transactions') {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await syncSnapTradeAccount(db, 'live');

    const remaining = (
      db
        .prepare(`SELECT symbol FROM holdings WHERE account_id = 'live-prune-tfsa' ORDER BY symbol`)
        .all() as { symbol: string }[]
    ).map((r) => r.symbol);

    expect(remaining).toEqual(['QQQ']);
  });
});
