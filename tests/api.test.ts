import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../server/src/db/connection.js';
import { createApp } from '../server/src/app.js';
import { decryptSecret, encryptSecret } from '../server/src/security/vault.js';
import {
  applyRulesToWorkspace,
  detectTransferPairs,
  matchCategorizationRule,
} from '../server/src/services/categorizer.js';
import type {
  AccountsListResponse,
  ApplyRulesResponse,
  AutoDetectRecurringResponse,
  BackupImportResponse,
  BudgetOverviewResponse,
  BulkCategorizeResponse,
  DashboardResponse,
  DemoResetResponse,
  InvestmentsOverviewResponse,
  PinActionResponse,
  PlannerDefaultsResponse,
  RebalanceCalculateResponse,
  RegisteredRoomsResponse,
  SystemStatusResponse,
  TransactionsListResponse,
} from '../shared/src/types/api.js';
import type { BackupPayload, CategorizationRule } from '../shared/src/types/finance.js';

describe('Meridian Backend API & Services', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      db.close();
    } catch {
      // Ignore already closed DB
    }
  });

  describe('Workspace isolation, preferences, and demo reset', () => {
    it('serves seeded demo metrics and isolates live workspace mutations', async () => {
      const statusRes = await request(app).get('/api/system/status').expect(200);
      const status = statusRes.body as SystemStatusResponse;
      expect(status.activeWorkspace).toBe('demo');
      expect(status.theme).toBe('light');
      expect(status.privacyBlur).toBe(false);
      expect(status.pinEnabled).toBe(false);
      expect(status.pinLocked).toBe(false);
      expect(status.fxRate).toBeCloseTo(1.385, 3);

      const dashDemoRes = await request(app).get('/api/dashboard').expect(200);
      const dashDemo = dashDemoRes.body as DashboardResponse;
      expect(dashDemo.workspace).toBe('demo');
      expect(dashDemo.liquidCashCad).toBeCloseTo(30920, 2);
      expect(dashDemo.totalInvestmentsCad).toBeCloseTo(122715.58, 2);
      expect(dashDemo.totalAssetsCad).toBeCloseTo(153635.58, 2);
      expect(dashDemo.totalLiabilitiesCad).toBeCloseTo(12840, 2);
      expect(dashDemo.netWorthCad).toBeCloseTo(140795.58, 2);
      expect(dashDemo.accountsSummary).toHaveLength(9);
      expect(dashDemo.recentTransactions).toHaveLength(10);
      expect(dashDemo.netWorthHistory.length).toBeGreaterThan(20);
      expect(dashDemo.registeredRooms).toHaveLength(3);
      expect(dashDemo.connectionsHealth.total).toBe(2);

      // Switch to live workspace
      const switchRes = await request(app)
        .post('/api/system/workspace')
        .send({ workspace: 'live' })
        .expect(200);
      expect((switchRes.body as SystemStatusResponse).activeWorkspace).toBe('live');

      const dashLiveRes = await request(app).get('/api/dashboard').expect(200);
      const dashLive = dashLiveRes.body as DashboardResponse;
      expect(dashLive.workspace).toBe('live');
      expect(dashLive.netWorthCad).toBe(0);
      expect(dashLive.accountsSummary).toHaveLength(0);
      expect(dashLive.recentTransactions).toHaveLength(0);
      expect(dashLive.registeredRooms).toHaveLength(3);

      // Add an account in live and confirm demo stays isolated
      await request(app)
        .post('/api/accounts')
        .send({
          institution: 'National Bank of Canada',
          name: 'Live Chequing',
          accountClass: 'banking',
          subtype: 'chequing',
          currency: 'CAD',
          balance: 5000,
        })
        .expect(201);

      const liveAfterRes = await request(app).get('/api/dashboard').expect(200);
      expect((liveAfterRes.body as DashboardResponse).netWorthCad).toBe(5000);

      // ?workspace=demo override inspects demo without switching active_workspace
      const demoOverrideRes = await request(app).get('/api/dashboard?workspace=demo').expect(200);
      expect((demoOverrideRes.body as DashboardResponse).netWorthCad).toBeCloseTo(140795.58, 2);

      // Mutate demo and reset it — live account must remain untouched
      await request(app)
        .post('/api/accounts?workspace=demo')
        .send({
          institution: 'Tangerine',
          name: 'Temp Demo Savings',
          accountClass: 'banking',
          subtype: 'savings',
          currency: 'CAD',
          balance: 9999,
        })
        .expect(201);

      const demoMutated = (await request(app).get('/api/dashboard?workspace=demo').expect(200))
        .body as DashboardResponse;
      expect(demoMutated.accountsSummary).toHaveLength(10);

      const resetRes = await request(app).post('/api/system/demo/reset').expect(200);
      const resetBody = resetRes.body as DemoResetResponse;
      expect(resetBody.ok).toBe(true);
      expect(resetBody.counts.accounts).toBe(9);
      expect(resetBody.counts.holdings).toBe(7);

      const liveStillIntact = (await request(app).get('/api/accounts').expect(200))
        .body as AccountsListResponse;
      expect(liveStillIntact.accounts).toHaveLength(1);
      expect(liveStillIntact.accounts[0].name).toBe('Live Chequing');

      // Preferences update
      const prefRes = await request(app)
        .patch('/api/system/preferences')
        .send({ theme: 'dark', privacyBlur: true, fxOverride: 1.4 })
        .expect(200);
      const prefs = prefRes.body as SystemStatusResponse;
      expect(prefs.theme).toBe('dark');
      expect(prefs.privacyBlur).toBe(true);
      expect(prefs.fxOverride).toBe(1.4);
      expect(prefs.fxRate).toBe(1.4);
    });
  });

  describe('PIN authentication middleware & session cookie flow', () => {
    it('locks /api/* endpoints except exempt routes and unlocks with HMAC cookie', async () => {
      const setRes = await request(app)
        .post('/api/system/pin/set')
        .send({ pin: '2580' })
        .expect(200);
      expect((setRes.body as PinActionResponse).ok).toBe(true);
      expect((setRes.body as PinActionResponse).status.pinEnabled).toBe(true);

      // Unauthenticated request gets 401 PIN_LOCKED
      const lockedAcc = await request(app).get('/api/accounts').expect(401);
      expect(lockedAcc.body).toEqual({ error: 'PIN_LOCKED' });

      // Exempt routes still respond 200
      await request(app).get('/api/health').expect(200);
      const lockedStatus = (await request(app).get('/api/system/status').expect(200))
        .body as SystemStatusResponse;
      expect(lockedStatus.pinEnabled).toBe(true);
      expect(lockedStatus.pinLocked).toBe(true);

      // Wrong PIN rejected
      await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: '0000' })
        .expect(401);

      // Correct PIN returns valid Set-Cookie
      const unlockRes = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: '2580' })
        .expect(200);
      const unlockBody = unlockRes.body as PinActionResponse;
      expect(unlockBody.ok).toBe(true);
      expect(unlockBody.status.pinLocked).toBe(false);

      const setCookies = unlockRes.headers['set-cookie'];
      expect(Array.isArray(setCookies)).toBe(true);
      const sessionCookie = (setCookies as string[])[0];
      expect(sessionCookie).toContain('meridian_session=');
      expect(sessionCookie).toContain('HttpOnly');

      // Cookie grants access
      await request(app).get('/api/accounts').set('Cookie', sessionCookie).expect(200);

      // Tampered cookie rejected
      await request(app)
        .get('/api/accounts')
        .set('Cookie', 'meridian_session=m1.tampered.sig')
        .expect(401);

      // Disable PIN
      const disableRes = await request(app)
        .post('/api/system/pin/disable')
        .set('Cookie', sessionCookie)
        .send({ pin: '2580' })
        .expect(200);
      expect((disableRes.body as PinActionResponse).status.pinEnabled).toBe(false);

      // Now open again without cookie
      await request(app).get('/api/accounts').expect(200);
    });
  });

  describe('Accounts & Registered Room CRUD', () => {
    beforeEach(async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
    });

    it('creates, updates, deletes accounts and upserts registered contribution rooms', async () => {
      const createdRes = await request(app)
        .post('/api/accounts')
        .send({
          institution: 'National Bank Direct Brokerage',
          name: 'NBDB TFSA',
          mask: '9912',
          accountClass: 'investment',
          subtype: 'tfsa',
          currency: 'CAD',
          balance: 1200,
        })
        .expect(201);

      const accountId = createdRes.body.account.id as string;
      expect(createdRes.body.account.cashBalanceCad).toBe(1200);

      const patchRes = await request(app)
        .patch(`/api/accounts/${accountId}`)
        .send({ balance: 2500.5, mask: '9913' })
        .expect(200);
      expect(patchRes.body.account.balance).toBe(2500.5);
      expect(patchRes.body.account.mask).toBe('9913');

      const roomsRes = await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear: 2026,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 10000,
          ytdContributions: 4250,
          ytdWithdrawals: 0,
          notes: 'Updated from CRA My Account',
        })
        .expect(200);
      const rooms = (roomsRes.body as RegisteredRoomsResponse).registeredRooms;
      const tfsa = rooms.find((r) => r.accountType === 'tfsa' && r.taxYear === 2026)!;
      expect(tfsa.totalRoom).toBe(17000);
      expect(tfsa.remainingRoom).toBe(12750);
      expect(tfsa.utilizationPct).toBe(25);

      await request(app).delete(`/api/accounts/${accountId}`).expect(200);
      await request(app).patch(`/api/accounts/${accountId}`).send({ balance: 10 }).expect(404);
    });
  });

  describe('Categorizer service, transactions filtering, bulk categorize, and rules', () => {
    it('matches rules by priority & type and pairs opposing cross-account transfers', async () => {
      const rules: CategorizationRule[] = [
        {
          id: 'r1',
          workspace: 'live',
          pattern: 'IGA',
          matchType: 'contains',
          category: 'Groceries',
          bucket: 'needs',
          merchantOverride: 'IGA',
          isTransfer: false,
          priority: 20,
          enabled: true,
          createdAt: '2026-12-01T00:00:00Z',
        },
        {
          id: 'r2',
          workspace: 'live',
          pattern: 'IGA EXTRA',
          matchType: 'starts_with',
          category: 'Organic Groceries',
          bucket: 'needs',
          merchantOverride: 'IGA Extra',
          isTransfer: false,
          priority: 5,
          enabled: true,
          createdAt: '2026-12-01T00:00:00Z',
        },
        {
          id: 'r3',
          workspace: 'live',
          pattern: '^SAQ\\s+#\\d+',
          matchType: 'regex',
          category: 'Entertainment',
          bucket: 'wants',
          merchantOverride: 'SAQ',
          isTransfer: false,
          priority: 10,
          enabled: true,
          createdAt: '2026-12-01T00:00:00Z',
        },
      ];

      expect(matchCategorizationRule(rules, 'IGA EXTRA RACHEL')?.category).toBe('Organic Groceries');
      expect(matchCategorizationRule(rules, 'SAQ #402 MONTREAL')?.category).toBe('Entertainment');
      expect(matchCategorizationRule(rules, 'UNKNOWN MERCHANT')).toBeNull();

      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const acc1 = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 4000,
          })
          .expect(201)
      ).body.account.id as string;

      const acc2 = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBDB',
            name: 'TFSA',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'CAD',
            balance: 1000,
          })
          .expect(201)
      ).body.account.id as string;

      // Create opposing transactions 2 days apart -> should pair via detectTransferPairs
      const outTx = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc1,
            date: '2026-12-05',
            description: 'INTERNAL MOVE OUT',
            merchant: 'Transfer Out',
            amount: -600,
            category: 'Uncategorized',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;

      const inTx = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc2,
            date: '2026-12-07',
            description: 'INTERNAL MOVE IN',
            merchant: 'Transfer In',
            amount: 600,
            category: 'Uncategorized',
            bucket: 'income',
          })
          .expect(201)
      ).body.transaction;

      // Also create an expense matching a custom rule
      const coffeeTx = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc1,
            date: '2026-12-08',
            description: 'CAFE OLYMPICO MILE END',
            merchant: 'Cafe Olympico',
            amount: -6.5,
            category: 'Uncategorized',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;

      const pairs = detectTransferPairs(db, 'live');
      expect(pairs).toBe(1);

      const pairedList = (
        await request(app).get('/api/transactions?includeTransfers=false').expect(200)
      ).body as TransactionsListResponse;
      expect(pairedList.totalCount).toBe(1);
      expect(pairedList.transactions[0].id).toBe(coffeeTx.id);
      expect(pairedList.totalOutflowCad).toBe(6.5);
      expect(pairedList.totalInflowCad).toBe(0);

      const allList = (await request(app).get('/api/transactions').expect(200))
        .body as TransactionsListResponse;
      expect(allList.totalCount).toBe(3);
      const updatedOut = allList.transactions.find((t) => t.id === outTx.id)!;
      const updatedIn = allList.transactions.find((t) => t.id === inTx.id)!;
      expect(updatedOut.isTransfer).toBe(true);
      expect(updatedOut.bucket).toBe('transfer');
      expect(updatedOut.transferPairId).toBe(inTx.id);
      expect(updatedIn.transferPairId).toBe(outTx.id);

      // Add custom rule and apply
      const ruleRes = await request(app)
        .post('/api/transactions/rules')
        .send({
          pattern: '^CAFE OLYMPICO',
          matchType: 'regex',
          category: 'Dining & Coffee',
          bucket: 'wants',
          merchantOverride: 'Café Olympico',
          priority: 1,
        })
        .expect(201);
      const ruleId = ruleRes.body.rule.id as string;

      const applyRes = await request(app).post('/api/transactions/rules/apply').expect(200);
      expect((applyRes.body as ApplyRulesResponse).updatedCount).toBeGreaterThanOrEqual(1);

      const afterApply = (
        await request(app).get('/api/transactions?search=Olympico').expect(200)
      ).body as TransactionsListResponse;
      expect(afterApply.transactions[0].category).toBe('Dining & Coffee');
      expect(afterApply.transactions[0].merchant).toBe('Café Olympico');

      // Bulk categorize
      const bulkRes = await request(app)
        .post('/api/transactions/bulk-categorize')
        .send({
          ids: [coffeeTx.id],
          category: 'Entertainment',
          bucket: 'wants',
        })
        .expect(200);
      expect((bulkRes.body as BulkCategorizeResponse).updatedCount).toBe(1);

      // Delete rule
      await request(app).delete(`/api/transactions/rules/${ruleId}`).expect(200);

      // Direct applyRulesToWorkspace smoke check
      expect(applyRulesToWorkspace(db, 'live')).toBe(0);
    });

    it('filters demo transactions accurately by search, category, bucket, and date range', async () => {
      const res = await request(app)
        .get('/api/transactions?category=Groceries&from=2026-11-01&to=2026-11-30&includeTransfers=false')
        .expect(200);
      const body = res.body as TransactionsListResponse;
      expect(body.totalCount).toBeGreaterThanOrEqual(4);
      expect(body.transactions.every((t) => t.category === 'Groceries' && !t.isTransfer)).toBe(true);
      expect(body.totalOutflowCad).toBeGreaterThan(400);
    });
  });

  describe('Budget, Salary, Recurring, and Savings Goals CRUD', () => {
    it('computes demo budget overview and supports full live CRUD + recurring auto-detect', async () => {
      const demoBudget = (await request(app).get('/api/budget?month=2026-11').expect(200))
        .body as BudgetOverviewResponse;
      expect(demoBudget.month).toBe('2026-11');
      expect(demoBudget.salaryProfile?.province).toBe('QC');
      expect(demoBudget.monthlyNetIncomeCad).toBeCloseTo(4892.68, 2);
      expect(demoBudget.categories.length).toBeGreaterThanOrEqual(11);
      expect(demoBudget.recurringItems.length).toBe(8);
      expect(demoBudget.savingsGoals.length).toBe(3);

      // Switch to live
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const salaryRes = await request(app)
        .put('/api/budget/salary')
        .send({
          name: 'Quebec Tech Salary',
          payFrequency: 'biweekly',
          grossPerPay: 4000,
          netPerPay: 2650,
          deductions: [
            { id: 'd1', label: 'Fed + QC Tax', amount: 1100, kind: 'tax' },
            { id: 'd2', label: 'QPP + EI + QPIP', amount: 250, kind: 'statutory' },
            {
              id: 'd3',
              label: 'RRSP Match',
              amount: 160,
              kind: 'retirement_match',
              isEmployerMatch: true,
            },
          ],
          province: 'QC',
        })
        .expect(200);
      expect(salaryRes.body.salaryProfile.employerMatchPerPay).toBe(160);

      // Category CRUD
      const catRes = await request(app)
        .post('/api/budget/categories')
        .send({
          name: 'Pet Care',
          bucket: 'needs',
          monthlyLimit: 180,
          color: '#0f766e',
        })
        .expect(201);
      const catId = catRes.body.category.id as string;
      await request(app)
        .patch(`/api/budget/categories/${catId}`)
        .send({ monthlyLimit: 220 })
        .expect(200);

      // Recurring CRUD + Auto-detect
      const accId = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Live Mastercard',
            accountClass: 'credit',
            subtype: 'credit_card',
            currency: 'CAD',
            balance: -250,
          })
          .expect(201)
      ).body.account.id as string;

      await request(app)
        .post('/api/transactions')
        .send({
          accountId: accId,
          date: '2026-10-15',
          description: 'VIDEOTRON HELIX INTERNET',
          merchant: 'Videotron',
          amount: -89.5,
          category: 'Utilities',
          bucket: 'needs',
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: accId,
          date: '2026-11-15',
          description: 'VIDEOTRON HELIX INTERNET',
          merchant: 'Videotron',
          amount: -89.5,
          category: 'Utilities',
          bucket: 'needs',
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: accId,
          date: '2026-12-15',
          description: 'VIDEOTRON HELIX INTERNET',
          merchant: 'Videotron',
          amount: -89.5,
          category: 'Utilities',
          bucket: 'needs',
        })
        .expect(201);

      const detect1 = (
        await request(app).post('/api/budget/recurring/auto-detect').expect(200)
      ).body as AutoDetectRecurringResponse;
      expect(detect1.addedCount).toBe(1);
      expect(detect1.detected[0].merchant).toBe('Videotron');

      // Second auto-detect is idempotent
      const detect2 = (
        await request(app).post('/api/budget/recurring/auto-detect').expect(200)
      ).body as AutoDetectRecurringResponse;
      expect(detect2.addedCount).toBe(0);

      const manualRec = await request(app)
        .post('/api/budget/recurring')
        .send({
          name: 'Gym Membership',
          merchant: 'Éconofitness',
          amount: 24.99,
          cadence: 'biweekly',
          category: 'Healthcare',
          bucket: 'needs',
          nextDueDate: '2026-12-20',
          accountId: accId,
        })
        .expect(201);
      const recId = manualRec.body.item.id as string;
      await request(app).patch(`/api/budget/recurring/${recId}`).send({ amount: 26.5 }).expect(200);

      // Goal CRUD
      const goalRes = await request(app)
        .post('/api/budget/goals')
        .send({
          name: 'House Down Payment',
          targetAmount: 50000,
          currentAmount: 12000,
          monthlyContribution: 900,
          targetDate: '2028-06-01',
          linkedAccountId: accId,
        })
        .expect(201);
      const goalId = goalRes.body.goal.id as string;
      await request(app).patch(`/api/budget/goals/${goalId}`).send({ currentAmount: 13500 }).expect(200);

      const liveBudget = (await request(app).get('/api/budget').expect(200))
        .body as BudgetOverviewResponse;
      expect(liveBudget.monthlyGrossCad).toBeCloseTo((4000 * 26) / 12, 2);
      expect(liveBudget.recurringItems).toHaveLength(2);
      expect(liveBudget.savingsGoals).toHaveLength(1);

      await request(app).delete(`/api/budget/goals/${goalId}`).expect(200);
      await request(app).delete(`/api/budget/recurring/${recId}`).expect(200);
      await request(app).delete(`/api/budget/categories/${catId}`).expect(200);
    });
  });

  describe('Investments, Rebalance Calculator, and Quote Refresh', () => {
    it('computes demo portfolio overview, rebalance plans, target weight updates, and holding CRUD', async () => {
      const overview = (await request(app).get('/api/investments?range=1Y').expect(200))
        .body as InvestmentsOverviewResponse;

      expect(overview.totalPortfolioCad).toBeCloseTo(122715.58, 2);
      expect(overview.totalCashCad).toBeCloseTo(4242.7, 2);
      expect(overview.totalMarketValueCad).toBeCloseTo(118472.88, 2);
      expect(overview.holdings).toHaveLength(7);
      expect(overview.performanceSeries.length).toBeGreaterThan(20);
      expect(overview.allocationByAssetClass.length).toBeGreaterThan(0);

      // Buy-only rebalance
      const buyOnly = (
        await request(app)
          .post('/api/investments/rebalance/calculate')
          .send({ contributionCad: 2000, allowSells: false })
          .expect(200)
      ).body as RebalanceCalculateResponse;
      expect(buyOnly.suggestions.every((s) => s.action !== 'sell')).toBe(true);
      const totalBuyCad = buyOnly.suggestions.reduce((sum, s) => sum + s.amountCad, 0);
      expect(totalBuyCad).toBeCloseTo(2000, 1);

      // Full rebalance with sells allowed
      const fullRebalance = (
        await request(app)
          .post('/api/investments/rebalance/calculate')
          .send({ contributionCad: 0, allowSells: true })
          .expect(200)
      ).body as RebalanceCalculateResponse;
      expect(fullRebalance.suggestions.some((s) => s.action === 'sell')).toBe(true);

      // Update target weights
      const weightRes = await request(app)
        .put('/api/investments/target-weights')
        .send({ weights: [{ symbol: 'XEQT.TO', targetWeight: 35 }] })
        .expect(200);
      expect(weightRes.body.updated).toBe(1);

      // Refresh quotes gracefully with offline fetch mock
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new Error('Network disabled in test')),
      );
      const refreshRes = await request(app).post('/api/investments/refresh-quotes').expect(200);
      expect(refreshRes.body.fxRate).toBeCloseTo(1.385, 3);
      expect(refreshRes.body.updatedQuotes.length).toBeGreaterThanOrEqual(7);

      // Holding CRUD in live
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
      const invAccId = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBDB',
            name: 'Live TFSA',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'CAD',
            balance: 500,
          })
          .expect(201)
      ).body.account.id as string;

      const holdRes = await request(app)
        .post('/api/investments/holdings')
        .send({
          accountId: invAccId,
          symbol: 'xeqt.to',
          name: 'iShares Core Equity ETF Portfolio',
          quantity: 100,
          avgCost: 31.5,
          currency: 'CAD',
          assetClass: 'equity',
          sector: 'Broad Market ETF',
          geography: 'Global',
          targetWeight: 100,
          annualDividendPerShare: 0.68,
        })
        .expect(201);
      const holdId = holdRes.body.holding.id as string;
      expect(holdRes.body.holding.symbol).toBe('XEQT.TO');

      await request(app)
        .patch(`/api/investments/holdings/${holdId}`)
        .send({ quantity: 120 })
        .expect(200);
      await request(app).delete(`/api/investments/holdings/${holdId}`).expect(200);
    });
  });

  describe('Planner defaults & scenarios CRUD', () => {
    it('auto-seeds defaults from workspace accounts and supports scenario CRUD', async () => {
      const demoPlanner = (await request(app).get('/api/planner').expect(200))
        .body as PlannerDefaultsResponse;
      expect(demoPlanner.activeWorkspace).toBe('demo');
      expect(demoPlanner.currentNetWorth).toBeCloseTo(140795.58, 2);
      expect(demoPlanner.currentInvested).toBeCloseTo(122715.58, 2);
      expect(demoPlanner.currentDebt).toBeCloseTo(12840, 2);
      expect(demoPlanner.weightedDebtApr).toBeCloseTo(7.47, 2);
      expect(demoPlanner.monthlyDebtPayment).toBe(435);
      expect(demoPlanner.scenarios).toHaveLength(3);

      // Create, patch, delete scenario in live
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
      const createRes = await request(app)
        .post('/api/planner/scenarios')
        .send({
          name: 'Montreal Condo Goal',
          description: 'Save aggressively for 5 years',
          monthlyIncome: 5200,
          monthlyExpenses: 3100,
          monthlyContribution: 1500,
          currentNetWorth: 25000,
          currentInvested: 20000,
          currentDebt: 0,
          debtApr: 0,
          monthlyDebtPayment: 0,
          expectedReturnPct: 6.5,
          inflationPct: 2.1,
          horizonYears: 15,
          extraMonthlySavings: 200,
          extraDebtPayment: 0,
          tfsaAnnualContribution: 7000,
          rrspAnnualContribution: 6000,
          fhsaAnnualContribution: 8000,
          retirementAge: 58,
          currentAge: 30,
        })
        .expect(201);
      const scenId = createRes.body.scenario.id as string;

      const patchRes = await request(app)
        .patch(`/api/planner/scenarios/${scenId}`)
        .send({ horizonYears: 20, extraMonthlySavings: 400 })
        .expect(200);
      expect(patchRes.body.scenario.horizonYears).toBe(20);
      expect(patchRes.body.scenario.extraMonthlySavings).toBe(400);

      await request(app).delete(`/api/planner/scenarios/${scenId}`).expect(200);
    });
  });

  describe('AES-256-GCM vault & Backup Export/Import round-trip', () => {
    it('encrypts/decrypts secrets with AES-256-GCM and imports demo backup into live safely', async () => {
      const secretObj = { clientId: 'test-id', secret: 'super-secret-value' };
      const ciphertext = encryptSecret(secretObj);
      expect(ciphertext).toMatch(/^v1:/);
      expect(ciphertext).not.toContain('super-secret-value');
      expect(decryptSecret<typeof secretObj>(ciphertext)).toEqual(secretObj);

      // Tampering fails authentication tag
      const parts = ciphertext.split(':');
      parts[3] = Buffer.from('tampered-payload').toString('base64');
      expect(() => decryptSecret(parts.join(':'))).toThrow();

      // Export demo backup
      const exportRes = await request(app)
        .get('/api/system/backup/export?workspace=demo')
        .expect(200);
      const payload = exportRes.body as BackupPayload;
      expect(payload.version).toBe(1);
      expect(payload.workspace).toBe('demo');
      expect(payload.accounts).toHaveLength(9);
      expect(payload.holdings).toHaveLength(7);
      expect(payload.transactions.length).toBeGreaterThan(300);

      // Import into live workspace (remaps IDs cleanly without colliding with demo)
      const importRes = await request(app)
        .post('/api/system/backup/import')
        .send({
          payload,
          targetWorkspace: 'live',
          mode: 'replace',
        })
        .expect(200);
      const imported = importRes.body as BackupImportResponse;
      expect(imported.ok).toBe(true);
      expect(imported.workspace).toBe('live');
      expect(imported.imported.accounts).toBe(9);
      expect(imported.imported.holdings).toBe(7);

      const liveDash = (await request(app).get('/api/dashboard?workspace=live').expect(200))
        .body as DashboardResponse;
      expect(liveDash.netWorthCad).toBeCloseTo(140795.58, 2);

      // Demo still untouched
      const demoDash = (await request(app).get('/api/dashboard?workspace=demo').expect(200))
        .body as DashboardResponse;
      expect(demoDash.netWorthCad).toBeCloseTo(140795.58, 2);

      // In-memory DB refuses raw SQLite binary export
      await request(app).get('/api/system/backup/sqlite').expect(400);
    });

    it('exports raw SQLite binary when running on a file-backed database', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-sqlite-test-'));
      const fileDbPath = path.join(tempDir, 'test.sqlite');
      const fileDb = openDatabase(fileDbPath);
      try {
        const fileApp = createApp(fileDb);
        const res = await request(fileApp)
          .get('/api/system/backup/sqlite')
          .buffer(true)
          .parse((resObj, cb) => {
            const chunks: Buffer[] = [];
            resObj.on('data', (chunk: Buffer) => chunks.push(chunk));
            resObj.on('end', () => cb(null, Buffer.concat(chunks)));
          })
          .expect(200);

        const buf = res.body as Buffer;
        expect(buf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');
      } finally {
        fileDb.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('Edge cases & cross-router integration', () => {
    it('supports taxYear filtering, hidden account exclusion, PIN rotation, invalid regex rejection, investment ranges, backup merge, and connections mount', async () => {
      // taxYear filter on registered-rooms
      const rooms2026 = (
        await request(app).get('/api/accounts/registered-rooms?taxYear=2026').expect(200)
      ).body as RegisteredRoomsResponse;
      expect(rooms2026.registeredRooms).toHaveLength(3);

      const rooms2025 = (
        await request(app).get('/api/accounts/registered-rooms?taxYear=2025').expect(200)
      ).body as RegisteredRoomsResponse;
      expect(rooms2025.registeredRooms).toHaveLength(0);

      // Hidden account shows in /api/accounts but excluded from /api/dashboard totals
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
      await request(app)
        .post('/api/accounts')
        .send({
          institution: 'NBC',
          name: 'Hidden Vault Account',
          accountClass: 'banking',
          subtype: 'savings',
          currency: 'CAD',
          balance: 75000,
          isHidden: true,
        })
        .expect(201);

      const accList = (await request(app).get('/api/accounts').expect(200))
        .body as AccountsListResponse;
      expect(accList.accounts).toHaveLength(1);
      expect(accList.accounts[0].isHidden).toBe(true);

      const dashHidden = (await request(app).get('/api/dashboard').expect(200))
        .body as DashboardResponse;
      expect(dashHidden.netWorthCad).toBe(0);
      expect(dashHidden.accountsSummary).toHaveLength(0);

      // All investment time ranges work on demo workspace
      for (const range of ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'] as const) {
        const inv = (
          await request(app).get(`/api/investments?workspace=demo&range=${range}`).expect(200)
        ).body as InvestmentsOverviewResponse;
        expect(inv.range).toBe(range);
        expect(inv.performanceSeries.length).toBeGreaterThan(0);
      }

      // Invalid regex rule rejected with 400
      await request(app)
        .post('/api/transactions/rules')
        .send({
          pattern: '[unclosed',
          matchType: 'regex',
          category: 'Other',
          bucket: 'wants',
        })
        .expect(400);

      // Unmatched API route returns JSON 404
      const notFound = await request(app).get('/api/does-not-exist').expect(404);
      expect(notFound.body.error).toBe('NOT_FOUND');

      // Mounted /api/connections works and obeys PIN lock
      const connRes = await request(app).get('/api/connections?workspace=demo').expect(200);
      expect(connRes.body.connections).toHaveLength(2);
      expect(connRes.body.credentials.vaultKeyPresent).toBe(true);

      // PIN rotation requires currentPin
      const set1 = await request(app).post('/api/system/pin/set').send({ pin: '1111' }).expect(200);
      const cookie1 = (set1.headers['set-cookie'] as string[])[0];

      await request(app).get('/api/connections').expect(401);
      await request(app)
        .post('/api/system/pin/set')
        .set('Cookie', cookie1)
        .send({ pin: '2222', currentPin: 'wrong' })
        .expect(401);
      const set2 = await request(app)
        .post('/api/system/pin/set')
        .set('Cookie', cookie1)
        .send({ pin: '2222', currentPin: '1111' })
        .expect(200);
      const cookie2 = (set2.headers['set-cookie'] as string[])[0];

      await request(app).post('/api/system/pin/disable').set('Cookie', cookie2).send({ pin: '2222' }).expect(200);

      // Backup merge mode preserves existing live accounts while merging demo export
      const demoExport = (await request(app).get('/api/system/backup/export?workspace=demo').expect(200))
        .body as BackupPayload;
      await request(app)
        .post('/api/system/backup/import')
        .send({ payload: demoExport, targetWorkspace: 'live', mode: 'merge' })
        .expect(200);

      const liveAfterMerge = (await request(app).get('/api/accounts?workspace=live').expect(200))
        .body as AccountsListResponse;
      expect(liveAfterMerge.accounts).toHaveLength(10);
    });
  });

  describe('Transaction audit tags', () => {
    it('supports setting, updating, filtering, bulk-auditing, and summarizing audit tags', async () => {
      await request(app)
        .patch('/api/system/preferences')
        .send({ activeWorkspace: 'live' })
        .expect(200);

      const acc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 1000,
          })
          .expect(201)
      ).body.account;

      const tx1 = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc.id,
            date: '2026-12-10',
            description: 'Google One',
            merchant: 'Google AI',
            amount: -31.03,
            bucket: 'wants',
            auditTag: 'remove',
          })
          .expect(201)
      ).body.transaction;
      expect(tx1.auditTag).toBe('remove');

      const tx2 = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc.id,
            date: '2026-12-11',
            description: 'Coffee Shop',
            merchant: 'Cafe',
            amount: -12.5,
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;
      expect(tx2.auditTag).toBeNull();

      // Patch single transaction
      const patched = (
        await request(app)
          .patch(`/api/transactions/${tx2.id}`)
          .send({ auditTag: 'review' })
          .expect(200)
      ).body.transaction;
      expect(patched.auditTag).toBe('review');

      // Filter by auditTag
      const removeOnly = (
        await request(app)
          .get('/api/transactions?from=2026-12-01&to=2026-12-31&auditTag=remove')
          .expect(200)
      ).body as TransactionsListResponse;
      expect(removeOnly.transactions).toHaveLength(1);
      expect(removeOnly.transactions[0].id).toBe(tx1.id);
      expect(removeOnly.auditSummary?.removeCad).toBeCloseTo(31.03, 2);
      expect(removeOnly.auditSummary?.removeCount).toBe(1);
      expect(removeOnly.auditSummary?.reviewCad).toBeCloseTo(12.5, 2);
      expect(removeOnly.auditSummary?.reviewCount).toBe(1);

      // Budget overview auditSummary
      const budget = (await request(app).get('/api/budget?month=2026-12').expect(200))
        .body as BudgetOverviewResponse;
      expect(budget.auditSummary?.removeCad).toBeCloseTo(31.03, 2);
      expect(budget.auditSummary?.reviewCad).toBeCloseTo(12.5, 2);

      // Bulk audit to 'okay'
      const bulkRes = await request(app)
        .post('/api/transactions/bulk-audit')
        .send({ ids: [tx1.id, tx2.id], auditTag: 'okay' })
        .expect(200);
      expect(bulkRes.body.updatedCount).toBe(2);

      const untagged = (
        await request(app)
          .get('/api/transactions?from=2026-12-01&to=2026-12-31&auditTag=untagged')
          .expect(200)
      ).body as TransactionsListResponse;
      expect(untagged.transactions.some((t) => t.id === tx1.id || t.id === tx2.id)).toBe(false);
      expect(untagged.auditSummary?.okayCount).toBe(2);
      expect(untagged.auditSummary?.okayCad).toBeCloseTo(43.53, 2);
    });

    it('supports GET and PUT /api/investments/contribution-room with 2026 defaults and YTD deposit auto-sum', async () => {
      const initial = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as {
        taxYear: number;
        buckets: Array<{
          accountType: string;
          annualLimit: number;
          carryForwardRoom: number;
          ytdContributed: number;
          remainingRoom: number;
        }>;
      };

      const tfsa = initial.buckets.find((b) => b.accountType === 'tfsa');
      const fhsa = initial.buckets.find((b) => b.accountType === 'fhsa');
      const rrsp = initial.buckets.find((b) => b.accountType === 'rrsp');
      expect(tfsa?.annualLimit).toBe(7000);
      expect(fhsa?.annualLimit).toBe(8000);
      expect(rrsp?.annualLimit).toBe(0);
      const baselineTfsaYtd = tfsa?.ytdContributed ?? 0;

      // Seed a TFSA deposit in the current tax year inside the active workspace
      const statusRes = await request(app).get('/api/system/status').expect(200);
      const activeWorkspace = statusRes.body.activeWorkspace as string;
      const acctRes = await request(app)
        .post('/api/accounts')
        .send({
          institution: 'Test Broker',
          name: 'My TFSA',
          accountClass: 'investment',
          subtype: 'tfsa',
          currency: 'CAD',
          balance: 1500,
        })
        .expect(201);
      const acctId = acctRes.body.account.id as string;

      db.prepare(
        `INSERT INTO investment_activities
          (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, source, created_at)
         VALUES (?, ?, ?, ?, 'deposit', NULL, 'TFSA contribution', NULL, NULL, 1500, 'CAD', 0, 'manual', ?)`,
      ).run('act-tfsa-1', activeWorkspace, acctId, `${initial.taxYear}-02-15`, new Date().toISOString());

      const updated = (
        await request(app)
          .put('/api/investments/contribution-room')
          .send({
            taxYear: initial.taxYear,
            buckets: [
              { accountType: 'tfsa', annualLimit: 7000, carryForwardRoom: 5000 },
              { accountType: 'rrsp', annualLimit: 18000, carryForwardRoom: 2000 },
              { accountType: 'fhsa', annualLimit: 8000, carryForwardRoom: 0 },
            ],
          })
          .expect(200)
      ).body as {
        taxYear: number;
        buckets: Array<{
          accountType: string;
          totalRoom: number;
          ytdContributed: number;
          remainingRoom: number;
        }>;
      };

      const updatedTfsa = updated.buckets.find((b) => b.accountType === 'tfsa');
      expect(updatedTfsa?.totalRoom).toBe(12000);
      expect(updatedTfsa?.ytdContributed).toBeCloseTo(baselineTfsaYtd + 1500, 2);
      expect(updatedTfsa?.remainingRoom).toBeCloseTo(12000 - (baselineTfsaYtd + 1500), 2);

      const updatedRrsp = updated.buckets.find((b) => b.accountType === 'rrsp');
      expect(updatedRrsp?.totalRoom).toBe(20000);
      expect(updatedRrsp?.remainingRoom).toBeCloseTo(20000 - (rrsp?.ytdContributed ?? 0), 2);
    });
  });
});


