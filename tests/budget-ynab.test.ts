import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import { matchCategorizationRule } from '../server/src/services/categorizer.js';
import {
  computeCategoryAvailableCad,
  computeCategoryRollover,
  computeGoalPace,
  computeReadyToAssign,
} from '../shared/src/analytics/budget.js';
import type {
  ApplyRulesResponse,
  BudgetOverviewResponse,
  MarkRecurringPaidResponse,
  MoveBudgetMoneyResponse,
  RuleResponse,
  RulesListResponse,
} from '../shared/src/types/api.js';
import type { CategorizationRule } from '../shared/src/types/finance.js';

function getLocalIsoDateOffset(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

describe('YNAB-style Budget: Rollover, Ready to Assign, Shared Rules, and Goal/Bill Sync', () => {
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

  describe('Opt-in Rollover (unit & API)', () => {
    it('computes opt-in rollover: carries positive surplus and resets negative overspending to $0', () => {
      // Opt-out returns 0 even with surplus
      expect(
        computeCategoryRollover({
          rolloverEnabled: false,
          priorLimitCad: 500,
          priorSpentCad: 300,
        }),
      ).toBe(0);

      // Opt-in carries positive surplus forward
      expect(
        computeCategoryRollover({
          rolloverEnabled: true,
          priorLimitCad: 500,
          priorSpentCad: 325.5,
        }),
      ).toBe(174.5);

      // Chained prior rollover carries forward
      expect(
        computeCategoryRollover({
          rolloverEnabled: true,
          priorLimitCad: 500,
          priorSpentCad: 400,
          priorRolloverInCad: 174.5,
        }),
      ).toBe(274.5);

      // Overspending resets to $0 (never negative)
      expect(
        computeCategoryRollover({
          rolloverEnabled: true,
          priorLimitCad: 500,
          priorSpentCad: 680,
          priorRolloverInCad: 50,
        }),
      ).toBe(0);

      // Available = limit + rollover - spent
      expect(computeCategoryAvailableCad(500, 120, 174.5)).toBe(554.5);
      expect(computeCategoryAvailableCad(500, 620, 50)).toBe(-70);
    });

    it('persists rolloverEnabled and carries surplus forward only when enabled in GET /api/budget', async () => {
      // Create two custom categories in live workspace: one with rolloverEnabled=true, one with rolloverEnabled=false
      const createRolloverRes = await request(app)
        .post('/api/budget/categories?workspace=live')
        .send({
          name: 'Car Maintenance',
          bucket: 'needs',
          monthlyLimit: 200,
          rolloverEnabled: true,
        })
        .expect(201);
      const rolloverCatId = createRolloverRes.body.category.id as string;
      expect(createRolloverRes.body.category.rolloverEnabled).toBe(true);

      const createNoRolloverRes = await request(app)
        .post('/api/budget/categories?workspace=live')
        .send({
          name: 'Coffee',
          bucket: 'wants',
          monthlyLimit: 100,
          rolloverEnabled: false,
        })
        .expect(201);
      const noRolloverCatId = createNoRolloverRes.body.category.id as string;
      expect(createNoRolloverRes.body.category.rolloverEnabled).toBe(false);

      // Insert a checking account and transactions in 2026-10 and 2026-11
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO accounts (id, workspace, name, institution, account_class, subtype, currency, balance, created_at, updated_at)
         VALUES ('acc_test', 'live', 'Checking', 'TD', 'banking', 'chequing', 'CAD', 5000, ?, ?)`,
      ).run(nowIso, nowIso);

      // 2026-10: spend $80 in Car Maintenance (limit 200 -> surplus $120), $40 in Coffee (limit 100 -> surplus $60)
      db.prepare(
        `INSERT INTO transactions (id, workspace, account_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, created_at, updated_at)
         VALUES
           ('tx_r1', 'live', 'acc_test', '2026-10-15', 'Oil Change', 'Oil Change', -80, 'CAD', -80, 'Car Maintenance', 'needs', 0, ?, ?),
           ('tx_r2', 'live', 'acc_test', '2026-10-16', 'Cafe', 'Cafe', -40, 'CAD', -40, 'Coffee', 'wants', 0, ?, ?)`,
      ).run(nowIso, nowIso, nowIso, nowIso);

      const novRes = await request(app).get('/api/budget?workspace=live&month=2026-11').expect(200);
      const novBody = novRes.body as BudgetOverviewResponse;

      const novRolloverCat = novBody.categories.find((c) => c.id === rolloverCatId);
      const novNoRolloverCat = novBody.categories.find((c) => c.id === noRolloverCatId);

      expect(novRolloverCat?.rolloverEnabled).toBe(true);
      expect(novRolloverCat?.rolloverInCad).toBe(120);
      expect(novRolloverCat?.availableCad).toBe(320); // 200 limit + 120 rollover - 0 spent

      expect(novNoRolloverCat?.rolloverEnabled).toBe(false);
      expect(novNoRolloverCat?.rolloverInCad).toBe(0);
      expect(novNoRolloverCat?.availableCad).toBe(100);

      // Overspend Car Maintenance in 2026-11 ($400 spent vs $320 available -> -$80)
      db.prepare(
        `INSERT INTO transactions (id, workspace, account_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, created_at, updated_at)
         VALUES ('tx_r3', 'live', 'acc_test', '2026-11-10', 'Brake Repair', 'Brake Repair', -400, 'CAD', -400, 'Car Maintenance', 'needs', 0, ?, ?)`,
      ).run(nowIso, nowIso);

      // In 2026-12, negative overspending resets to $0
      const decRes = await request(app).get('/api/budget?workspace=live&month=2026-12').expect(200);
      const decCat = (decRes.body as BudgetOverviewResponse).categories.find(
        (c) => c.id === rolloverCatId,
      );
      expect(decCat?.rolloverInCad).toBe(0);
      expect(decCat?.availableCad).toBe(200);

      // Toggle rolloverEnabled off via PATCH
      const patchRes = await request(app)
        .patch(`/api/budget/categories/${encodeURIComponent(rolloverCatId)}?workspace=live`)
        .send({ rolloverEnabled: false })
        .expect(200);
      expect(patchRes.body.category.rolloverEnabled).toBe(false);
    });
  });

  describe('Ready to Assign & Move Money (unit & API)', () => {
    it('computes Ready to Assign summary accurately', () => {
      const ok = computeReadyToAssign(5000, 3800);
      expect(ok.readyToAssignCad).toBe(1200);
      expect(ok.isOverAssigned).toBe(false);

      const over = computeReadyToAssign(4000, 4350);
      expect(over.readyToAssignCad).toBe(-350);
      expect(over.isOverAssigned).toBe(true);
    });

    it('moves money between categories and from ready_to_assign via POST /api/budget/move-money', async () => {
      const initRes = await request(app).get('/api/budget?month=2026-12').expect(200);
      const initBody = initRes.body as BudgetOverviewResponse;
      expect(typeof initBody.readyToAssignCad).toBe('number');
      expect(typeof initBody.totalAssignedCad).toBe('number');

      const topCats = initBody.categories.filter((c) => !c.parentId && c.monthlyLimit >= 100);
      expect(topCats.length).toBeGreaterThanOrEqual(2);
      const source = topCats[0]!;
      const dest = topCats[1]!;

      // Move $50 from source -> dest in 2026-12
      const moveRes = await request(app)
        .post('/api/budget/move-money')
        .send({
          month: '2026-12',
          fromCategoryId: source.id,
          toCategoryId: dest.id,
          amount: 50,
        })
        .expect(200);

      const moveBody = moveRes.body as MoveBudgetMoneyResponse;
      expect(moveBody.ok).toBe(true);
      expect(moveBody.amount).toBe(50);
      expect(moveBody.fromCategoryId).toBe(source.id);
      expect(moveBody.toCategoryId).toBe(dest.id);

      const afterRes = await request(app).get('/api/budget?month=2026-12').expect(200);
      const afterCats = (afterRes.body as BudgetOverviewResponse).categories;
      const updatedSource = afterCats.find((c) => c.id === source.id)!;
      const updatedDest = afterCats.find((c) => c.id === dest.id)!;

      expect(updatedSource.monthlyLimit).toBeCloseTo(source.monthlyLimit - 50, 2);
      expect(updatedDest.monthlyLimit).toBeCloseTo(dest.monthlyLimit + 50, 2);
      // Total assigned unchanged when moving between two categories
      expect((afterRes.body as BudgetOverviewResponse).totalAssignedCad).toBeCloseTo(
        initBody.totalAssignedCad,
        2,
      );

      // Move $75 from ready_to_assign -> dest
      const rtaMoveRes = await request(app)
        .post('/api/budget/move-money')
        .send({
          month: '2026-12',
          fromCategoryId: 'ready_to_assign',
          toCategoryId: dest.id,
          amount: 75,
        })
        .expect(200);
      expect(rtaMoveRes.body.readyToAssignCad).toBeCloseTo(initBody.readyToAssignCad - 75, 2);

      // Rejects same category
      await request(app)
        .post('/api/budget/move-money')
        .send({
          month: '2026-12',
          fromCategoryId: dest.id,
          toCategoryId: dest.id,
          amount: 10,
        })
        .expect(400);

      // Rejects moving more than assigned
      await request(app)
        .post('/api/budget/move-money')
        .send({
          month: '2026-12',
          fromCategoryId: source.id,
          toCategoryId: dest.id,
          amount: updatedSource.monthlyLimit + 500,
        })
        .expect(400);
    });
  });

  describe('Shared / Split Categorization Rules (unit & API)', () => {
    it('matches rules by priority order and ignores disabled rules', () => {
      const rules: CategorizationRule[] = [
        {
          id: 'r_low',
          workspace: 'personal',
          pattern: 'COSTCO',
          matchType: 'contains',
          category: 'Shopping',
          bucket: 'wants',
          priority: 10,
          enabled: true,
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'r_high_disabled',
          workspace: 'personal',
          pattern: 'COSTCO',
          matchType: 'contains',
          category: 'Ignored',
          bucket: 'needs',
          priority: 1,
          enabled: false,
          createdAt: '2026-01-02T00:00:00Z',
        },
        {
          id: 'r_high_active',
          workspace: 'personal',
          pattern: 'COSTCO WHOLESALE',
          matchType: 'starts_with',
          category: 'Groceries',
          bucket: 'needs',
          cleanPayee: 'Costco',
          splitPct: 50,
          sharedLabel: 'Partner',
          isShared: true,
          priority: 2,
          enabled: true,
          createdAt: '2026-01-03T00:00:00Z',
        },
      ];

      const matched = matchCategorizationRule(rules, 'COSTCO WHOLESALE #1234', 'COSTCO');
      expect(matched?.id).toBe('r_high_active');
      expect(matched?.cleanPayee).toBe('Costco');
      expect(matched?.splitPct).toBe(50);
    });

    it('creates priority-ordered shared/split rules and applies them idempotently via API', async () => {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO accounts (id, workspace, name, institution, account_class, subtype, currency, balance, created_at, updated_at)
         VALUES ('acc_rules', 'demo', 'Visa', 'RBC', 'credit', 'credit_card', 'CAD', -200, ?, ?)`,
      ).run(nowIso, nowIso);

      db.prepare(
        `INSERT INTO transactions (id, workspace, account_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, created_at, updated_at)
         VALUES ('tx_split_1', 'demo', 'acc_rules', '2026-12-10', 'UBER EATS *12345 TORONTO', 'UBER EATS *12345', -100, 'CAD', -100, 'Uncategorized', 'wants', 0, ?, ?)`,
      ).run(nowIso, nowIso);

      // Lower priority catch-all rule
      await request(app)
        .post('/api/budget/rules')
        .send({
          pattern: 'UBER',
          matchType: 'contains',
          category: 'Transit',
          bucket: 'needs',
          cleanPayee: 'Uber',
          priority: 20,
          enabled: true,
        })
        .expect(201);

      // Higher priority shared split rule
      const highRuleRes = await request(app)
        .post('/api/budget/rules')
        .send({
          pattern: 'UBER EATS',
          matchType: 'contains',
          category: 'Dining Out',
          bucket: 'wants',
          cleanPayee: 'Uber Eats',
          isShared: true,
          splitPct: 50,
          sharedLabel: 'Roommate',
          priority: 1,
          enabled: true,
        })
        .expect(201);
      const highRule = (highRuleRes.body as RuleResponse).rule;
      expect(highRule.cleanPayee).toBe('Uber Eats');
      expect(highRule.isShared).toBe(true);
      expect(highRule.splitPct).toBe(50);
      expect(highRule.sharedLabel).toBe('Roommate');

      // List rules -> ordered by priority ASC
      const listRes = await request(app).get('/api/budget/rules').expect(200);
      const rulesList = (listRes.body as RulesListResponse).rules;
      const idxHigh = rulesList.findIndex((r) => r.id === highRule.id);
      const idxLow = rulesList.findIndex((r) => r.pattern === 'UBER');
      expect(idxHigh).toBeGreaterThanOrEqual(0);
      expect(idxHigh).toBeLessThan(idxLow);

      // Apply existing rules -> updates tx_split_1
      const apply1 = await request(app).post('/api/budget/rules/apply-existing').expect(200);
      expect((apply1.body as ApplyRulesResponse).updatedCount).toBeGreaterThanOrEqual(1);

      const txRow = db
        .prepare(
          `SELECT category, bucket, merchant, display_merchant, amount, amount_cad, notes
           FROM transactions WHERE id = 'tx_split_1'`,
        )
        .get() as Record<string, unknown>;

      expect(txRow.category).toBe('Dining Out');
      expect(txRow.bucket).toBe('wants');
      expect(txRow.merchant).toBe('Uber Eats');
      expect(txRow.display_merchant).toBe('Uber Eats');
      expect(Number(txRow.amount)).toBe(-50);
      expect(Number(txRow.amount_cad)).toBe(-50);
      expect(String(txRow.notes)).toContain('[shared:Roommate:50%]');

      // Re-applying is idempotent (must NOT split -50 into -25)
      await request(app).post('/api/budget/rules/apply-existing').expect(200);
      const txRowAfter = db
        .prepare(`SELECT amount, amount_cad, notes FROM transactions WHERE id = 'tx_split_1'`)
        .get() as Record<string, unknown>;
      expect(Number(txRowAfter.amount)).toBe(-50);
      expect(Number(txRowAfter.amount_cad)).toBe(-50);
    });
  });

  describe('Goal Sync with Linked Account + 14-day Upcoming Bills + Mark Paid', () => {
    it('computes goal pace using linked account balance', () => {
      const pace = computeGoalPace({
        targetAmount: 10000,
        currentAmount: 1000,
        monthlyContribution: 500,
        targetDate: '2027-06-01',
        linkedAccountId: 'acc_sav',
        autoSyncBalance: true,
        linkedAccountBalanceCad: 7000,
        asOfDate: '2026-12-20',
      });

      expect(pace.effectiveCurrentAmountCad).toBe(7000);
      expect(pace.remainingAmountCad).toBe(3000);
      expect(pace.progressPct).toBe(70);
      expect(pace.monthsRemainingToTargetDate).toBe(6);
      expect(pace.neededThisMonthCad).toBe(500);
      expect(pace.projectedHitDate).toBe('2027-06-20');
      expect(pace.isOnTrack).toBe(true);
      expect(pace.paceStatus).toBe('on_track');
    });

    it('syncs savings goal with linked account balance and returns 14-day upcoming bills + advances cadence on mark-paid', async () => {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO accounts (id, workspace, name, institution, account_class, subtype, currency, balance, created_at, updated_at)
         VALUES ('acc_goal_sav', 'live', 'HISA', 'EQ Bank', 'banking', 'savings', 'CAD', 4200, ?, ?)`,
      ).run(nowIso, nowIso);

      // Create goal linked to acc_goal_sav
      const goalRes = await request(app)
        .post('/api/budget/goals?workspace=live')
        .send({
          name: 'Emergency Fund',
          targetAmount: 10000,
          currentAmount: 500,
          monthlyContribution: 500,
          targetDate: '2027-12-01',
          linkedAccountId: 'acc_goal_sav',
          autoSyncBalance: true,
        })
        .expect(201);

      expect(goalRes.body.goal.linkedAccountId).toBe('acc_goal_sav');
      expect(goalRes.body.goal.currentAmount).toBe(4200);
      expect(goalRes.body.goal.remainingAmountCad).toBe(5800);
      expect(goalRes.body.goal.progressPct).toBe(42);
      expect(typeof goalRes.body.goal.neededThisMonthCad).toBe('number');
      expect(typeof goalRes.body.goal.projectedHitDate).toBe('string');

      // Insert recurring bills: one due in 5 days (within 14-day window), one due in 30 days (outside)
      const dueIn5 = getLocalIsoDateOffset(5);
      const dueIn30 = getLocalIsoDateOffset(30);

      db.prepare(
        `INSERT INTO recurring_items (id, workspace, name, merchant, amount, cadence, category, bucket, next_due_date, is_income, active, auto_detected, created_at, updated_at)
         VALUES
           ('rec_soon', 'live', 'Internet Bill', 'Rogers', 95.5, 'monthly', 'Utilities', 'needs', ?, 0, 1, 0, ?, ?),
           ('rec_later', 'live', 'Annual Domain', 'Cloudflare', 25, 'annual', 'Subscriptions', 'wants', ?, 0, 1, 0, ?, ?)`,
      ).run(dueIn5, nowIso, nowIso, dueIn30, nowIso, nowIso);

      const budgetRes = await request(app).get('/api/budget?workspace=live&month=2026-12').expect(200);
      const budgetBody = budgetRes.body as BudgetOverviewResponse;

      expect(budgetBody.upcoming14Days).toBeDefined();
      const soonItem = budgetBody.upcoming14Days!.items.find((i) => i.id === 'rec_soon');
      const laterItem = budgetBody.upcoming14Days!.items.find((i) => i.id === 'rec_later');
      expect(soonItem).toBeDefined();
      expect(soonItem?.isDueWithin14Days).toBe(true);
      expect(soonItem?.daysUntilDue).toBeGreaterThanOrEqual(4);
      expect(soonItem?.daysUntilDue).toBeLessThanOrEqual(6);
      expect(laterItem).toBeUndefined();

      // Also verify linked goal balance in GET /api/budget
      const syncedGoal = budgetBody.savingsGoals.find((g) => g.id === goalRes.body.goal.id);
      expect(syncedGoal?.currentAmount).toBe(4200);
      expect(syncedGoal?.remainingAmountCad).toBe(5800);

      // Mark rec_soon as paid -> advances next_due_date by 1 month
      const markPaidRes = await request(app)
        .post('/api/budget/recurring/rec_soon/mark-paid?workspace=live')
        .expect(200);
      const paidBody = markPaidRes.body as MarkRecurringPaidResponse;
      expect(paidBody.previousDueDate).toBe(dueIn5);
      expect(paidBody.nextDueDate > dueIn5).toBe(true);
      expect(paidBody.item.nextDueDate).toBe(paidBody.nextDueDate);

      // Verify month advanced by 1
      const prevDate = new Date(`${dueIn5}T00:00:00Z`);
      const nextDate = new Date(`${paidBody.nextDueDate}T00:00:00Z`);
      const monthDiff =
        (nextDate.getUTCFullYear() - prevDate.getUTCFullYear()) * 12 +
        (nextDate.getUTCMonth() - prevDate.getUTCMonth());
      expect(monthDiff).toBe(1);
    });
  });
});
