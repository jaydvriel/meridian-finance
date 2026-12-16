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
  AlertsResponse,
  ApplyRulesResponse,
  AutoDetectRecurringResponse,
  BackupImportResponse,
  BudgetOverviewResponse,
  BudgetSplitResponse,
  BulkCategorizeResponse,
  CanadianTaxSummaryResponse,
  ContributionRoomResponse,
  DashboardResponse,
  DemoResetResponse,
  HouseholdSummaryResponse,
  ImportConfirmResponse,
  ImportPreviewResponse,
  InvestmentsOverviewResponse,
  PinActionResponse,
  PlannerDefaultsResponse,
  PostRetirementConfigResponse,
  RebalanceCalculateResponse,
  RegisteredRoomsResponse,
  SystemStatusResponse,
  TransactionResponse,
  TransactionsListResponse,
} from '../shared/src/types/api.js';
import type {
  BackupPayload,
  CategorizationRule,
  PostRetirementConfig,
} from '../shared/src/types/finance.js';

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
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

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

  describe('Wave 3 360° Integration Coverage', () => {
    const torontoToday = (): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());

    it('unifies registered_rooms across accounts, investments, dashboard, planner, ytdMode, and fhsaEligible=false', async () => {
      // Demo workspace exposes seeded RRSP annualLimit = 16146 uniformly
      const demoRoomRes = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      expect(demoRoomRes.buckets.find((b) => b.accountType === 'rrsp')?.annualLimit).toBe(16146);

      // Switch to live
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const tfsaAcc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBDB',
            name: 'Live TFSA',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'CAD',
            balance: 1000,
          })
          .expect(201)
      ).body.account;

      const fhsaAcc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBDB',
            name: 'Live FHSA',
            accountClass: 'investment',
            subtype: 'fhsa',
            currency: 'CAD',
            balance: 5000,
          })
          .expect(201)
      ).body.account;

      const roomInit = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      const taxYear = roomInit.taxYear;

      db.prepare(
        `INSERT INTO investment_activities
          (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, source, created_at)
         VALUES (?, 'live', ?, ?, 'deposit', NULL, 'TFSA Auto Deposit', NULL, NULL, 1500, 'CAD', 0, 'manual', ?)`,
      ).run('uni-act-1', tfsaAcc.id, `${taxYear}-03-01`, new Date().toISOString());

      // PUT /api/accounts/registered-rooms reflects immediately in investments & dashboard
      await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 5000,
          ytdContributions: 0,
          ytdMode: 'auto',
        })
        .expect(200);

      const invAuto = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      const invTfsaAuto = invAuto.buckets.find((b) => b.accountType === 'tfsa')!;
      expect(invTfsaAuto.ytdMode).toBe('auto');
      expect(invTfsaAuto.autoYtdContributions).toBe(1500);
      expect(invTfsaAuto.ytdContributed).toBe(1500);
      expect(invTfsaAuto.remainingRoom).toBe(10500);
      expect(invTfsaAuto.accountIds).toContain(tfsaAcc.id);

      const dashAuto = (await request(app).get('/api/dashboard').expect(200))
        .body as DashboardResponse;
      const dashTfsaAuto = dashAuto.registeredRooms.find((r) => r.accountType === 'tfsa')!;
      expect(dashTfsaAuto.totalRoom).toBe(12000);
      expect(dashTfsaAuto.ytdContributions).toBe(1500);
      expect(dashTfsaAuto.remainingRoom).toBe(10500);

      // Switch ytdMode to 'manual'
      await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 5000,
          ytdContributions: 4200,
          ytdMode: 'manual',
        })
        .expect(200);

      const invManual = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      const invTfsaManual = invManual.buckets.find((b) => b.accountType === 'tfsa')!;
      expect(invTfsaManual.ytdMode).toBe('manual');
      expect(invTfsaManual.ytdContributed).toBe(4200);
      expect(invTfsaManual.autoYtdContributions).toBe(1500);
      expect(invTfsaManual.remainingRoom).toBe(7800);

      // Switch back to 'auto'
      await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 5000,
          ytdMode: 'auto',
        })
        .expect(200);

      const invBackAuto = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      expect(invBackAuto.buckets.find((b) => b.accountType === 'tfsa')?.ytdContributed).toBe(1500);

      // fhsaEligible = false hides FHSA everywhere
      const prefOff = (
        await request(app)
          .patch('/api/system/preferences')
          .send({ fhsaEligible: false })
          .expect(200)
      ).body as SystemStatusResponse;
      expect(prefOff.fhsaEligible).toBe(false);

      const roomsOff = (
        await request(app).get('/api/accounts/registered-rooms').expect(200)
      ).body as RegisteredRoomsResponse;
      expect(roomsOff.registeredRooms.some((r) => r.accountType === 'fhsa')).toBe(false);

      const invOff = (
        await request(app).get('/api/investments/contribution-room').expect(200)
      ).body as ContributionRoomResponse;
      expect(invOff.buckets.some((b) => b.accountType === 'fhsa')).toBe(false);

      const dashOff = (await request(app).get('/api/dashboard').expect(200))
        .body as DashboardResponse;
      expect(dashOff.registeredRooms.some((r) => r.accountType === 'fhsa')).toBe(false);
      expect(dashOff.accountsSummary.some((a) => a.id === fhsaAcc.id)).toBe(false);
      expect(dashOff.totalInvestmentsCad).toBe(1000);

      const plannerOff = (await request(app).get('/api/planner').expect(200))
        .body as PlannerDefaultsResponse;
      expect(plannerOff.registeredRooms.some((r) => r.accountType === 'fhsa')).toBe(false);
    });

    it('computes household net worth including investment holdings, ?month=, categoryId, and selfSpentCad', async () => {
      const regA = await request(app)
        .post('/api/system/auth/register')
        .send({ username: 'alice', displayName: 'Alice', password: 'alice-password-1' })
        .expect(201);
      const cookieA = (regA.headers['set-cookie'] as string[])[0];

      const regB = await request(app)
        .post('/api/system/auth/register')
        .send({ username: 'bob', displayName: 'Bob', password: 'bob-password-1' })
        .expect(201);
      const cookieB = (regB.headers['set-cookie'] as string[])[0];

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

      const accACheq = (
        await request(app)
          .post('/api/accounts')
          .set('Cookie', cookieA)
          .send({
            institution: 'NBC',
            name: 'Alice Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 2000,
          })
          .expect(201)
      ).body.account;

      const accATfsa = (
        await request(app)
          .post('/api/accounts')
          .set('Cookie', cookieA)
          .send({
            institution: 'NBDB',
            name: 'Alice TFSA',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'CAD',
            balance: 500,
          })
          .expect(201)
      ).body.account;

      // 10 shares of XEQT.TO @ seeded quote 34.80 = 348.00 CAD
      await request(app)
        .post('/api/investments/holdings')
        .set('Cookie', cookieA)
        .send({
          accountId: accATfsa.id,
          symbol: 'XEQT.TO',
          name: 'iShares Core Equity ETF Portfolio',
          quantity: 10,
          avgCost: 30,
          currency: 'CAD',
          assetClass: 'equity',
          sector: 'Broad Market ETF',
          geography: 'Global',
          targetWeight: 100,
        })
        .expect(201);

      const catA = (
        await request(app)
          .post('/api/budget/categories')
          .set('Cookie', cookieA)
          .send({ name: 'Household Food', bucket: 'needs', monthlyLimit: 600, color: '#10b981' })
          .expect(201)
      ).body.category;

      await request(app)
        .put(`/api/budget/categories/${catA.id}/limit`)
        .set('Cookie', cookieA)
        .send({ month: '2026-11', monthlyLimit: 750 })
        .expect(200);

      await request(app)
        .post('/api/transactions')
        .set('Cookie', cookieA)
        .send({
          accountId: accACheq.id,
          date: '2026-11-10',
          description: 'IGA NOVEMBER',
          merchant: 'IGA',
          amount: -180,
          category: 'Household Food',
          bucket: 'needs',
        })
        .expect(201);

      // Different month should not pollute ?month=2026-11
      await request(app)
        .post('/api/transactions')
        .set('Cookie', cookieA)
        .send({
          accountId: accACheq.id,
          date: '2026-12-03',
          description: 'IGA DECEMBER',
          merchant: 'IGA',
          amount: -90,
          category: 'Household Food',
          bucket: 'needs',
        })
        .expect(201);

      const accBSav = (
        await request(app)
          .post('/api/accounts')
          .set('Cookie', cookieB)
          .send({
            institution: 'TD',
            name: 'Bob Savings',
            accountClass: 'banking',
            subtype: 'savings',
            currency: 'CAD',
            balance: 1000,
          })
          .expect(201)
      ).body.account;

      await request(app)
        .post('/api/transactions')
        .set('Cookie', cookieB)
        .send({
          accountId: accBSav.id,
          date: '2026-11-12',
          description: 'METRO NOVEMBER',
          merchant: 'Metro',
          amount: -120,
          category: 'Household Food',
          bucket: 'needs',
        })
        .expect(201);

      const hh = (
        await request(app)
          .get('/api/system/household?month=2026-11')
          .set('Cookie', cookieA)
          .expect(200)
      ).body as HouseholdSummaryResponse;

      expect(hh.isOptedIn).toBe(true);
      expect(hh.month).toBe('2026-11');
      expect(hh.memberCount).toBe(2);
      const aliceMember = hh.members.find((m) => m.username === 'alice')!;
      expect(aliceMember.assetsCad).toBeCloseTo(2848, 2);
      expect(aliceMember.netWorthCad).toBeCloseTo(2848, 2);
      expect(hh.combined?.netWorthCad).toBeCloseTo(3848, 2);

      const hhFood = hh.categoryTotals.find((c) => c.name === 'Household Food')!;
      expect(hhFood.categoryId).toBe(catA.id);
      expect(hhFood.spentCad).toBe(300);
      expect(hhFood.selfSpentCad).toBe(180);
      expect(hhFood.budgetedCad).toBe(750);
    });

    it('emits all 8 alert categories with exact deep-link hrefs and triggeredAt', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
      const today = torontoToday();
      const currentMonth = today.slice(0, 7);
      const taxYear = Number(today.slice(0, 4));
      const nowIso = new Date().toISOString();

      const acc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Live Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 3000,
          })
          .expect(201)
      ).body.account;

      // 1. sync alert
      db.prepare(
        `INSERT INTO connections
          (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, last_error, created_at, updated_at)
         VALUES ('conn-alert-1', 'live', 'plaid', 'NBC Bank', 'ins_nbc', 'needs_reauth', 'enc', '2FA expired', ?, ?)`,
      ).run(nowIso, nowIso);

      // 2. budget alert
      const cat = (
        await request(app)
          .post('/api/budget/categories')
          .send({ name: 'AlertDining', bucket: 'wants', monthlyLimit: 100, color: '#ef4444' })
          .expect(201)
      ).body.category;
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'BISTRO',
          merchant: 'Bistro',
          amount: -115,
          category: 'AlertDining',
          bucket: 'wants',
        })
        .expect(201);

      // 3. bill alert
      const bill = (
        await request(app)
          .post('/api/budget/recurring')
          .send({
            name: 'Hydro Alert Bill',
            merchant: 'Hydro',
            amount: 95,
            isIncome: false,
            cadence: 'monthly',
            category: 'Utilities',
            bucket: 'needs',
            nextDueDate: today,
          })
          .expect(201)
      ).body.item;

      // 4. stock alert with triggeredAt
      const stockAlert = (
        await request(app)
          .post('/api/stocks/alerts')
          .send({ symbol: 'XEQT.TO', kind: 'above', threshold: 30 })
          .expect(201)
      ).body as { id: string };
      const triggeredAt = '2026-12-16T12:00:00.000Z';
      db.prepare(
        `UPDATE stock_alerts SET triggered_at = ?, triggered_detail = 'Above $30.00' WHERE id = ?`,
      ).run(triggeredAt, stockAlert.id);

      // 5. review alert (uncategorized)
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'UNMAPPED MERCHANT XYZ',
          amount: -22,
        })
        .expect(201);

      // 6. duplicates alert
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'DUP BAKERY',
          merchant: 'Dup Bakery',
          amount: -14.5,
          category: 'Groceries',
          bucket: 'needs',
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'DUP BAKERY',
          merchant: 'Dup Bakery',
          amount: -14.5,
          category: 'Groceries',
          bucket: 'needs',
        })
        .expect(201);

      // 7. over-contributed room alert
      await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 0,
          ytdContributions: 8200,
          ytdMode: 'manual',
        })
        .expect(200);

      // 8. disconnected backup drive alert
      const savedBackupDir = process.env.MERIDIAN_BACKUP_DIR;
      process.env.MERIDIAN_BACKUP_DIR = '/Volumes/MissingMeridianDriveForTest';
      try {
        const res = (await request(app).get('/api/system/alerts').expect(200))
          .body as AlertsResponse;

        const byCategory = new Map(res.alerts.map((a) => [a.category, a]));
        expect(byCategory.get('sync')?.href).toBe('/accounts?tab=sync&connectionId=conn-alert-1');
        expect(byCategory.get('budget')?.href).toBe(
          `/budget?tab=categories&month=${currentMonth}&categoryId=${encodeURIComponent(cat.id)}`,
        );
        expect(byCategory.get('bill')?.href).toBe(
          `/budget?tab=bills&billId=${encodeURIComponent(bill.id)}`,
        );
        expect(byCategory.get('stock')?.href).toBe('/stocks?symbol=XEQT.TO&tab=plan');
        expect(byCategory.get('stock')?.triggeredAt).toBe(triggeredAt);
        expect(byCategory.get('review')?.href).toBe('/transactions?review=1');
        expect(byCategory.get('duplicates')?.href).toBe('/transactions?duplicates=1');
        expect(byCategory.get('room')?.href).toBe('/investments?tab=contribution&accountType=tfsa');
        expect(byCategory.get('backup')?.href).toBe('/settings?section=drive');
      } finally {
        if (savedBackupDir === undefined) {
          delete process.env.MERIDIAN_BACKUP_DIR;
        } else {
          process.env.MERIDIAN_BACKUP_DIR = savedBackupDir;
        }
      }
    });

    it('keeps Dashboard and Budget in parity across monthly limit overrides, parent_id rollups, and custom split', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);
      const today = torontoToday();
      const currentMonth = today.slice(0, 7);

      const acc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 5000,
          })
          .expect(201)
      ).body.account;

      const foodCat = (
        await request(app)
          .post('/api/budget/categories')
          .send({ name: 'Food Parent', bucket: 'needs', monthlyLimit: 800, color: '#10b981' })
          .expect(201)
      ).body.category;

      await request(app)
        .post('/api/budget/categories')
        .send({
          name: 'Specialty Coffee',
          bucket: 'needs',
          parentId: foodCat.id,
          monthlyLimit: 150,
          color: '#059669',
        })
        .expect(201);

      await request(app)
        .post('/api/budget/categories')
        .send({ name: 'Fun Wants', bucket: 'wants', monthlyLimit: 400, color: '#f59e0b' })
        .expect(201);

      await request(app)
        .put(`/api/budget/categories/${foodCat.id}/limit`)
        .send({ month: currentMonth, monthlyLimit: 900 })
        .expect(200);

      // Invalid split rejected
      await request(app)
        .put('/api/budget/split')
        .send({ needs: 50, wants: 40, savings: 20 })
        .expect(400);

      // Valid custom split persisted
      const splitPut = (
        await request(app)
          .put('/api/budget/split')
          .send({ needs: 60, wants: 25, savings: 15 })
          .expect(200)
      ).body as BudgetSplitResponse;
      expect(splitPut.split).toEqual({ needs: 60, wants: 25, savings: 15 });

      const splitGet = (await request(app).get('/api/budget/split').expect(200))
        .body as BudgetSplitResponse;
      expect(splitGet.isDefault).toBe(false);
      expect(splitGet.split).toEqual({ needs: 60, wants: 25, savings: 15 });

      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'PAYROLL',
          merchant: 'Employer',
          amount: 5000,
          category: 'Payroll',
          bucket: 'income',
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'GROCERY RUN',
          merchant: 'IGA',
          amount: -950,
          category: 'Food Parent',
          bucket: 'needs',
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: today,
          description: 'ESPRESSO BEANS',
          merchant: 'Cafe',
          amount: -200,
          category: 'Specialty Coffee',
          bucket: 'needs',
        })
        .expect(201);

      const budget = (
        await request(app).get(`/api/budget?month=${currentMonth}`).expect(200)
      ).body as BudgetOverviewResponse;
      const dashboard = (await request(app).get('/api/dashboard').expect(200))
        .body as DashboardResponse;

      const foodStatus = budget.categories.find((c) => c.id === foodCat.id)!;
      expect(foodStatus.monthlyLimit).toBe(900);
      expect(foodStatus.spentCad).toBe(1150); // 950 + 200 child rollup
      expect(foodStatus.hasLimitOverride).toBe(true);

      // Total budgeted = 900 + 400 = 1300 (child 150 not double-counted)
      expect(budget.totalBudgetedCad).toBe(1300);
      expect(dashboard.budgetSummary.totalBudgetedCad).toBe(budget.totalBudgetedCad);
      expect(dashboard.budgetSummary.totalSpentCad).toBe(budget.totalSpentThisMonthCad);
      expect(dashboard.budgetSummary.buckets).toEqual(budget.bucketBreakdown);
      expect(dashboard.budgetSummary.buckets.map((b) => b.targetPct)).toEqual([60, 25, 15]);
      expect(dashboard.budgetSummary.topOverspent[0]).toMatchObject({
        category: 'Food Parent',
        categoryId: foodCat.id,
        bucket: 'needs',
        month: currentMonth,
        spentCad: 1150,
        limitCad: 900,
      });
    });

    it('cascades category rename and delete to transactions and recurring_items', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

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

      const parentCat = (
        await request(app)
          .post('/api/budget/categories')
          .send({ name: 'Dining Old', bucket: 'wants', monthlyLimit: 200 })
          .expect(201)
      ).body.category;

      await request(app)
        .post('/api/budget/categories')
        .send({ name: 'Boba Drinks', bucket: 'wants', parentId: parentCat.id, monthlyLimit: 50 })
        .expect(201);

      const txParent = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc.id,
            date: '2026-12-05',
            description: 'Bistro',
            amount: -45,
            category: 'Dining Old',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;

      const txChild = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: acc.id,
            date: '2026-12-06',
            description: 'Tea Shop',
            amount: -9,
            category: 'Boba Drinks',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;

      const recParent = (
        await request(app)
          .post('/api/budget/recurring')
          .send({
            name: 'Supper Club',
            merchant: 'Supper Club',
            amount: 40,
            cadence: 'monthly',
            category: 'Dining Old',
            bucket: 'wants',
            nextDueDate: '2027-01-05',
          })
          .expect(201)
      ).body.item;

      const recChild = (
        await request(app)
          .post('/api/budget/recurring')
          .send({
            name: 'Monthly Boba',
            merchant: 'Tea Shop',
            amount: 12,
            cadence: 'monthly',
            category: 'Boba Drinks',
            bucket: 'wants',
            nextDueDate: '2027-01-06',
          })
          .expect(201)
      ).body.item;

      // Rename parent -> Dining New
      await request(app)
        .patch(`/api/budget/categories/${parentCat.id}`)
        .send({ name: 'Dining New' })
        .expect(200);

      const afterRenameTx = (
        await request(app).get(`/api/transactions/${txParent.id}`).expect(200)
      ).body as TransactionResponse;
      expect(afterRenameTx.transaction.category).toBe('Dining New');

      const afterRenameBudget = (await request(app).get('/api/budget').expect(200))
        .body as BudgetOverviewResponse;
      expect(afterRenameBudget.recurringItems.find((r) => r.id === recParent.id)?.category).toBe(
        'Dining New',
      );

      // Delete parent -> cascades both Dining New and child Boba Drinks to 'Uncategorized'
      await request(app).delete(`/api/budget/categories/${parentCat.id}`).expect(200);

      const afterDeleteParentTx = (
        await request(app).get(`/api/transactions/${txParent.id}`).expect(200)
      ).body as TransactionResponse;
      const afterDeleteChildTx = (
        await request(app).get(`/api/transactions/${txChild.id}`).expect(200)
      ).body as TransactionResponse;
      expect(afterDeleteParentTx.transaction.category).toBe('Uncategorized');
      expect(afterDeleteChildTx.transaction.category).toBe('Uncategorized');

      const afterDeleteBudget = (await request(app).get('/api/budget').expect(200))
        .body as BudgetOverviewResponse;
      expect(afterDeleteBudget.recurringItems.find((r) => r.id === recParent.id)?.category).toBe(
        'Uncategorized',
      );
      expect(afterDeleteBudget.recurringItems.find((r) => r.id === recChild.id)?.category).toBe(
        'Uncategorized',
      );
    });

    it('auto-syncs savings goal balances and supports POST /api/budget/goals/:id/sync-balance', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const tfsaAcc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBDB',
            name: 'Goal TFSA',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'CAD',
            balance: 500,
          })
          .expect(201)
      ).body.account;

      // 10 * 34.80 = 348 + 500 cash = 848 total CAD
      await request(app)
        .post('/api/investments/holdings')
        .send({
          accountId: tfsaAcc.id,
          symbol: 'XEQT.TO',
          name: 'iShares XEQT',
          quantity: 10,
          avgCost: 30,
          currency: 'CAD',
          assetClass: 'equity',
          sector: 'Broad Market ETF',
          geography: 'Global',
        })
        .expect(201);

      const autoGoal = (
        await request(app)
          .post('/api/budget/goals')
          .send({
            name: 'Auto TFSA Goal',
            targetAmount: 10000,
            currentAmount: 10,
            linkedAccountId: tfsaAcc.id,
            autoSyncBalance: true,
          })
          .expect(201)
      ).body.goal;
      expect(autoGoal.autoSyncBalance).toBe(true);
      expect(autoGoal.currentAmount).toBeCloseTo(848, 2);
      expect(autoGoal.linkedAccountBalanceCad).toBeCloseTo(848, 2);

      const manualGoal = (
        await request(app)
          .post('/api/budget/goals')
          .send({
            name: 'Manual TFSA Goal',
            targetAmount: 10000,
            currentAmount: 250,
            linkedAccountId: tfsaAcc.id,
            autoSyncBalance: false,
          })
          .expect(201)
      ).body.goal;

      const unlinkedGoal = (
        await request(app)
          .post('/api/budget/goals')
          .send({ name: 'Unlinked Goal', targetAmount: 5000, currentAmount: 100 })
          .expect(201)
      ).body.goal;

      // Increase cash balance by $400 -> 1248 total
      await request(app).patch(`/api/accounts/${tfsaAcc.id}`).send({ balance: 900 }).expect(200);

      const budget = (await request(app).get('/api/budget').expect(200))
        .body as BudgetOverviewResponse;
      expect(budget.savingsGoals.find((g) => g.id === autoGoal.id)?.currentAmount).toBeCloseTo(
        1248,
        2,
      );
      expect(budget.savingsGoals.find((g) => g.id === manualGoal.id)?.currentAmount).toBe(250);

      // Explicit sync-balance updates manual goal
      const synced = (
        await request(app).post(`/api/budget/goals/${manualGoal.id}/sync-balance`).expect(200)
      ).body.goal;
      expect(synced.currentAmount).toBeCloseTo(1248, 2);

      await request(app).post(`/api/budget/goals/${unlinkedGoal.id}/sync-balance`).expect(400);
    });

    it('supports new GET /api/transactions filters, GET /:id, transferPairDate, and export reviewState=pending', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const accCheq = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Chequing Main',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 3000,
          })
          .expect(201)
      ).body.account;

      const accSav = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'HISA',
            accountClass: 'banking',
            subtype: 'savings',
            currency: 'CAD',
            balance: 2000,
          })
          .expect(201)
      ).body.account;

      const txJan = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: accCheq.id,
            date: '2026-01-15',
            description: 'JANUARY GROCERIES',
            merchant: 'Metro',
            amount: -88,
            category: 'Groceries',
            bucket: 'needs',
            pending: true,
          })
          .expect(201)
      ).body.transaction;

      const txPendingRev = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: accCheq.id,
            date: '2026-12-05',
            description: 'MYSTERY PURCHASE',
            merchant: 'Mystery Shop',
            amount: -19.5,
          })
          .expect(201)
      ).body.transaction;

      await request(app)
        .post('/api/transactions')
        .send({
          accountId: accCheq.id,
          date: '2026-12-08',
          description: 'PAYROLL DEPOSIT',
          merchant: 'Employer',
          amount: 3000,
          category: 'Payroll',
          bucket: 'income',
          isRecurring: true,
        })
        .expect(201);

      await request(app)
        .post('/api/transactions')
        .send({
          accountId: accCheq.id,
          date: '2026-12-10',
          description: 'STM OPUS',
          merchant: 'STM',
          amount: -100,
          category: 'Transit',
          bucket: 'needs',
          isRecurring: true,
        })
        .expect(201);

      const trfOut = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: accCheq.id,
            date: '2026-12-04',
            description: 'INTERNAL OUT',
            amount: -400,
            category: 'Uncategorized',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;
      const trfIn = (
        await request(app)
          .post('/api/transactions')
          .send({
            accountId: accSav.id,
            date: '2026-12-06',
            description: 'INTERNAL IN',
            amount: 400,
            category: 'Uncategorized',
            bucket: 'income',
          })
          .expect(201)
      ).body.transaction;

      expect(detectTransferPairs(db, 'live')).toBe(1);

      // Import batch
      const preview = (
        await request(app)
          .post('/api/connections/import/preview')
          .send({
            accountId: accCheq.id,
            content: 'Date,Description,Amount\n2026-12-11,IGA RACHEL,-55.25\n',
          })
          .expect(200)
      ).body as ImportPreviewResponse;
      const imported = (
        await request(app)
          .post('/api/connections/import/confirm')
          .send({
            accountId: accCheq.id,
            sourceType: preview.sourceType,
            rows: preview.rows,
          })
          .expect(200)
      ).body as ImportConfirmResponse;
      expect(imported.importBatchId).toBeTruthy();

      // txId outside month range still returned on offset=0
      const withTxId = (
        await request(app)
          .get(`/api/transactions?from=2026-12-01&to=2026-12-31&txId=${txJan.id}`)
          .expect(200)
      ).body as TransactionsListResponse;
      expect(withTxId.transactions.some((t) => t.id === txJan.id)).toBe(true);

      // categories filter
      const multiCats = (
        await request(app).get('/api/transactions?categories=Groceries,Transit').expect(200)
      ).body as TransactionsListResponse;
      expect(
        multiCats.transactions.every((t) => t.category === 'Groceries' || t.category === 'Transit'),
      ).toBe(true);
      expect(multiCats.transactions.some((t) => t.category === 'Groceries')).toBe(true);
      expect(multiCats.transactions.some((t) => t.category === 'Transit')).toBe(true);

      // direction filter
      const inflows = (
        await request(app).get('/api/transactions?direction=inflow&includeTransfers=false').expect(200)
      ).body as TransactionsListResponse;
      expect(inflows.transactions.every((t) => t.amountCad > 0)).toBe(true);
      const outflows = (
        await request(app).get('/api/transactions?direction=outflow&includeTransfers=false').expect(200)
      ).body as TransactionsListResponse;
      expect(outflows.transactions.every((t) => t.amountCad < 0)).toBe(true);

      // pendingOnly & recurringOnly & importBatchId
      const pendingOnly = (
        await request(app).get('/api/transactions?pendingOnly=1').expect(200)
      ).body as TransactionsListResponse;
      expect(pendingOnly.transactions.map((t) => t.id)).toEqual([txJan.id]);

      const recurringOnly = (
        await request(app).get('/api/transactions?recurringOnly=1').expect(200)
      ).body as TransactionsListResponse;
      expect(recurringOnly.transactions.every((t) => t.isRecurring)).toBe(true);
      expect(recurringOnly.transactions).toHaveLength(2);

      const byBatch = (
        await request(app)
          .get(`/api/transactions?importBatchId=${encodeURIComponent(imported.importBatchId!)}`)
          .expect(200)
      ).body as TransactionsListResponse;
      expect(byBatch.transactions).toHaveLength(1);
      expect(byBatch.transactions[0].description).toBe('IGA RACHEL');

      // transferPairDate & accountName on GET /:id and list
      const trfSingle = (
        await request(app).get(`/api/transactions/${trfOut.id}`).expect(200)
      ).body as TransactionResponse;
      expect(trfSingle.transaction.accountName).toBe('Chequing Main');
      expect(trfSingle.transaction.transferPairDate).toBe('2026-12-06');
      expect(trfSingle.transaction.transferPairAccountId).toBe(accSav.id);
      expect(trfSingle.transaction.transferPairId).toBe(trfIn.id);

      await request(app).get('/api/transactions/does-not-exist').expect(404);

      // export honors reviewState=pending
      const csvRes = await request(app)
        .get('/api/transactions/export?reviewState=pending')
        .expect(200);
      expect(csvRes.text).toContain('MYSTERY PURCHASE');
      expect(csvRes.text).not.toContain('JANUARY GROCERIES');
      expect(csvRes.text).not.toContain('STM OPUS');
    });

    it('honors per-user fxOverride across tax-summary, rebalance, contribution-room, split, and household', async () => {
      const reg = await request(app)
        .post('/api/system/auth/register')
        .send({ username: 'fxuser', displayName: 'FX User', password: 'fx-password-1' })
        .expect(201);
      const cookie = (reg.headers['set-cookie'] as string[])[0];

      await request(app)
        .patch('/api/system/preferences')
        .set('Cookie', cookie)
        .send({ fxOverride: 1.5 })
        .expect(200);
      await request(app)
        .patch('/api/system/household/opt-in')
        .set('Cookie', cookie)
        .send({ optedIn: true })
        .expect(200);

      const nonRegUsd = (
        await request(app)
          .post('/api/accounts')
          .set('Cookie', cookie)
          .send({
            institution: 'NBDB',
            name: 'NonReg USD',
            accountClass: 'investment',
            subtype: 'non_reg',
            currency: 'USD',
            balance: 100,
          })
          .expect(201)
      ).body.account;

      const tfsaUsd = (
        await request(app)
          .post('/api/accounts')
          .set('Cookie', cookie)
          .send({
            institution: 'NBDB',
            name: 'TFSA USD',
            accountClass: 'investment',
            subtype: 'tfsa',
            currency: 'USD',
            balance: 0,
          })
          .expect(201)
      ).body.account;

      // Holding without market quote uses avgCost ($20 USD * 10 = $200 USD -> $300 CAD @ 1.5)
      await request(app)
        .post('/api/investments/holdings')
        .set('Cookie', cookie)
        .send({
          accountId: nonRegUsd.id,
          symbol: 'CUSTOMUSD',
          name: 'Custom USD Equity',
          quantity: 10,
          avgCost: 20,
          currency: 'USD',
          assetClass: 'equity',
          sector: 'Technology',
          geography: 'US',
          targetWeight: 100,
        })
        .expect(201);

      const userWs = `u:${reg.body.user.id}:live`;
      const roomInit = (
        await request(app)
          .get('/api/investments/contribution-room')
          .set('Cookie', cookie)
          .expect(200)
      ).body as ContributionRoomResponse;
      const taxYear = roomInit.taxYear;

      db.prepare(
        `INSERT INTO investment_activities
          (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, source, created_at)
         VALUES (?, ?, ?, ?, 'dividend', 'CUSTOMUSD', 'USD Div', NULL, NULL, 100, 'USD', 0, 'manual', ?)`,
      ).run('fx-act-div', userWs, nonRegUsd.id, `${taxYear}-04-01`, new Date().toISOString());

      db.prepare(
        `INSERT INTO investment_activities
          (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, source, created_at)
         VALUES (?, ?, ?, ?, 'deposit', NULL, 'TFSA USD Deposit', NULL, NULL, 1000, 'USD', 0, 'manual', ?)`,
      ).run('fx-act-dep', userWs, tfsaUsd.id, `${taxYear}-05-01`, new Date().toISOString());

      const taxSummary = (
        await request(app)
          .get(`/api/investments/tax-summary?year=${taxYear}`)
          .set('Cookie', cookie)
          .expect(200)
      ).body as CanadianTaxSummaryResponse;
      expect(taxSummary.fxRate).toBe(1.5);
      expect(taxSummary.taxableDividendsCad).toBe(150);

      const rebal = (
        await request(app)
          .post('/api/investments/rebalance/calculate')
          .set('Cookie', cookie)
          .send({ contributionCad: 300, allowSells: false })
          .expect(200)
      ).body as RebalanceCalculateResponse;
      expect(rebal.fxRate).toBe(1.5);
      expect(rebal.suggestions[0].currentValueCad).toBe(300);

      const rooms = (
        await request(app)
          .get('/api/investments/contribution-room')
          .set('Cookie', cookie)
          .expect(200)
      ).body as ContributionRoomResponse;
      expect(rooms.buckets.find((b) => b.accountType === 'tfsa')?.ytdContributed).toBe(1500);

      const usdTx = (
        await request(app)
          .post('/api/transactions')
          .set('Cookie', cookie)
          .send({
            accountId: nonRegUsd.id,
            date: '2026-12-05',
            description: 'USD CHARGE',
            amount: -100,
            currency: 'USD',
            category: 'Shopping',
            bucket: 'wants',
          })
          .expect(201)
      ).body.transaction;

      const splitRes = (
        await request(app)
          .post(`/api/transactions/${usdTx.id}/split`)
          .set('Cookie', cookie)
          .send({
            splits: [
              { amount: -60, category: 'Shopping', bucket: 'wants' },
              { amount: -40, category: 'Dining & Coffee', bucket: 'wants' },
            ],
          })
          .expect(200)
      ).body as { transactions: Array<{ amount: number; amountCad: number }> };
      const cadAmounts = splitRes.transactions.map((t) => t.amountCad).sort((a, b) => a - b);
      expect(cadAmounts).toEqual([-90, -60]);

      const hh = (
        await request(app).get('/api/system/household').set('Cookie', cookie).expect(200)
      ).body as HouseholdSummaryResponse;
      // (100 cash + 200 holding) * 1.5 = 450 CAD
      expect(hh.members[0].assetsCad).toBe(450);
    });

    it('persists province preference, post-retirement config, and scenario SWR/spending', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      const prefOn = (
        await request(app)
          .patch('/api/system/preferences')
          .send({ province: 'ON' })
          .expect(200)
      ).body as SystemStatusResponse;
      expect(prefOn.province).toBe('ON');

      const plannerOn = (await request(app).get('/api/planner').expect(200))
        .body as PlannerDefaultsResponse;
      expect(plannerOn.province).toBe('ON');

      // New salary profile without explicit province inherits workspace province ('ON')
      const salRes = await request(app)
        .put('/api/budget/salary')
        .send({
          name: 'Ontario Salary',
          payFrequency: 'biweekly',
          grossPerPay: 3500,
          netPerPay: 2500,
          deductions: [],
        })
        .expect(200);
      expect(salRes.body.salaryProfile.province).toBe('ON');

      // Updating global province updates existing salary profile too
      await request(app)
        .patch('/api/system/preferences')
        .send({ province: 'AB' })
        .expect(200);
      const budgetAb = (await request(app).get('/api/budget').expect(200))
        .body as BudgetOverviewResponse;
      expect(budgetAb.salaryProfile?.province).toBe('AB');

      // Post-retirement GET/PUT
      const emptyPostRet = (
        await request(app).get('/api/planner/post-retirement').expect(200)
      ).body as PostRetirementConfigResponse;
      expect(emptyPostRet.config).toBeNull();

      const postRetPayload: PostRetirementConfig = {
        inputs: {
          startingBalances: { tfsa: 250_000, rrsp: 400_000, nonReg: 150_000, cash: 40_000 },
          retirementAge: 62,
          planUntilAge: 92,
          monthlySpendingCad: 4500,
          slowGoAge: 75,
          slowGoPct: 85,
          noGoAge: 85,
          noGoPct: 75,
          noGoHealthcareMonthly: 300,
          qppMonthly: 950,
          qppStartAge: 65,
          oasMonthly: 720,
          oasStartAge: 65,
          pensionMonthly: 0,
          pensionStartAge: 65,
          expectedReturnPct: 5.2,
          cashReturnPct: 2.5,
          inflationPct: 2.1,
          withdrawalOrder: 'balanced',
          taxMode: 'quebec_auto',
          customTaxRatePct: 15,
          nonRegInclusionPct: 50,
          province: 'AB',
        },
        locked: true,
        lockedFields: ['startingBalances', 'retirementAge'],
        valuationMode: 'nominal',
      };

      const savedPostRet = (
        await request(app)
          .put('/api/planner/post-retirement')
          .send(postRetPayload)
          .expect(200)
      ).body as PostRetirementConfigResponse;
      expect(savedPostRet.config?.locked).toBe(true);
      expect(savedPostRet.config?.inputs.province).toBe('AB');
      expect(savedPostRet.config?.updatedAt).toBeTruthy();

      const fetchedPostRet = (
        await request(app).get('/api/planner/post-retirement').expect(200)
      ).body as PostRetirementConfigResponse;
      expect(fetchedPostRet.config?.valuationMode).toBe('nominal');
      expect(fetchedPostRet.config?.lockedFields).toEqual(['startingBalances', 'retirementAge']);

      // Planning scenario safeWithdrawalRatePct & annualRetirementSpending
      const scenRes = await request(app)
        .post('/api/planner/scenarios')
        .send({
          name: 'FIRE AB',
          monthlyIncome: 5500,
          monthlyExpenses: 3200,
          monthlyContribution: 1800,
          currentNetWorth: 200000,
          currentInvested: 180000,
          currentDebt: 0,
          debtApr: 0,
          monthlyDebtPayment: 0,
          expectedReturnPct: 6.5,
          inflationPct: 2.1,
          horizonYears: 20,
          safeWithdrawalRatePct: 3.5,
          annualRetirementSpending: 64000,
        })
        .expect(201);
      expect(scenRes.body.scenario.safeWithdrawalRatePct).toBe(3.5);
      expect(scenRes.body.scenario.annualRetirementSpending).toBe(64000);

      const scenPatch = await request(app)
        .patch(`/api/planner/scenarios/${scenRes.body.scenario.id}`)
        .send({ safeWithdrawalRatePct: 4.25, annualRetirementSpending: 72000 })
        .expect(200);
      expect(scenPatch.body.scenario.safeWithdrawalRatePct).toBe(4.25);
      expect(scenPatch.body.scenario.annualRetirementSpending).toBe(72000);
    });

    it('round-trips JSON backup with stock_alerts, stock_plans, budget_category_limits, parent_id, review_state, audit_tag, auto_sync_balance, ytd_mode, postRetirementConfig, budgetSplit, and province', async () => {
      await request(app).post('/api/system/workspace').send({ workspace: 'live' }).expect(200);

      await request(app)
        .patch('/api/system/preferences')
        .send({ province: 'BC' })
        .expect(200);
      await request(app)
        .put('/api/budget/split')
        .send({ needs: 55, wants: 30, savings: 15 })
        .expect(200);

      const acc = (
        await request(app)
          .post('/api/accounts')
          .send({
            institution: 'NBC',
            name: 'Backup Chequing',
            accountClass: 'banking',
            subtype: 'chequing',
            currency: 'CAD',
            balance: 4000,
          })
          .expect(201)
      ).body.account;

      const parentCat = (
        await request(app)
          .post('/api/budget/categories')
          .send({ name: 'Transport Parent', bucket: 'needs', monthlyLimit: 300 })
          .expect(201)
      ).body.category;
      const childCat = (
        await request(app)
          .post('/api/budget/categories')
          .send({
            name: 'EV Charging',
            bucket: 'needs',
            parentId: parentCat.id,
            monthlyLimit: 100,
          })
          .expect(201)
      ).body.category;
      await request(app)
        .put(`/api/budget/categories/${parentCat.id}/limit`)
        .send({ month: '2026-12', monthlyLimit: 375 })
        .expect(200);

      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: '2026-12-03',
          description: 'PENDING REVIEW TX',
          amount: -25,
        })
        .expect(201);
      await request(app)
        .post('/api/transactions')
        .send({
          accountId: acc.id,
          date: '2026-12-04',
          description: 'AUDIT REMOVE TX',
          amount: -35,
          category: 'EV Charging',
          bucket: 'needs',
          auditTag: 'remove',
        })
        .expect(201);

      await request(app)
        .post('/api/budget/goals')
        .send({
          name: 'Backup Auto Goal',
          targetAmount: 10000,
          linkedAccountId: acc.id,
          autoSyncBalance: true,
        })
        .expect(201);

      await request(app)
        .put('/api/accounts/registered-rooms')
        .send({
          taxYear: 2026,
          accountType: 'tfsa',
          annualLimit: 7000,
          carryForwardRoom: 3000,
          ytdContributions: 2500,
          ytdMode: 'manual',
        })
        .expect(200);

      await request(app)
        .post('/api/planner/scenarios')
        .send({
          name: 'Backup Scenario',
          monthlyIncome: 6000,
          monthlyExpenses: 3500,
          monthlyContribution: 1500,
          currentNetWorth: 50000,
          currentInvested: 46000,
          currentDebt: 0,
          debtApr: 0,
          monthlyDebtPayment: 0,
          expectedReturnPct: 6,
          inflationPct: 2,
          horizonYears: 15,
          safeWithdrawalRatePct: 3.75,
          annualRetirementSpending: 68000,
        })
        .expect(201);

      await request(app)
        .put('/api/planner/post-retirement')
        .send({
          inputs: {
            startingBalances: { tfsa: 100000, rrsp: 200000, nonReg: 50000, cash: 20000 },
            retirementAge: 60,
            planUntilAge: 90,
            monthlySpendingCad: 4200,
            slowGoAge: 75,
            slowGoPct: 85,
            noGoAge: 85,
            noGoPct: 75,
            noGoHealthcareMonthly: 200,
            qppMonthly: 800,
            qppStartAge: 65,
            oasMonthly: 700,
            oasStartAge: 65,
            pensionMonthly: 0,
            pensionStartAge: 65,
            expectedReturnPct: 5,
            cashReturnPct: 2.5,
            inflationPct: 2.1,
            withdrawalOrder: 'balanced',
            taxMode: 'quebec_auto',
            customTaxRatePct: 15,
            nonRegInclusionPct: 50,
            province: 'BC',
          },
          locked: true,
          valuationMode: 'real',
        })
        .expect(200);

      await request(app)
        .put('/api/stocks/plan/XEQT.TO')
        .send({ targetBuy: 33.5, targetSell: 45, thesis: 'Core global holding', tags: ['core'] })
        .expect(200);

      await request(app)
        .post('/api/stocks/alerts')
        .send({ symbol: 'XEQT.TO', kind: 'below', threshold: 32 })
        .expect(201);

      const exported = (
        await request(app).get('/api/system/backup/export?workspace=live').expect(200)
      ).body as BackupPayload;

      expect(exported.preferences?.province).toBe('BC');
      expect(exported.preferences?.budgetSplit).toEqual({ needs: 55, wants: 30, savings: 15 });
      expect(exported.budgetCategoryLimits?.some((l) => l.monthlyLimit === 375)).toBe(true);
      expect(
        exported.budgetCategories.find((c) => c.name === 'EV Charging')?.parentId,
      ).toBe(parentCat.id);
      expect(exported.transactions.some((t) => t.reviewState === 'pending')).toBe(true);
      expect(exported.transactions.some((t) => t.auditTag === 'remove')).toBe(true);
      expect(exported.savingsGoals[0].autoSyncBalance).toBe(true);
      expect(
        exported.registeredRooms.find((r) => r.accountType === 'tfsa' && r.taxYear === 2026)?.ytdMode,
      ).toBe('manual');
      expect(exported.planningScenarios[0].safeWithdrawalRatePct).toBe(3.75);
      expect(exported.planningScenarios[0].annualRetirementSpending).toBe(68000);
      expect(exported.postRetirementConfig?.inputs.province).toBe('BC');
      expect(exported.stockPlans).toHaveLength(1);
      expect(exported.stockAlerts).toHaveLength(1);

      // Clobber preferences & clear live tables before restoring
      await request(app).patch('/api/system/preferences').send({ province: 'QC' }).expect(200);
      await request(app)
        .put('/api/budget/split')
        .send({ needs: 50, wants: 30, savings: 20 })
        .expect(200);
      db.prepare(`DELETE FROM app_settings WHERE key = 'post_retirement:live'`).run();

      const importRes = (
        await request(app)
          .post('/api/system/backup/import')
          .send({ payload: exported, targetWorkspace: 'live', mode: 'replace' })
          .expect(200)
      ).body as BackupImportResponse;

      expect(importRes.ok).toBe(true);
      expect(importRes.imported.stockPlans).toBe(1);
      expect(importRes.imported.stockAlerts).toBe(1);

      // Verify every item survived round-trip
      const statusAfter = (await request(app).get('/api/system/status').expect(200))
        .body as SystemStatusResponse;
      expect(statusAfter.province).toBe('BC');
      expect(statusAfter.budgetSplit).toEqual({ needs: 55, wants: 30, savings: 15 });

      const budgetAfter = (
        await request(app).get('/api/budget?month=2026-12').expect(200)
      ).body as BudgetOverviewResponse;
      const restoredParent = budgetAfter.categories.find((c) => c.name === 'Transport Parent')!;
      const restoredChild = budgetAfter.categories.find((c) => c.name === 'EV Charging')!;
      expect(restoredChild.parentId).toBe(restoredParent.id);
      expect(restoredParent.monthlyLimit).toBe(375);
      expect(restoredParent.hasLimitOverride).toBe(true);
      expect(budgetAfter.savingsGoals[0].autoSyncBalance).toBe(true);
      expect(budgetAfter.savingsGoals[0].currentAmount).toBe(4000);

      const txsAfter = (await request(app).get('/api/transactions').expect(200))
        .body as TransactionsListResponse;
      expect(
        txsAfter.transactions.find((t) => t.description === 'PENDING REVIEW TX')?.reviewState,
      ).toBe('pending');
      expect(
        txsAfter.transactions.find((t) => t.description === 'AUDIT REMOVE TX')?.auditTag,
      ).toBe('remove');

      const roomsAfter = (
        await request(app).get('/api/investments/contribution-room?taxYear=2026').expect(200)
      ).body as ContributionRoomResponse;
      const restoredTfsa = roomsAfter.buckets.find((b) => b.accountType === 'tfsa')!;
      expect(restoredTfsa.ytdMode).toBe('manual');
      expect(restoredTfsa.ytdContributed).toBe(2500);

      const plannerAfter = (await request(app).get('/api/planner').expect(200))
        .body as PlannerDefaultsResponse;
      expect(plannerAfter.scenarios[0].safeWithdrawalRatePct).toBe(3.75);
      expect(plannerAfter.scenarios[0].annualRetirementSpending).toBe(68000);

      const postRetAfter = (
        await request(app).get('/api/planner/post-retirement').expect(200)
      ).body as PostRetirementConfigResponse;
      expect(postRetAfter.config?.inputs.province).toBe('BC');
      expect(postRetAfter.config?.locked).toBe(true);

      const plansAfter = await request(app).get('/api/stocks/plans').expect(200);
      expect(plansAfter.body.plans).toHaveLength(1);
      expect(plansAfter.body.plans[0].symbol).toBe('XEQT.TO');
      expect(plansAfter.body.plans[0].targetBuy).toBe(33.5);

      const alertsAfter = await request(app).get('/api/stocks/alerts').expect(200);
      expect(alertsAfter.body.alerts).toHaveLength(1);
      expect(alertsAfter.body.alerts[0].threshold).toBe(32);

      // Avoid unused variable warning on childCat
      expect(childCat.name).toBe('EV Charging');
    });
  });
});



