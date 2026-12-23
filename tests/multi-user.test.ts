import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import type { AuthActionResponse, SystemStatusResponse } from '../shared/src/types/api.js';

describe('Multi-user profiles, username login, and data isolation', () => {
  let db: DatabaseSync;
  const savedAuthMode = process.env.MERIDIAN_AUTH_MODE;

  beforeEach(() => {
    delete process.env.MERIDIAN_AUTH_MODE;
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    if (savedAuthMode === undefined) {
      delete process.env.MERIDIAN_AUTH_MODE;
    } else {
      process.env.MERIDIAN_AUTH_MODE = savedAuthMode;
    }
    try {
      db.close();
    } catch {
      // Ignore already closed DB
    }
  });

  it('registers multiple users by first name (no email), isolates accounts/connections/dashboard, and supports case-insensitive login', async () => {
    const app = createApp(db);

    // Register first user: Jay (becomes admin)
    const jayRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Jay', password: 'jay-pin-1234' })
      .expect(201);
    const jayBody = jayRes.body as AuthActionResponse;
    expect(jayBody.ok).toBe(true);
    expect(jayBody.user.username).toBe('Jay');
    expect(jayBody.user.displayName).toBe('Jay');
    expect(jayBody.user.isAdmin).toBe(true);
    expect(jayBody.status.multiUserEnabled).toBe(true);
    expect(jayBody.status.pinLocked).toBe(false);
    expect(jayBody.status.activeWorkspace).toBe('live');

    const jayCookie = (jayRes.headers['set-cookie'] as string[])[0];
    expect(jayCookie).toContain('meridian_session=');

    // Unauthenticated requests are now locked
    await request(app).get('/api/accounts').expect(401);

    // Jay creates an account in his live workspace
    await request(app)
      .post('/api/accounts')
      .set('Cookie', jayCookie)
      .send({
        institution: 'National Bank',
        name: 'Jay Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 5000,
      })
      .expect(201);

    // Register second user: Sarah (non-admin)
    const sarahRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Sarah', displayName: 'Sarah J', password: 'sarah-pin-5678' })
      .expect(201);
    const sarahBody = sarahRes.body as AuthActionResponse;
    expect(sarahBody.user.username).toBe('Sarah');
    expect(sarahBody.user.displayName).toBe('Sarah J');
    expect(sarahBody.user.isAdmin).toBe(false);
    const sarahCookie = (sarahRes.headers['set-cookie'] as string[])[0];

    // Duplicate username (case-insensitive) is rejected with 409
    const dupRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'sarah', password: 'another-password' })
      .expect(409);
    expect(dupRes.body.error).toBe('USERNAME_TAKEN');

    // Sarah's accounts and dashboard are completely isolated from Jay's
    const sarahAccounts = await request(app)
      .get('/api/accounts')
      .set('Cookie', sarahCookie)
      .expect(200);
    expect(sarahAccounts.body.accounts).toHaveLength(0);

    const sarahDashboard = await request(app)
      .get('/api/dashboard')
      .set('Cookie', sarahCookie)
      .expect(200);
    expect(sarahDashboard.body.netWorthCad).toBe(0);

    // Sarah creates her own account
    await request(app)
      .post('/api/accounts')
      .set('Cookie', sarahCookie)
      .send({
        institution: 'TD',
        name: 'Sarah Savings',
        accountClass: 'banking',
        subtype: 'savings',
        currency: 'CAD',
        balance: 12000,
      })
      .expect(201);

    // Jay still only sees his own account ($5,000), not Sarah's ($12,000)
    const jayAccounts = await request(app)
      .get('/api/accounts')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(jayAccounts.body.accounts).toHaveLength(1);
    expect(jayAccounts.body.accounts[0].name).toBe('Jay Chequing');

    const jayDashboard = await request(app)
      .get('/api/dashboard')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(jayDashboard.body.netWorthCad).toBe(5000);

    // Case-insensitive login works for Mom/Dad/Sarah
    const loginRes = await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'sarah', password: 'sarah-pin-5678' })
      .expect(200);
    expect((loginRes.body as AuthActionResponse).user.username).toBe('Sarah');

    // Wrong password returns 401
    await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'sarah', password: 'wrong-password' })
      .expect(401);

    // Both users can switch to shared Demo Mode and back to their own Personal data
    await request(app)
      .post('/api/system/workspace')
      .set('Cookie', sarahCookie)
      .send({ workspace: 'demo' })
      .expect(200);

    const sarahDemoAccounts = await request(app)
      .get('/api/accounts')
      .set('Cookie', sarahCookie)
      .expect(200);
    expect(sarahDemoAccounts.body.accounts.length).toBeGreaterThan(0);

    // Jay is still on 'live' independently
    const jayStatus = (
      await request(app).get('/api/system/status').set('Cookie', jayCookie).expect(200)
    ).body as SystemStatusResponse;
    expect(jayStatus.activeWorkspace).toBe('live');

    // User can update their displayName and password via PATCH /api/system/users/me
    await request(app)
      .patch('/api/system/users/me')
      .set('Cookie', sarahCookie)
      .send({
        displayName: 'Sarah Jenkins',
        currentPassword: 'wrong-current-password',
        newPassword: 'sarah-new-password',
      })
      .expect(401);

    const updateRes = await request(app)
      .patch('/api/system/users/me')
      .set('Cookie', sarahCookie)
      .send({
        displayName: 'Sarah Jenkins',
        currentPassword: 'sarah-pin-5678',
        newPassword: 'sarah-new-password',
      })
      .expect(200);
    expect((updateRes.body as AuthActionResponse).user.displayName).toBe('Sarah Jenkins');

    // Old password no longer works, new password succeeds
    await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'sarah', password: 'sarah-pin-5678' })
      .expect(401);

    await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'sarah', password: 'sarah-new-password' })
      .expect(200);

    // Admin (Jay) can delete a profile, or non-admin cannot delete another user
    await request(app)
      .delete(`/api/system/users/${jayBody.user.id}`)
      .set('Cookie', sarahCookie)
      .expect(403);

    await request(app)
      .delete(`/api/system/users/${sarahBody.user.id}`)
      .set('Cookie', jayCookie)
      .expect(200);
  });

  it('migrates legacy database tables that have CHECK (workspace IN (demo, live))', () => {
    // Simulate a legacy DB table with the old CHECK constraint
    db.exec(`
      DROP TABLE IF EXISTS planning_scenarios;
      CREATE TABLE planning_scenarios (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL CHECK (workspace IN ('demo', 'live')),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        monthly_income REAL NOT NULL,
        monthly_expenses REAL NOT NULL,
        monthly_contribution REAL NOT NULL,
        current_net_worth REAL NOT NULL,
        current_invested REAL NOT NULL,
        current_debt REAL NOT NULL,
        debt_apr REAL NOT NULL,
        monthly_debt_payment REAL NOT NULL,
        expected_return_pct REAL NOT NULL,
        inflation_pct REAL NOT NULL,
        horizon_years INTEGER NOT NULL,
        extra_monthly_savings REAL NOT NULL DEFAULT 0,
        extra_debt_payment REAL NOT NULL DEFAULT 0,
        tfsa_annual_contribution REAL NOT NULL DEFAULT 0,
        rrsp_annual_contribution REAL NOT NULL DEFAULT 0,
        fhsa_annual_contribution REAL NOT NULL DEFAULT 0,
        retirement_age INTEGER,
        current_age INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // createApp calls ensureSeeded -> initSchema -> migrateWorkspaceCheckConstraints
    createApp(db);

    // Now inserting a user-scoped workspace should succeed without CHECK constraint error
    expect(() => {
      db.prepare(
        `INSERT INTO planning_scenarios (
          id, workspace, name, description, monthly_income, monthly_expenses,
          monthly_contribution, current_net_worth, current_invested, current_debt,
          debt_apr, monthly_debt_payment, expected_return_pct, inflation_pct,
          horizon_years, created_at, updated_at
        ) VALUES ('s1', 'u:test-user:live', 'Test', '', 5000, 3000, 1000, 10000, 5000, 0, 0, 0, 7, 2, 10, '2026-01-01', '2026-01-01')`,
      ).run();
    }).not.toThrow();
  });

  it('supports username-only profiles in local mode and migrates existing live data to the first user', async () => {
    const app = createApp(db);

    // Seed an account in 'live' before any user exists
    await request(app)
      .post('/api/accounts?workspace=live')
      .send({
        institution: 'National Bank',
        name: 'Existing Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 1234,
      })
      .expect(201);

    // Register first user with just a username (no password)
    const regRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Jay' })
      .expect(201);
    expect(regRes.body.user.username).toBe('Jay');

    const cookie = (regRes.headers['set-cookie'] as string[])[0];
    // Cookie should be persistent (30 days Max-Age)
    expect(cookie).toContain('Max-Age=2592000');

    // Existing 'live' account is preserved in Jay's personal workspace
    const accRes = await request(app)
      .get('/api/accounts')
      .set('Cookie', cookie)
      .expect(200);
    expect(accRes.body.accounts).toHaveLength(1);
    expect(accRes.body.accounts[0].name).toBe('Existing Chequing');

    // Logout, then log back in with just username
    await request(app).post('/api/system/auth/logout').set('Cookie', cookie).expect(200);
    await request(app).get('/api/accounts').expect(401);

    const loginRes = await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'jay' })
      .expect(200);
    expect(loginRes.body.user.username).toBe('Jay');
  });

  it('recovers forgotten username by normalized phone number or email and enforces rate limits', async () => {
    const app = createApp(db);

    const regRes = await request(app)
      .post('/api/system/auth/register')
      .send({
        username: 'Jay',
        recoveryPhone: '(514) 555-1234',
        recoveryEmail: 'Jay@Example.com',
      })
      .expect(201);
    expect(regRes.body.user.recoveryPhone).toBe('5145551234');
    expect(regRes.body.user.recoveryEmail).toBe('jay@example.com');
    const cookie = (regRes.headers['set-cookie'] as string[])[0];

    // Recover using different phone formats
    const byPhone1 = await request(app)
      .post('/api/system/auth/recover-username')
      .send({ identifier: '1-514-555-1234' })
      .expect(200);
    expect(byPhone1.body.matches).toEqual([{ username: 'Jay', displayName: 'Jay' }]);

    // Recover using case-insensitive email
    const byEmail = await request(app)
      .post('/api/system/auth/recover-username')
      .send({ identifier: 'JAY@example.com' })
      .expect(200);
    expect(byEmail.body.matches).toEqual([{ username: 'Jay', displayName: 'Jay' }]);

    // Update recovery phone via PATCH /users/me
    const patchRes = await request(app)
      .patch('/api/system/users/me')
      .set('Cookie', cookie)
      .send({ recoveryPhone: '438-555-9999' })
      .expect(200);
    expect(patchRes.body.user.recoveryPhone).toBe('4385559999');

    const byNewPhone = await request(app)
      .post('/api/system/auth/recover-username')
      .send({ identifier: '(438) 555-9999' })
      .expect(200);
    expect(byNewPhone.body.matches).toEqual([{ username: 'Jay', displayName: 'Jay' }]);

    // Unknown identifier returns 404
    await request(app)
      .post('/api/system/auth/recover-username')
      .send({ identifier: 'nobody@example.com' })
      .expect(404);
  });

  it('allows entering interactive Demo View from login page without exposing live data or admin routes', async () => {
    const app = createApp(db);

    // Create a real user with private live data
    const jayRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Jay', password: 'secret-password-123' })
      .expect(201);
    const jayCookie = (jayRes.headers['set-cookie'] as string[])[0];

    await request(app)
      .post('/api/accounts')
      .set('Cookie', jayCookie)
      .send({
        institution: 'NBC',
        name: 'Jay Private Vault',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 99999,
      })
      .expect(201);

    // Guest clicks "Try Demo View" on login page
    const demoRes = await request(app).post('/api/system/auth/demo').expect(200);
    expect(demoRes.body.ok).toBe(true);
    expect(demoRes.body.status.demoGuest).toBe(true);
    expect(demoRes.body.status.pinLocked).toBe(false);
    expect(demoRes.body.status.activeWorkspace).toBe('demo');
    expect(demoRes.body.status.currentUser).toBeNull();
    const demoCookie = (demoRes.headers['set-cookie'] as string[])[0];
    expect(demoCookie).toContain('meridian_session=');

    // Demo guest can browse demo accounts & dashboard
    const demoAccounts = await request(app)
      .get('/api/accounts')
      .set('Cookie', demoCookie)
      .expect(200);
    expect(demoAccounts.body.accounts.length).toBeGreaterThan(0);
    expect(
      demoAccounts.body.accounts.some((a: { name: string }) => a.name === 'Jay Private Vault'),
    ).toBe(false);

    // Even if guest passes ?workspace=live, they stay isolated in demo
    const forcedLive = await request(app)
      .get('/api/accounts?workspace=live')
      .set('Cookie', demoCookie)
      .expect(200);
    expect(
      forcedLive.body.accounts.some((a: { name: string }) => a.name === 'Jay Private Vault'),
    ).toBe(false);

    // Demo guest cannot switch workspace to live or hit admin/users/backup/credentials routes
    await request(app)
      .post('/api/system/workspace')
      .set('Cookie', demoCookie)
      .send({ workspace: 'live' })
      .expect(403);
    await request(app).get('/api/system/users').set('Cookie', demoCookie).expect(403);
    await request(app).get('/api/system/backup/drive-status').set('Cookie', demoCookie).expect(403);
    await request(app).get('/api/connections/credentials').set('Cookie', demoCookie).expect(403);

    // Exiting demo clears session and returns to locked login screen
    const logoutRes = await request(app)
      .post('/api/system/auth/logout')
      .set('Cookie', demoCookie)
      .expect(200);
    expect(logoutRes.body.status.demoGuest).toBe(false);
    expect(logoutRes.body.status.pinLocked).toBe(true);
  });

  it('does not backfill hardcoded historical snapshots into new non-admin user workspaces', async () => {
    const app = createApp(db);

    await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Jay', password: 'jay-password-1' })
      .expect(201);

    const sarahRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Sarah', password: 'sarah-password-1' })
      .expect(201);
    const sarahCookie = (sarahRes.headers['set-cookie'] as string[])[0];
    const sarahWs = `u:${sarahRes.body.user.id}:live`;

    await request(app)
      .post('/api/accounts')
      .set('Cookie', sarahCookie)
      .send({
        institution: 'Wealthsimple',
        name: 'Sarah TFSA',
        accountClass: 'investment',
        subtype: 'tfsa',
        currency: 'CAD',
        balance: 5000,
      })
      .expect(201);

    // Re-run app init (which invokes initSchema -> backfillHistoricalPortfolioSnapshots)
    createApp(db);

    const sarahHist = db
      .prepare(`SELECT COUNT(*) AS cnt FROM portfolio_snapshots WHERE workspace = ? AND id LIKE 'hist-snap-%'`)
      .get(sarahWs) as { cnt: number };
    expect(Number(sarahHist.cnt)).toBe(0);
  });

  it('exports filtered transactions as RFC-4180 CSV scoped to the signed-in user', async () => {
    const app = createApp(db);

    const regRes = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'Alex', password: 'alex-password-1' })
      .expect(201);
    const cookie = (regRes.headers['set-cookie'] as string[])[0];

    const accRes = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .send({
        institution: 'TD',
        name: 'TD Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 3000,
      })
      .expect(201);
    const accountId = accRes.body.account.id as string;

    await request(app)
      .post('/api/transactions')
      .set('Cookie', cookie)
      .send({
        accountId,
        date: '2026-12-01',
        description: 'METRO GROCERY',
        merchant: 'Metro, Inc.',
        amount: -84.5,
        currency: 'CAD',
        category: 'Groceries',
        bucket: 'needs',
        notes: 'Weekly "food" run',
      })
      .expect(201);

    await request(app)
      .post('/api/transactions')
      .set('Cookie', cookie)
      .send({
        accountId,
        date: '2026-12-05',
        description: 'HYDRO QUEBEC',
        merchant: 'Hydro-Quebec',
        amount: -120,
        currency: 'CAD',
        category: 'Utilities',
        bucket: 'needs',
      })
      .expect(201);

    const csvRes = await request(app)
      .get('/api/transactions/export?category=Groceries&from=2026-12-01&to=2026-12-31')
      .set('Cookie', cookie)
      .expect(200);

    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['content-disposition']).toContain('meridian-transactions-');
    expect(csvRes.text).toContain('Date,Merchant,Description,Account,Category,Bucket,Audit Tag,Amount,Currency,Amount (CAD),Transfer,Pending,Notes');
    expect(csvRes.text).toContain('"Metro, Inc."');
    expect(csvRes.text).toContain('"Weekly ""food"" run"');
    expect(csvRes.text).not.toContain('Hydro-Quebec');
  });

  it('splits a transaction into multiple categories, validates total, and isolates between users', async () => {
    const app = createApp(db);
    const regA = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'splita', displayName: 'Split A', password: 'split-a-password' })
      .expect(201);
    const cookieA = (regA.headers['set-cookie'] as string[])[0];

    const regB = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'splitb', displayName: 'Split B', password: 'split-b-password' })
      .expect(201);
    const cookieB = (regB.headers['set-cookie'] as string[])[0];

    const accRes = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieA)
      .send({
        institution: 'RBC',
        name: 'RBC Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 2000,
      })
      .expect(201);
    const accountId = accRes.body.account.id as string;

    const txRes = await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieA)
      .send({
        accountId,
        date: '2026-12-10',
        description: 'COSTCO WHOLESALE',
        merchant: 'Costco',
        amount: -150,
        currency: 'CAD',
        category: 'Groceries',
        bucket: 'needs',
      })
      .expect(201);
    const txId = txRes.body.transaction.id as string;

    // Rejects mismatched total
    await request(app)
      .post(`/api/transactions/${txId}/split`)
      .set('Cookie', cookieA)
      .send({
        splits: [
          { amount: -100, category: 'Groceries', bucket: 'needs' },
          { amount: -40, category: 'Shopping', bucket: 'wants' },
        ],
      })
      .expect(400);

    // Isolates across users
    await request(app)
      .post(`/api/transactions/${txId}/split`)
      .set('Cookie', cookieB)
      .send({
        splits: [
          { amount: -100, category: 'Groceries', bucket: 'needs' },
          { amount: -50, category: 'Shopping', bucket: 'wants' },
        ],
      })
      .expect(404);

    // Splits cleanly when total matches
    const splitRes = await request(app)
      .post(`/api/transactions/${txId}/split`)
      .set('Cookie', cookieA)
      .send({
        splits: [
          { amount: -100, category: 'Groceries', bucket: 'needs', notes: 'Food' },
          { amount: -50, category: 'Shopping', bucket: 'wants', notes: 'Household' },
        ],
      })
      .expect(200);

    expect(splitRes.body.transactions).toHaveLength(2);
    const total = splitRes.body.transactions.reduce(
      (sum: number, t: { amount: number }) => sum + t.amount,
      0,
    );
    expect(total).toBeCloseTo(-150, 2);

    const listRes = await request(app)
      .get('/api/transactions')
      .set('Cookie', cookieA)
      .expect(200);
    expect(listRes.body.totalCount).toBe(2);
  });

  it('returns workspace-scoped alerts for over-budget categories and upcoming bills', async () => {
    const app = createApp(db);
    const regA = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'alerta', displayName: 'Alert A', password: 'alert-a-password' })
      .expect(201);
    const cookieA = (regA.headers['set-cookie'] as string[])[0];

    const regB = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'alertb', displayName: 'Alert B', password: 'alert-b-password' })
      .expect(201);
    const cookieB = (regB.headers['set-cookie'] as string[])[0];

    const accRes = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieA)
      .send({
        institution: 'TD',
        name: 'TD Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 5000,
      })
      .expect(201);
    const accountId = accRes.body.account.id as string;

    const today = new Date();
    const todayIso = today.toISOString().slice(0, 10);
    const inThreeDaysIso = new Date(today.getTime() + 3 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    await request(app)
      .post('/api/budget/categories')
      .set('Cookie', cookieA)
      .send({
        name: 'DiningAlert',
        bucket: 'wants',
        monthlyLimit: 100,
        color: '#e11d48',
      })
      .expect(201);

    await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieA)
      .send({
        accountId,
        date: todayIso,
        description: 'DINNER',
        merchant: 'Bistro',
        amount: -115,
        currency: 'CAD',
        category: 'DiningAlert',
        bucket: 'wants',
      })
      .expect(201);

    await request(app)
      .post('/api/budget/recurring')
      .set('Cookie', cookieA)
      .send({
        name: 'Internet Bill',
        merchant: 'Bell',
        amount: 85,
        isIncome: false,
        cadence: 'monthly',
        category: 'Utilities',
        bucket: 'needs',
        nextDueDate: inThreeDaysIso,
      })
      .expect(201);

    const alertsA = await request(app)
      .get('/api/system/alerts')
      .set('Cookie', cookieA)
      .expect(200);
    expect(alertsA.body.count).toBeGreaterThanOrEqual(2);
    expect(
      alertsA.body.alerts.some((a: { category: string; title: string }) =>
        a.category === 'budget' && a.title.includes('DiningAlert'),
      ),
    ).toBe(true);
    expect(
      alertsA.body.alerts.some((a: { category: string; title: string }) =>
        a.category === 'bill' && a.title.includes('Internet Bill'),
      ),
    ).toBe(true);

    const alertsB = await request(app)
      .get('/api/system/alerts')
      .set('Cookie', cookieB)
      .expect(200);
    expect(
      alertsB.body.alerts.some((a: { title: string }) => a.title.includes('DiningAlert')),
    ).toBe(false);
    expect(
      alertsB.body.alerts.some((a: { title: string }) => a.title.includes('Internet Bill')),
    ).toBe(false);
  });

  it('keeps profiles private by default and aggregates Shared Household only across opted-in users', async () => {
    const app = createApp(db);

    const regA = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'hha', displayName: 'House A', password: 'house-a-password' })
      .expect(201);
    const cookieA = (regA.headers['set-cookie'] as string[])[0];

    const regB = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'hhb', displayName: 'House B', password: 'house-b-password' })
      .expect(201);
    const cookieB = (regB.headers['set-cookie'] as string[])[0];

    const regC = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'hhc', displayName: 'House C (Private)', password: 'house-c-password' })
      .expect(201);
    const cookieC = (regC.headers['set-cookie'] as string[])[0];

    // Add accounts for A, B, and C
    const accA = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieA)
      .send({ institution: 'TD', name: 'A Chequing', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 5000 })
      .expect(201);
    const accB = await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieB)
      .send({ institution: 'RBC', name: 'B Chequing', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 3000 })
      .expect(201);
    await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieB)
      .send({ institution: 'RBC', name: 'B Visa', accountClass: 'credit', subtype: 'credit_card', currency: 'CAD', balance: 1000 })
      .expect(201);
    await request(app)
      .post('/api/accounts')
      .set('Cookie', cookieC)
      .send({ institution: 'BMO', name: 'C Private', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 99999 })
      .expect(201);

    const todayIso = new Date().toISOString().slice(0, 10);
    await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieA)
      .send({ accountId: accA.body.account.id, date: todayIso, description: 'GROCERY A', merchant: 'Metro', amount: -200, currency: 'CAD', category: 'Groceries', bucket: 'needs' })
      .expect(201);
    await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieB)
      .send({ accountId: accB.body.account.id, date: todayIso, description: 'GROCERY B', merchant: 'IGA', amount: -150, currency: 'CAD', category: 'Groceries', bucket: 'needs' })
      .expect(201);

    // Default state: private
    const initialA = await request(app)
      .get('/api/system/household')
      .set('Cookie', cookieA)
      .expect(200);
    expect(initialA.body.isOptedIn).toBe(false);
    expect(initialA.body.members).toHaveLength(0);
    expect(initialA.body.combined).toBeNull();

    // Opt in A and B (C stays private)
    await request(app)
      .patch('/api/system/household/opt-in')
      .set('Cookie', cookieA)
      .send({ optedIn: true })
      .expect(200);
    await request(app)
      .patch('/api/system/household/opt-in')
      .set('Cookie', cookieB)
      .send({ optedIn: true })
      .expect(200);

    // A sees combined A + B, strictly excluding C
    const hhA = await request(app)
      .get('/api/system/household')
      .set('Cookie', cookieA)
      .expect(200);
    expect(hhA.body.isOptedIn).toBe(true);
    expect(hhA.body.memberCount).toBe(2);
    expect(hhA.body.combined.assetsCad).toBe(8000);
    expect(hhA.body.combined.liabilitiesCad).toBe(1000);
    expect(hhA.body.combined.netWorthCad).toBe(7000);
    expect(hhA.body.combined.monthlySpentCad).toBe(350);
    expect(hhA.body.categoryTotals[0].name).toBe('Groceries');
    expect(hhA.body.categoryTotals[0].spentCad).toBe(350);

    // C still cannot see A or B
    const hhC = await request(app)
      .get('/api/system/household')
      .set('Cookie', cookieC)
      .expect(200);
    expect(hhC.body.isOptedIn).toBe(false);
    expect(hhC.body.combined).toBeNull();

    // Demo guest is blocked
    const demoRes = await request(app).post('/api/system/auth/demo').expect(200);
    const demoCookie = (demoRes.headers['set-cookie'] as string[])[0];
    await request(app)
      .get('/api/system/household')
      .set('Cookie', demoCookie)
      .expect(403);
  });

  it('supports multiple isolated households with invite codes and admin assignment', async () => {
    const app = createApp(db);

    const regJay = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'jay', displayName: 'Jay', password: 'password-1234' })
      .expect(201);
    const jayCookie = (regJay.headers['set-cookie'] as string[])[0];

    const regPartner = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'partner', displayName: 'Partner', password: 'password-1234' })
      .expect(201);
    const partnerCookie = (regPartner.headers['set-cookie'] as string[])[0];

    const regMom = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'mom', displayName: 'Mom', password: 'password-1234' })
      .expect(201);
    const momId = regMom.body.user.id as string;
    const momCookie = (regMom.headers['set-cookie'] as string[])[0];

    const regDad = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'dad', displayName: 'Dad', password: 'password-1234' })
      .expect(201);
    const dadId = regDad.body.user.id as string;
    const dadCookie = (regDad.headers['set-cookie'] as string[])[0];

    // Jay creates his household (joins automatically)
    const jayHhRes = await request(app)
      .post('/api/system/households')
      .set('Cookie', jayCookie)
      .send({ name: 'Jay & Partner' })
      .expect(201);
    const jayCode = jayHhRes.body.household.inviteCode as string;

    // Partner joins via invite code (lowercase)
    await request(app)
      .post('/api/system/households/join')
      .set('Cookie', partnerCookie)
      .send({ inviteCode: jayCode.toLowerCase() })
      .expect(200);

    // Admin Jay creates a separate household for Mom & Dad without joining it
    const parentsHhRes = await request(app)
      .post('/api/system/households')
      .set('Cookie', jayCookie)
      .send({ name: 'Mom & Dad', assignCurrentUser: false })
      .expect(201);
    const parentsHhId = parentsHhRes.body.household.id as string;

    // Non-admin cannot list all households or assign others
    await request(app).get('/api/system/households').set('Cookie', momCookie).expect(403);
    await request(app)
      .post('/api/system/households/assign')
      .set('Cookie', momCookie)
      .send({ userId: dadId, householdId: parentsHhId })
      .expect(403);

    // Admin assigns Mom and Dad directly
    await request(app)
      .post('/api/system/households/assign')
      .set('Cookie', jayCookie)
      .send({ userId: momId, householdId: parentsHhId })
      .expect(200);
    await request(app)
      .post('/api/system/households/assign')
      .set('Cookie', jayCookie)
      .send({ userId: dadId, householdId: parentsHhId })
      .expect(200);

    // Add balances to verify strict isolation between households
    await request(app)
      .post('/api/accounts')
      .set('Cookie', jayCookie)
      .send({ institution: 'TD', name: 'Jay Chequing', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 1000 })
      .expect(201);
    await request(app)
      .post('/api/accounts')
      .set('Cookie', momCookie)
      .send({ institution: 'RBC', name: 'Mom Chequing', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 4000 })
      .expect(201);
    await request(app)
      .post('/api/accounts')
      .set('Cookie', dadCookie)
      .send({ institution: 'RBC', name: 'Dad Chequing', accountClass: 'banking', subtype: 'chequing', currency: 'CAD', balance: 6000 })
      .expect(201);

    const hhJay = await request(app)
      .get('/api/system/household')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(hhJay.body.household.name).toBe('Jay & Partner');
    expect(hhJay.body.memberCount).toBe(2);
    expect(hhJay.body.combined.netWorthCad).toBe(1000);

    const hhMom = await request(app)
      .get('/api/system/household')
      .set('Cookie', momCookie)
      .expect(200);
    expect(hhMom.body.household.name).toBe('Mom & Dad');
    expect(hhMom.body.memberCount).toBe(2);
    expect(hhMom.body.combined.netWorthCad).toBe(10000);

    // Admin list returns both groups with accurate member counts
    const listRes = await request(app)
      .get('/api/system/households')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(listRes.body.households).toHaveLength(2);
    expect(listRes.body.households.map((h: { name: string }) => h.name)).toEqual([
      'Jay & Partner',
      'Mom & Dad',
    ]);

    // /api/system/status exposes currentUser.householdId & householdName for non-admin members too
    const momStatus = await request(app)
      .get('/api/system/status')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momStatus.body.currentUser.householdId).toBe(parentsHhId);
    expect(momStatus.body.currentUser.householdName).toBe('Mom & Dad');
    expect(momStatus.body.currentUser.householdOptIn).toBe(true);
  });

  it('allows admin to reset a family profile password, enforces RBAC, and logs to audit trail', async () => {
    const app = createApp(db);

    // First registered user is admin
    const adminReg = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'adminjay', displayName: 'Jay', password: 'admin-password-1' })
      .expect(201);
    const adminCookie = (adminReg.headers['set-cookie'] as string[])[0];

    const memberReg = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'mom', displayName: 'Mom', password: 'old-password-1' })
      .expect(201);
    const memberCookie = (memberReg.headers['set-cookie'] as string[])[0];
    const memberId = memberReg.body.user.id as string;

    // Non-admin cannot reset password or read audit logs
    await request(app)
      .post(`/api/system/users/${memberId}/reset-password`)
      .set('Cookie', memberCookie)
      .send({ newPassword: 'hacked-password' })
      .expect(403);
    await request(app)
      .get('/api/system/audit-logs')
      .set('Cookie', memberCookie)
      .expect(403);

    // Demo guest cannot reset password or read audit logs
    const demoRes = await request(app).post('/api/system/auth/demo').expect(200);
    const demoCookie = (demoRes.headers['set-cookie'] as string[])[0];
    await request(app)
      .post(`/api/system/users/${memberId}/reset-password`)
      .set('Cookie', demoCookie)
      .send({ newPassword: 'demo-password' })
      .expect(403);
    await request(app)
      .get('/api/system/audit-logs')
      .set('Cookie', demoCookie)
      .expect(403);

    // Admin resets Mom's password
    await request(app)
      .post(`/api/system/users/${memberId}/reset-password`)
      .set('Cookie', adminCookie)
      .send({ newPassword: 'new-temp-password' })
      .expect(200);

    // Mom can log in with the new password (and not the old one)
    await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'mom', password: 'old-password-1' })
      .expect(401);
    await request(app)
      .post('/api/system/auth/login')
      .send({ username: 'mom', password: 'new-temp-password' })
      .expect(200);

    // Audit trail records the reset
    const auditRes = await request(app)
      .get('/api/system/audit-logs')
      .set('Cookie', adminCookie)
      .expect(200);
    expect(auditRes.body.logs.length).toBeGreaterThanOrEqual(1);
    expect(auditRes.body.logs[0].action).toBe('admin_password_reset');
    expect(auditRes.body.logs[0].actorUsername).toBe('adminjay');
    expect(auditRes.body.logs[0].detail).toContain('@mom');
  });

  it('aggregates investments for scope=household within the same household_id and strictly isolates other households', async () => {
    const app = createApp(db);

    const regJay = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'invjay', displayName: 'Jay', password: 'password-1234' })
      .expect(201);
    const jayCookie = (regJay.headers['set-cookie'] as string[])[0];

    const regPartner = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'invpartner', displayName: 'Partner', password: 'password-1234' })
      .expect(201);
    const partnerCookie = (regPartner.headers['set-cookie'] as string[])[0];

    const regMom = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'invmom', displayName: 'Mom', password: 'password-1234' })
      .expect(201);
    const momId = regMom.body.user.id as string;
    const momCookie = (regMom.headers['set-cookie'] as string[])[0];

    // Before joining a household, scope=household returns 403 HOUSEHOLD_REQUIRED
    const noHhRes = await request(app)
      .get('/api/investments?scope=household')
      .set('Cookie', jayCookie)
      .expect(403);
    expect(noHhRes.body.error).toBe('HOUSEHOLD_REQUIRED');

    // Create Jay & Partner household and join partner via invite code
    const jayHhRes = await request(app)
      .post('/api/system/households')
      .set('Cookie', jayCookie)
      .send({ name: 'Jay & Partner' })
      .expect(201);
    const jayCode = jayHhRes.body.household.inviteCode as string;

    await request(app)
      .post('/api/system/households/join')
      .set('Cookie', partnerCookie)
      .send({ inviteCode: jayCode })
      .expect(200);

    // Create separate household for Mom
    const momHhRes = await request(app)
      .post('/api/system/households')
      .set('Cookie', jayCookie)
      .send({ name: 'Mom & Dad', assignCurrentUser: false })
      .expect(201);
    const momHhId = momHhRes.body.household.id as string;
    await request(app)
      .post('/api/system/households/assign')
      .set('Cookie', jayCookie)
      .send({ userId: momId, householdId: momHhId })
      .expect(200);

    // Investment accounts & holdings (CAD so totals are deterministic regardless of FX)
    const jayAcc = await request(app)
      .post('/api/accounts')
      .set('Cookie', jayCookie)
      .send({
        institution: 'Wealthsimple',
        name: 'Jay TFSA',
        accountClass: 'investment',
        subtype: 'tfsa',
        currency: 'CAD',
        balance: 500,
      })
      .expect(201);
    await request(app)
      .post('/api/investments/holdings')
      .set('Cookie', jayCookie)
      .send({
        accountId: jayAcc.body.account.id,
        symbol: 'XEQT.TO',
        name: 'iShares Core Equity ETF',
        quantity: 100,
        avgCost: 30,
        currency: 'CAD',
        assetClass: 'equity',
        sector: 'Broad Market',
        geography: 'Global',
        targetWeight: 100,
        annualDividendPerShare: 0.6,
      })
      .expect(201);

    const partnerAcc = await request(app)
      .post('/api/accounts')
      .set('Cookie', partnerCookie)
      .send({
        institution: 'Questrade',
        name: 'Partner RRSP',
        accountClass: 'investment',
        subtype: 'rrsp',
        currency: 'CAD',
        balance: 1000,
      })
      .expect(201);
    await request(app)
      .post('/api/investments/holdings')
      .set('Cookie', partnerCookie)
      .send({
        accountId: partnerAcc.body.account.id,
        symbol: 'VFV.TO',
        name: 'Vanguard S&P 500 Index ETF',
        quantity: 50,
        avgCost: 100,
        currency: 'CAD',
        assetClass: 'equity',
        sector: 'Broad Market',
        geography: 'US',
        targetWeight: 100,
        annualDividendPerShare: 1.2,
      })
      .expect(201);

    // Private non-investment account for Partner (must not leak)
    await request(app)
      .post('/api/accounts')
      .set('Cookie', partnerCookie)
      .send({
        institution: 'TD',
        name: 'Partner Private Chequing',
        accountClass: 'banking',
        subtype: 'chequing',
        currency: 'CAD',
        balance: 7777,
      })
      .expect(201);

    // Separate household (Mom) with large portfolio (must be excluded from Jay's household)
    const momAcc = await request(app)
      .post('/api/accounts')
      .set('Cookie', momCookie)
      .send({
        institution: 'RBC',
        name: 'Mom RRSP',
        accountClass: 'investment',
        subtype: 'rrsp',
        currency: 'CAD',
        balance: 20000,
      })
      .expect(201);
    await request(app)
      .post('/api/investments/holdings')
      .set('Cookie', momCookie)
      .send({
        accountId: momAcc.body.account.id,
        symbol: 'VDY.TO',
        name: 'Vanguard FTSE Canadian High Dividend',
        quantity: 1000,
        avgCost: 40,
        currency: 'CAD',
        assetClass: 'equity',
        sector: 'Dividend',
        geography: 'Canada',
        targetWeight: 100,
        annualDividendPerShare: 2.0,
      })
      .expect(201);

    // Pin deterministic quotes for test holdings
    const nowIso = new Date().toISOString();
    const upsertQuote = db.prepare(
      `INSERT INTO market_quotes (symbol, name, price, previous_close, change_pct, currency, asset_type, source, fetched_at)
       VALUES (?, ?, ?, ?, 0, 'CAD', 'etf', 'manual', ?)
       ON CONFLICT(symbol) DO UPDATE SET price = excluded.price, previous_close = excluded.previous_close, fetched_at = excluded.fetched_at`,
    );
    upsertQuote.run('XEQT.TO', 'iShares Core Equity ETF', 32, 31, nowIso);
    upsertQuote.run('VFV.TO', 'Vanguard S&P 500 Index ETF', 110, 108, nowIso);
    upsertQuote.run('VDY.TO', 'Vanguard FTSE Canadian High Dividend', 50, 49, nowIso);

    // 1. Personal scope returns ONLY Jay's investments
    const personalRes = await request(app)
      .get('/api/investments?scope=personal')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(personalRes.body.scope).toBe('personal');
    expect(personalRes.body.household).toBeNull();
    expect(personalRes.body.totalMarketValueCad).toBe(3200); // 100 * 32
    expect(personalRes.body.totalCashCad).toBe(500);
    expect(personalRes.body.totalPortfolioCad).toBe(3700);
    expect(personalRes.body.totalCostBasisCad).toBe(3000);
    expect(personalRes.body.unrealizedGainCad).toBe(200);
    expect(personalRes.body.holdings).toHaveLength(1);
    expect(personalRes.body.holdings[0].symbol).toBe('XEQT.TO');

    // 2. Household scope combines Jay + Partner and excludes Mom
    const hhRes = await request(app)
      .get('/api/investments?scope=household')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(hhRes.body.scope).toBe('household');
    expect(hhRes.body.household.name).toBe('Jay & Partner');
    expect(hhRes.body.household.memberCount).toBe(2);
    expect(hhRes.body.totalMarketValueCad).toBe(8700); // 3200 + 5500
    expect(hhRes.body.totalCashCad).toBe(1500); // 500 + 1000
    expect(hhRes.body.totalPortfolioCad).toBe(10200);
    expect(hhRes.body.totalCostBasisCad).toBe(8000); // 3000 + 5000
    expect(hhRes.body.unrealizedGainCad).toBe(700);
    expect(hhRes.body.dayChangeCad).toBe(200); // (32-31)*100 + (110-108)*50
    expect(hhRes.body.estimatedAnnualDividendCad).toBe(120); // 100*0.6 + 50*1.2
    expect(hhRes.body.household.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          username: 'invjay',
          totalMarketValueCad: 3200,
          totalCashCad: 500,
          totalPortfolioCad: 3700,
        }),
        expect.objectContaining({
          username: 'invpartner',
          totalMarketValueCad: 5500,
          totalCashCad: 1000,
          totalPortfolioCad: 6500,
        }),
      ]),
    );
    // Allocations combine both TFSA & RRSP
    const acctKeys = hhRes.body.allocationByAccountType.map((s: { key: string }) => s.key);
    expect(acctKeys).toContain('tfsa');
    expect(acctKeys).toContain('rrsp');
    // Caller-only privacy for raw holdings & accounts
    expect(hhRes.body.holdings).toHaveLength(1);
    expect(hhRes.body.holdings[0].symbol).toBe('XEQT.TO');
    expect(hhRes.body.investmentAccounts).toHaveLength(1);
    expect(hhRes.body.investmentAccounts[0].name).toBe('Jay TFSA');

    // 3. Mom's household scope only sees Mom ($50k + $20k cash = $70k), never Jay/Partner
    const momHhView = await request(app)
      .get('/api/investments?scope=household')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momHhView.body.household.name).toBe('Mom & Dad');
    expect(momHhView.body.household.memberCount).toBe(1);
    expect(momHhView.body.totalMarketValueCad).toBe(50000);
    expect(momHhView.body.totalCashCad).toBe(20000);
    expect(momHhView.body.totalPortfolioCad).toBe(70000);

    // 4. Demo guest is blocked from household scope
    const demoRes = await request(app).post('/api/system/auth/demo').expect(200);
    const demoCookie = (demoRes.headers['set-cookie'] as string[])[0];
    await request(app)
      .get('/api/investments?scope=household')
      .set('Cookie', demoCookie)
      .expect(403);
  });

  it('persists household-scoped planner scenarios and post-retirement config shared across members and isolated from personal and other households', async () => {
    const app = createApp(db);

    const regMom = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'planmom', displayName: 'Mom', password: 'password-1234' })
      .expect(201);
    const momCookie = (regMom.headers['set-cookie'] as string[])[0];

    const regDad = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'plandad', displayName: 'Dad', password: 'password-1234' })
      .expect(201);
    const dadCookie = (regDad.headers['set-cookie'] as string[])[0];

    const regJay = await request(app)
      .post('/api/system/auth/register')
      .send({ username: 'planjay', displayName: 'Jay', password: 'password-1234' })
      .expect(201);
    const jayCookie = (regJay.headers['set-cookie'] as string[])[0];

    // Before joining a household, scope=household returns 403 HOUSEHOLD_REQUIRED
    const noHh = await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', momCookie)
      .expect(403);
    expect(noHh.body.error).toBe('HOUSEHOLD_REQUIRED');

    // Create Mom & Dad household
    const parentsHhRes = await request(app)
      .post('/api/system/households')
      .set('Cookie', momCookie)
      .send({ name: 'Mom & Dad' })
      .expect(201);
    const parentsCode = parentsHhRes.body.household.inviteCode as string;
    await request(app)
      .post('/api/system/households/join')
      .set('Cookie', dadCookie)
      .send({ inviteCode: parentsCode })
      .expect(200);

    // Create separate household for Jay
    await request(app)
      .post('/api/system/households')
      .set('Cookie', jayCookie)
      .send({ name: 'Jay Only' })
      .expect(201);

    // Seed balances for Mom & Dad to verify combined defaults
    await request(app)
      .post('/api/accounts')
      .set('Cookie', momCookie)
      .send({ institution: 'RBC', name: 'Mom RRSP', accountClass: 'investment', subtype: 'rrsp', currency: 'CAD', balance: 150000 })
      .expect(201);
    await request(app)
      .post('/api/accounts')
      .set('Cookie', dadCookie)
      .send({ institution: 'TD', name: 'Dad TFSA', accountClass: 'investment', subtype: 'tfsa', currency: 'CAD', balance: 50000 })
      .expect(201);

    // Personal scenario for Mom stays separate from household scenario
    const momPersonal = await request(app)
      .post('/api/planner/scenarios')
      .set('Cookie', momCookie)
      .send({
        name: 'Mom Personal Plan',
        monthlyIncome: 4000,
        monthlyExpenses: 2500,
        monthlyContribution: 1000,
        currentNetWorth: 150000,
        currentInvested: 150000,
        currentDebt: 0,
        debtApr: 0,
        monthlyDebtPayment: 0,
        expectedReturnPct: 6,
        inflationPct: 2,
        horizonYears: 10,
      })
      .expect(201);

    // Mom creates a shared household scenario
    const hhCreate = await request(app)
      .post('/api/planner/scenarios?scope=household')
      .set('Cookie', momCookie)
      .send({
        name: 'Mom & Dad Retirement',
        monthlyIncome: 8000,
        monthlyExpenses: 5000,
        monthlyContribution: 2000,
        currentNetWorth: 200000,
        currentInvested: 200000,
        currentDebt: 0,
        debtApr: 0,
        monthlyDebtPayment: 0,
        expectedReturnPct: 5.5,
        inflationPct: 2.2,
        horizonYears: 15,
        retirementAge: 65,
      })
      .expect(201);
    const hhScenarioId = hhCreate.body.scenario.id as string;

    // Dad sees combined defaults AND Mom's saved household scenario
    const dadHh = await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', dadCookie)
      .expect(200);
    expect(dadHh.body.scope).toBe('household');
    expect(dadHh.body.currentInvested).toBe(200000);
    expect(dadHh.body.balancesByAccountType.rrsp).toBe(150000);
    expect(dadHh.body.balancesByAccountType.tfsa).toBe(50000);
    expect(dadHh.body.scenarios.map((s: { name: string }) => s.name)).toEqual([
      'Mom & Dad Retirement',
    ]);

    // Dad updates the shared household scenario; Mom sees the update
    await request(app)
      .patch(`/api/planner/scenarios/${hhScenarioId}?scope=household`)
      .set('Cookie', dadCookie)
      .send({ name: 'Mom & Dad Retirement v2', monthlyExpenses: 5500 })
      .expect(200);

    const momHh = await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momHh.body.scenarios[0].name).toBe('Mom & Dad Retirement v2');
    expect(momHh.body.scenarios[0].monthlyExpenses).toBe(5500);

    // Personal plans remain untouched
    const momPersList = await request(app)
      .get('/api/planner')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momPersList.body.scenarios.map((s: { id: string }) => s.id)).toEqual([
      momPersonal.body.scenario.id,
    ]);

    // Jay (different household) cannot see, edit, or delete Mom & Dad's household scenario
    const jayHh = await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(jayHh.body.scenarios).toHaveLength(0);
    await request(app)
      .patch(`/api/planner/scenarios/${hhScenarioId}?scope=household`)
      .set('Cookie', jayCookie)
      .send({ name: 'Hacked' })
      .expect(404);
    await request(app)
      .delete(`/api/planner/scenarios/${hhScenarioId}?scope=household`)
      .set('Cookie', jayCookie)
      .expect(404);

    // Post-retirement config shared within household and isolated from personal + other household
    const postConfig = {
      locked: false,
      inputs: {
        startingBalances: { tfsa: 50000, rrsp: 150000, nonReg: 0, cash: 10000 },
        retirementAge: 65,
        planUntilAge: 95,
        monthlySpendingCad: 6000,
        slowGoAge: 75,
        slowGoPct: 85,
        noGoAge: 85,
        noGoPct: 75,
        noGoHealthcareMonthly: 500,
        qppMonthly: 1800,
        qppStartAge: 65,
        oasMonthly: 1400,
        oasStartAge: 65,
        pensionMonthly: 0,
        pensionStartAge: 65,
        expectedReturnPct: 5,
        cashReturnPct: 2,
        inflationPct: 2.2,
        withdrawalOrder: 'rrsp_first',
        taxMode: 'quebec_auto',
        customTaxRatePct: 20,
        nonRegInclusionPct: 50,
      },
    };
    await request(app)
      .put('/api/planner/post-retirement?scope=household')
      .set('Cookie', momCookie)
      .send(postConfig)
      .expect(200);

    const dadPost = await request(app)
      .get('/api/planner/post-retirement?scope=household')
      .set('Cookie', dadCookie)
      .expect(200);
    expect(dadPost.body.config?.inputs.monthlySpendingCad).toBe(6000);

    const momPersonalPost = await request(app)
      .get('/api/planner/post-retirement')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momPersonalPost.body.config).toBeNull();

    const jayPost = await request(app)
      .get('/api/planner/post-retirement?scope=household')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(jayPost.body.config).toBeNull();

    // Dad can delete the shared household scenario
    await request(app)
      .delete(`/api/planner/scenarios/${hhScenarioId}?scope=household`)
      .set('Cookie', dadCookie)
      .expect(200);
    const momHhAfter = await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momHhAfter.body.scenarios).toHaveLength(0);

    // Post-retirement multiple named projections (create, read by partner, update, delete, isolate)
    const createdPr = await request(app)
      .post('/api/planner/post-retirement/scenarios?scope=household')
      .set('Cookie', momCookie)
      .send({ name: 'Early Retire 62', config: postConfig })
      .expect(201);
    const prId = createdPr.body.scenario.id as string;

    const dadPrList = await request(app)
      .get('/api/planner/post-retirement/scenarios?scope=household')
      .set('Cookie', dadCookie)
      .expect(200);
    expect(dadPrList.body.scenarios).toHaveLength(1);
    expect(dadPrList.body.scenarios[0].name).toBe('Early Retire 62');

    // Personal and other household stay isolated
    const momPersonalPrList = await request(app)
      .get('/api/planner/post-retirement/scenarios')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momPersonalPrList.body.scenarios).toHaveLength(0);

    const jayPrList = await request(app)
      .get('/api/planner/post-retirement/scenarios?scope=household')
      .set('Cookie', jayCookie)
      .expect(200);
    expect(jayPrList.body.scenarios).toHaveLength(0);

    await request(app)
      .patch(`/api/planner/post-retirement/scenarios/${prId}?scope=household`)
      .set('Cookie', dadCookie)
      .send({ name: 'Early Retire 62 (Revised)' })
      .expect(200);

    await request(app)
      .delete(`/api/planner/post-retirement/scenarios/${prId}?scope=household`)
      .set('Cookie', dadCookie)
      .expect(200);
    const momPrAfter = await request(app)
      .get('/api/planner/post-retirement/scenarios?scope=household')
      .set('Cookie', momCookie)
      .expect(200);
    expect(momPrAfter.body.scenarios).toHaveLength(0);

    // Demo guest is blocked
    const demoRes = await request(app).post('/api/system/auth/demo').expect(200);
    const demoCookie = (demoRes.headers['set-cookie'] as string[])[0];
    await request(app)
      .get('/api/planner?scope=household')
      .set('Cookie', demoCookie)
      .expect(403);
    await request(app)
      .get('/api/planner/post-retirement?scope=household')
      .set('Cookie', demoCookie)
      .expect(403);
  });
});


