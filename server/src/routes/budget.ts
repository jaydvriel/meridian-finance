import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import { mapTransactionRow } from './transactions.js';
import { round2 } from './accounts.js';
import { HttpError, resolveWorkspace } from './system.js';
import {
  computeMonthlyBudgetSummary,
  computeSalarySummary,
  detectRecurringTransactions,
} from '@shared/analytics/budget';
import type {
  BudgetCategory,
  PayFrequency,
  RecurringCadence,
  RecurringItem,
  SalaryDeduction,
  SalaryProfile,
  SavingsGoal,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type { AutoDetectRecurringResponse, BudgetOverviewResponse } from '@shared/types/api';

function mapSalaryProfileRow(row: Record<string, unknown>): SalaryProfile {
  let deductions: SalaryDeduction[] = [];
  try {
    deductions = JSON.parse(String(row.deductions_json || '[]')) as SalaryDeduction[];
  } catch {
    deductions = [];
  }
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    payFrequency: row.pay_frequency as PayFrequency,
    grossPerPay: Number(row.gross_per_pay),
    netPerPay: Number(row.net_per_pay),
    deductions,
    employerMatchPerPay: Number(row.employer_match_per_pay),
    province: String(row.province),
    updatedAt: String(row.updated_at),
  };
}

function mapBudgetCategoryRow(row: Record<string, unknown>): BudgetCategory {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    bucket: row.bucket as TransactionBucket,
    parentId: row.parent_id ? String(row.parent_id) : null,
    monthlyLimit: Number(row.monthly_limit),
    color: String(row.color),
    sortOrder: Number(row.sort_order),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRecurringItemRow(row: Record<string, unknown>): RecurringItem {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    merchant: String(row.merchant),
    amount: Number(row.amount),
    isIncome: Boolean(row.is_income),
    cadence: row.cadence as RecurringCadence,
    category: String(row.category),
    bucket: row.bucket as TransactionBucket,
    nextDueDate: String(row.next_due_date),
    lastSeenDate: row.last_seen_date ? String(row.last_seen_date) : null,
    accountId: row.account_id ? String(row.account_id) : null,
    active: Boolean(row.active),
    autoDetected: Boolean(row.auto_detected),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSavingsGoalRow(row: Record<string, unknown>): SavingsGoal {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    targetAmount: Number(row.target_amount),
    currentAmount: Number(row.current_amount),
    monthlyContribution: Number(row.monthly_contribution),
    targetDate: row.target_date ? String(row.target_date) : null,
    linkedAccountId: row.linked_account_id ? String(row.linked_account_id) : null,
    priority: Number(row.priority),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function normalizeMerchantKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/#\d+/g, '')
    .replace(/\b\d{4,}\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function recurringToMonthlyCad(item: RecurringItem): number {
  switch (item.cadence) {
    case 'weekly':
      return item.amount * (52 / 12);
    case 'biweekly':
      return item.amount * (26 / 12);
    case 'monthly':
      return item.amount;
    case 'quarterly':
      return item.amount / 3;
    case 'annual':
      return item.amount / 12;
  }
}

export function resolveBudgetMonthAndAsOf(
  db: DatabaseSync,
  workspace: Workspace,
  requestedMonth?: string,
): { month: string; asOfDate: string } {
  const monthRegex = /^\d{4}-\d{2}$/;
  const yearRegex = /^\d{4}$/;
  const ytdRegex = /^\d{4}-YTD$/i;
  const rangeRegex = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
  if (requestedMonth !== undefined && requestedMonth !== '') {
    const isMonth = monthRegex.test(requestedMonth);
    const isYear = yearRegex.test(requestedMonth);
    const isYtd = ytdRegex.test(requestedMonth);
    const rangeMatch = rangeRegex.exec(requestedMonth);
    const isRange = Boolean(rangeMatch && rangeMatch[1]! <= rangeMatch[2]!);
    if (!isMonth && !isYear && !isYtd && !isRange) {
      throw new HttpError(
        400,
        'INVALID_MONTH',
        'month query parameter must be YYYY-MM, YYYY, YYYY-YTD, or YYYY-MM-DD..YYYY-MM-DD',
      );
    }
    const normalizedPeriod = isYtd ? `${requestedMonth.slice(0, 4)}-YTD` : requestedMonth;
    const today = new Date().toISOString().slice(0, 10);
    if (isRange && rangeMatch) {
      return { month: normalizedPeriod, asOfDate: rangeMatch[2]! };
    }
    const queryPrefix = isYear || isYtd ? normalizedPeriod.slice(0, 4) : normalizedPeriod;
    const maxTxInPeriod = normalizeRow<{ max_date: string | null }>(
      db
        .prepare(
          isYear || isYtd
            ? `SELECT MAX(date) AS max_date FROM transactions WHERE workspace = ? AND substr(date, 1, 4) = ?`
            : `SELECT MAX(date) AS max_date FROM transactions WHERE workspace = ? AND substr(date, 1, 7) = ?`,
        )
        .get(workspace, queryPrefix) as Record<string, unknown> | undefined,
    );
    const asOfDate =
      workspace === 'demo' && maxTxInPeriod?.max_date ? maxTxInPeriod.max_date : today;
    return { month: normalizedPeriod, asOfDate };
  }

  if (workspace === 'demo') {
    const latestRow = normalizeRow<{ max_date: string | null }>(
      db.prepare(`SELECT MAX(date) AS max_date FROM transactions WHERE workspace = 'demo'`).get() as
        | Record<string, unknown>
        | undefined,
    );
    if (latestRow?.max_date) {
      return {
        month: latestRow.max_date.slice(0, 7),
        asOfDate: latestRow.max_date,
      };
    }
    return { month: '2026-12', asOfDate: '2026-12-11' };
  }

  const today = new Date().toISOString().slice(0, 10);
  return { month: today.slice(0, 7), asOfDate: today };
}

const bucketSchema = z.enum(['needs', 'wants', 'savings', 'income', 'transfer']);
const cadenceSchema = z.enum(['weekly', 'biweekly', 'monthly', 'quarterly', 'annual']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const upsertSalarySchema = z.object({
  name: z.string().trim().min(1).max(120),
  payFrequency: z.enum(['weekly', 'biweekly', 'semimonthly', 'monthly']),
  grossPerPay: z.number().finite().min(0),
  netPerPay: z.number().finite().min(0),
  deductions: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().trim().min(1).max(120),
      amount: z.number().finite().min(0),
      kind: z.enum(['tax', 'statutory', 'benefit', 'retirement_match', 'other']),
      isEmployerMatch: z.boolean().optional(),
    }),
  ),
  employerMatchPerPay: z.number().finite().min(0).optional(),
  province: z.string().trim().min(2).max(20).optional().default('QC'),
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(100),
  bucket: bucketSchema,
  parentId: z.string().min(1).nullable().optional(),
  monthlyLimit: z.number().finite().min(0),
  color: z.string().trim().min(3).max(32).optional().default('#14634B'),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

const updateCategorySchema = createCategorySchema.partial();

const createRecurringSchema = z.object({
  name: z.string().trim().min(1).max(120),
  merchant: z.string().trim().min(1).max(120),
  amount: z.number().finite().positive(),
  isIncome: z.boolean().optional().default(false),
  cadence: cadenceSchema,
  category: z.string().trim().min(1).max(100),
  bucket: bucketSchema,
  nextDueDate: isoDateSchema,
  accountId: z.string().min(1).nullable().optional(),
  active: z.boolean().optional().default(true),
});

const updateRecurringSchema = createRecurringSchema.partial();

const createGoalSchema = z.object({
  name: z.string().trim().min(1).max(120),
  targetAmount: z.number().finite().positive(),
  currentAmount: z.number().finite().min(0).optional().default(0),
  monthlyContribution: z.number().finite().min(0).optional().default(0),
  targetDate: isoDateSchema.nullable().optional(),
  linkedAccountId: z.string().min(1).nullable().optional(),
  priority: z.number().int().min(1).max(1000).optional().default(1),
});

const updateGoalSchema = createGoalSchema.partial();

export function createBudgetRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const requestedMonth = typeof req.query.month === 'string' ? req.query.month : undefined;
    const { month, asOfDate } = resolveBudgetMonthAndAsOf(db, workspace, requestedMonth);

    const salaryRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const salaryProfile = salaryRow ? mapSalaryProfileRow(salaryRow) : null;
    const salarySummary = computeSalarySummary(salaryProfile);

    const categories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM budget_categories WHERE workspace = ? ORDER BY sort_order ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapBudgetCategoryRow);

    const transactions = normalizeRows<Record<string, unknown>>(
      db.prepare(`SELECT * FROM transactions WHERE workspace = ?`).all(workspace) as Record<
        string,
        unknown
      >[],
    ).map(mapTransactionRow);

    const rawExcludeAudit =
      typeof req.query.excludeAudit === 'string' ? req.query.excludeAudit : '';
    const excludedAuditTags = new Set<string>(
      rawExcludeAudit
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s === 'remove' || s === 'review'),
    );
    const effectiveTransactions =
      excludedAuditTags.size > 0
        ? transactions.filter((tx) => !tx.auditTag || !excludedAuditTags.has(tx.auditTag))
        : transactions;

    const budgetSummary = computeMonthlyBudgetSummary(
      effectiveTransactions,
      categories,
      month,
      asOfDate,
    );

    const recurringItems = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM recurring_items WHERE workspace = ? ORDER BY next_due_date ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapRecurringItemRow);

    const monthlyRecurringTotalCad = round2(
      recurringItems
        .filter((r) => r.active && !r.isIncome)
        .reduce((sum, r) => sum + recurringToMonthlyCad(r), 0),
    );

    const savingsGoals = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM savings_goals WHERE workspace = ? ORDER BY priority ASC, created_at ASC`)
        .all(workspace) as Record<string, unknown>[],
    ).map(mapSavingsGoalRow);

    const customRangeMatch = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(month);
    const isYtdPeriod = !customRangeMatch && /^\d{4}-YTD$/i.test(month);
    const isYearPeriod = !customRangeMatch && /^\d{4}$/.test(month);
    const periodPrefix = isYearPeriod || isYtdPeriod ? `${month.slice(0, 4)}-` : month;
    const auditSummary = transactions
      .filter((tx) => {
        if (tx.isTransfer || tx.bucket === 'transfer' || tx.amountCad >= 0) return false;
        if (customRangeMatch) {
          return tx.date >= customRangeMatch[1]! && tx.date <= customRangeMatch[2]!;
        }
        if (!tx.date.startsWith(periodPrefix)) return false;
        if (isYtdPeriod && tx.date > asOfDate) return false;
        return true;
      })
      .reduce(
        (acc, tx) => {
          const absCad = Math.abs(tx.amountCad);
          if (tx.auditTag === 'remove') {
            acc.removeCad = round2(acc.removeCad + absCad);
            acc.removeCount += 1;
          } else if (tx.auditTag === 'review') {
            acc.reviewCad = round2(acc.reviewCad + absCad);
            acc.reviewCount += 1;
          } else if (tx.auditTag === 'okay') {
            acc.okayCad = round2(acc.okayCad + absCad);
            acc.okayCount += 1;
          }
          return acc;
        },
        { removeCad: 0, removeCount: 0, reviewCad: 0, reviewCount: 0, okayCad: 0, okayCount: 0 },
      );

    const response: BudgetOverviewResponse = {
      month,
      salaryProfile,
      monthlyGrossCad: salarySummary.monthlyGrossCad,
      monthlyNetIncomeCad: salarySummary.monthlyNetCad,
      actualIncomeThisMonthCad: budgetSummary.actualIncomeCad,
      totalSpentThisMonthCad: budgetSummary.totalSpentCad,
      totalBudgetedCad: budgetSummary.totalBudgetedCad,
      bucketBreakdown: budgetSummary.bucketBreakdown,
      categories: budgetSummary.categories,
      recurringItems,
      monthlyRecurringTotalCad,
      savingsGoals,
      auditSummary,
    };

    res.json(response);
  });

  router.put('/salary', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = upsertSalarySchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const employerMatchSum = body.deductions
      .filter((d) => d.isEmployerMatch || d.kind === 'retirement_match')
      .reduce((sum, d) => sum + d.amount, 0);
    const employerMatchPerPay =
      body.employerMatchPerPay !== undefined ? body.employerMatchPerPay : round2(employerMatchSum);

    const existing = normalizeRow<{ id: string }>(
      db
        .prepare(`SELECT id FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(workspace) as Record<string, unknown> | undefined,
    );

    const id = existing?.id ?? crypto.randomUUID();
    if (existing) {
      db.prepare(
        `UPDATE salary_profiles
         SET name = ?,
             pay_frequency = ?,
             gross_per_pay = ?,
             net_per_pay = ?,
             deductions_json = ?,
             employer_match_per_pay = ?,
             province = ?,
             updated_at = ?
         WHERE id = ? AND workspace = ?`,
      ).run(
        body.name,
        body.payFrequency,
        body.grossPerPay,
        body.netPerPay,
        JSON.stringify(body.deductions),
        employerMatchPerPay,
        body.province,
        nowIso,
        id,
        workspace,
      );
    } else {
      db.prepare(
        `INSERT INTO salary_profiles (
           id, workspace, name, pay_frequency, gross_per_pay, net_per_pay,
           deductions_json, employer_match_per_pay, province, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        workspace,
        body.name,
        body.payFrequency,
        body.grossPerPay,
        body.netPerPay,
        JSON.stringify(body.deductions),
        employerMatchPerPay,
        body.province,
        nowIso,
      );
    }

    const updated = mapSalaryProfileRow(
      normalizeRow(
        db.prepare(`SELECT * FROM salary_profiles WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    res.json({ salaryProfile: updated });
  });

  router.post('/categories', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createCategorySchema.parse(req.body);

    const dup = db
      .prepare(`SELECT id FROM budget_categories WHERE workspace = ? AND LOWER(name) = LOWER(?)`)
      .get(workspace, body.name);
    if (dup) {
      throw new HttpError(409, 'CATEGORY_EXISTS', `Budget category "${body.name}" already exists`);
    }

    const parentId = body.parentId ?? null;
    if (parentId) {
      const parentRow = normalizeRow<Record<string, unknown>>(
        db
          .prepare(`SELECT * FROM budget_categories WHERE id = ? AND workspace = ?`)
          .get(parentId, workspace) as Record<string, unknown> | undefined,
      );
      if (!parentRow) {
        throw new HttpError(404, 'PARENT_CATEGORY_NOT_FOUND', 'Parent category not found');
      }
      if (parentRow.parent_id) {
        throw new HttpError(
          400,
          'INVALID_PARENT',
          'Subcategories can only be nested under main categories',
        );
      }
    }

    const maxSortRow = normalizeRow<{ max_sort: number | null }>(
      db
        .prepare(`SELECT MAX(sort_order) AS max_sort FROM budget_categories WHERE workspace = ?`)
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const sortOrder = body.sortOrder ?? Number(maxSortRow?.max_sort ?? 0) + 1;

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO budget_categories (
         id, workspace, name, bucket, parent_id, monthly_limit, color, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.bucket,
      parentId,
      body.monthlyLimit,
      body.color,
      sortOrder,
      nowIso,
      nowIso,
    );

    const category = mapBudgetCategoryRow(
      normalizeRow(
        db.prepare(`SELECT * FROM budget_categories WHERE id = ?`).get(id) as Record<
          string,
          unknown
        >,
      )!,
    );
    res.status(201).json({ category });
  });

  router.patch('/categories/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateCategorySchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM budget_categories WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Budget category not found');
    }
    const existing = mapBudgetCategoryRow(existingRow);

    if (body.name && body.name.toLowerCase() !== existing.name.toLowerCase()) {
      const dup = db
        .prepare(
          `SELECT id FROM budget_categories WHERE workspace = ? AND LOWER(name) = LOWER(?) AND id != ?`,
        )
        .get(workspace, body.name, id);
      if (dup) {
        throw new HttpError(409, 'CATEGORY_EXISTS', `Budget category "${body.name}" already exists`);
      }
    }

    const nextParentId =
      body.parentId !== undefined ? body.parentId : (existing.parentId ?? null);
    if (nextParentId) {
      if (nextParentId === id) {
        throw new HttpError(400, 'INVALID_PARENT', 'A category cannot be its own parent');
      }
      const parentRow = normalizeRow<Record<string, unknown>>(
        db
          .prepare(`SELECT * FROM budget_categories WHERE id = ? AND workspace = ?`)
          .get(nextParentId, workspace) as Record<string, unknown> | undefined,
      );
      if (!parentRow) {
        throw new HttpError(404, 'PARENT_CATEGORY_NOT_FOUND', 'Parent category not found');
      }
      if (parentRow.parent_id) {
        throw new HttpError(
          400,
          'INVALID_PARENT',
          'Subcategories can only be nested under main categories',
        );
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE budget_categories
       SET name = ?, bucket = ?, parent_id = ?, monthly_limit = ?, color = ?, sort_order = ?, updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.name ?? existing.name,
      body.bucket ?? existing.bucket,
      nextParentId,
      body.monthlyLimit ?? existing.monthlyLimit,
      body.color ?? existing.color,
      body.sortOrder ?? existing.sortOrder,
      nowIso,
      id,
      workspace,
    );

    const category = mapBudgetCategoryRow(
      normalizeRow(
        db.prepare(`SELECT * FROM budget_categories WHERE id = ?`).get(id) as Record<
          string,
          unknown
        >,
      )!,
    );
    res.json({ category });
  });

  router.delete('/categories/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    db.prepare(`DELETE FROM budget_categories WHERE parent_id = ? AND workspace = ?`).run(
      id,
      workspace,
    );
    const result = db
      .prepare(`DELETE FROM budget_categories WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Budget category not found');
    }
    res.json({ ok: true, id });
  });

  router.post('/recurring', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createRecurringSchema.parse(req.body);

    if (body.accountId) {
      const acc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.accountId, workspace);
      if (!acc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO recurring_items (
         id, workspace, name, merchant, amount, is_income, cadence, category, bucket,
         next_due_date, last_seen_date, account_id, active, auto_detected, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.merchant,
      body.amount,
      body.isIncome ? 1 : 0,
      body.cadence,
      body.category,
      body.bucket,
      body.nextDueDate,
      body.accountId ?? null,
      body.active ? 1 : 0,
      nowIso,
      nowIso,
    );

    const item = mapRecurringItemRow(
      normalizeRow(
        db.prepare(`SELECT * FROM recurring_items WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    res.status(201).json({ item });
  });

  router.post('/recurring/auto-detect', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const transactions = normalizeRows<Record<string, unknown>>(
      db.prepare(`SELECT * FROM transactions WHERE workspace = ?`).all(workspace) as Record<
        string,
        unknown
      >[],
    ).map(mapTransactionRow);

    const candidates = detectRecurringTransactions(transactions);
    const existingItems = normalizeRows<Record<string, unknown>>(
      db.prepare(`SELECT * FROM recurring_items WHERE workspace = ?`).all(workspace) as Record<
        string,
        unknown
      >[],
    ).map(mapRecurringItemRow);

    const existingByKey = new Map<string, RecurringItem>();
    for (const item of existingItems) {
      const key = `${normalizeMerchantKey(item.merchant || item.name)}::${item.isIncome ? 'in' : 'out'}`;
      existingByKey.set(key, item);
    }

    const nowIso = new Date().toISOString();
    const detected: RecurringItem[] = [];
    let addedCount = 0;

    runInTransaction(db, () => {
      const insertStmt = db.prepare(
        `INSERT INTO recurring_items (
           id, workspace, name, merchant, amount, is_income, cadence, category, bucket,
           next_due_date, last_seen_date, account_id, active, auto_detected, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
      );

      for (const c of candidates) {
        const key = `${c.normalizedMerchant}::${c.isIncome ? 'in' : 'out'}`;
        const existing = existingByKey.get(key);
        if (existing) {
          detected.push(existing);
          continue;
        }

        const id = crypto.randomUUID();
        insertStmt.run(
          id,
          workspace,
          c.name,
          c.merchant,
          c.amount,
          c.isIncome ? 1 : 0,
          c.cadence,
          c.category,
          c.bucket,
          c.nextDueDate,
          c.lastSeenDate,
          c.accountId ?? null,
          nowIso,
          nowIso,
        );

        const created = mapRecurringItemRow(
          normalizeRow(
            db.prepare(`SELECT * FROM recurring_items WHERE id = ?`).get(id) as Record<
              string,
              unknown
            >,
          )!,
        );
        existingByKey.set(key, created);
        detected.push(created);
        addedCount += 1;
      }
    });

    const response: AutoDetectRecurringResponse = {
      detected,
      addedCount,
    };
    res.json(response);
  });

  router.patch('/recurring/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateRecurringSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM recurring_items WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'RECURRING_NOT_FOUND', 'Recurring item not found');
    }
    const existing = mapRecurringItemRow(existingRow);

    if (body.accountId) {
      const acc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.accountId, workspace);
      if (!acc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE recurring_items
       SET name = ?,
           merchant = ?,
           amount = ?,
           is_income = ?,
           cadence = ?,
           category = ?,
           bucket = ?,
           next_due_date = ?,
           account_id = ?,
           active = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.name ?? existing.name,
      body.merchant ?? existing.merchant,
      body.amount ?? existing.amount,
      body.isIncome !== undefined ? (body.isIncome ? 1 : 0) : existing.isIncome ? 1 : 0,
      body.cadence ?? existing.cadence,
      body.category ?? existing.category,
      body.bucket ?? existing.bucket,
      body.nextDueDate ?? existing.nextDueDate,
      body.accountId !== undefined ? body.accountId : existing.accountId,
      body.active !== undefined ? (body.active ? 1 : 0) : existing.active ? 1 : 0,
      nowIso,
      id,
      workspace,
    );

    const item = mapRecurringItemRow(
      normalizeRow(
        db.prepare(`SELECT * FROM recurring_items WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    res.json({ item });
  });

  router.delete('/recurring/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const result = db
      .prepare(`DELETE FROM recurring_items WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'RECURRING_NOT_FOUND', 'Recurring item not found');
    }
    res.json({ ok: true, id });
  });

  router.post('/goals', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createGoalSchema.parse(req.body);

    if (body.linkedAccountId) {
      const acc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.linkedAccountId, workspace);
      if (!acc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO savings_goals (
         id, workspace, name, target_amount, current_amount, monthly_contribution,
         target_date, linked_account_id, priority, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.targetAmount,
      body.currentAmount,
      body.monthlyContribution,
      body.targetDate ?? null,
      body.linkedAccountId ?? null,
      body.priority,
      nowIso,
      nowIso,
    );

    const goal = mapSavingsGoalRow(
      normalizeRow(
        db.prepare(`SELECT * FROM savings_goals WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    res.status(201).json({ goal });
  });

  router.patch('/goals/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateGoalSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM savings_goals WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'GOAL_NOT_FOUND', 'Savings goal not found');
    }
    const existing = mapSavingsGoalRow(existingRow);

    if (body.linkedAccountId) {
      const acc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.linkedAccountId, workspace);
      if (!acc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE savings_goals
       SET name = ?,
           target_amount = ?,
           current_amount = ?,
           monthly_contribution = ?,
           target_date = ?,
           linked_account_id = ?,
           priority = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.name ?? existing.name,
      body.targetAmount ?? existing.targetAmount,
      body.currentAmount ?? existing.currentAmount,
      body.monthlyContribution ?? existing.monthlyContribution,
      body.targetDate !== undefined ? body.targetDate : existing.targetDate,
      body.linkedAccountId !== undefined ? body.linkedAccountId : existing.linkedAccountId,
      body.priority ?? existing.priority,
      nowIso,
      id,
      workspace,
    );

    const goal = mapSavingsGoalRow(
      normalizeRow(
        db.prepare(`SELECT * FROM savings_goals WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    res.json({ goal });
  });

  router.delete('/goals/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const result = db
      .prepare(`DELETE FROM savings_goals WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'GOAL_NOT_FOUND', 'Savings goal not found');
    }
    res.json({ ok: true, id });
  });

  return router;
}
