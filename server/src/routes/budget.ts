import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import { getAuthenticatedUser } from '../middleware/pinAuth.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { mapTransactionRow } from './transactions.js';
import { loadWorkspaceAccountsAndSummary, round2 } from './accounts.js';
import { getLocalIsoDate, HttpError, readSetting, resolveWorkspace } from './system.js';
import {
  computeCategoryAvailableCad,
  computeCategoryRollover,
  computeGoalPace,
  computeMonthlyBudgetSummary,
  computeReadyToAssign,
  computeSalarySummary,
  DEFAULT_BUDGET_SPLIT,
  detectRecurringTransactions,
} from '@shared/analytics/budget';
import {
  applyRulesToWorkspace,
  getWorkspaceRules,
  mapRuleRow,
} from '../services/categorizer.js';
import type {
  BudgetCategory,
  BudgetSplitConfig,
  PayFrequency,
  ProvinceCode,
  RecurringCadence,
  RecurringItem,
  SalaryDeduction,
  SalaryProfile,
  SavingsGoal,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type {
  ApplyRulesResponse,
  AutoDetectRecurringResponse,
  BudgetCategoryStatus,
  BudgetOverviewResponse,
  BudgetSixMonthTrendPoint,
  BudgetSplitResponse,
  CopyMonthLimitsResponse,
  MarkRecurringPaidResponse,
  MoveBudgetMoneyResponse,
  RecurringBill,
  RuleResponse,
  RulesListResponse,
} from '@shared/types/api';

const PROVINCE_CODES = [
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
] as const satisfies readonly ProvinceCode[];

const VALID_PROVINCE_SET = new Set<string>(PROVINCE_CODES);

export function normalizeProvinceCode(raw: unknown): ProvinceCode | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return VALID_PROVINCE_SET.has(upper) ? (upper as ProvinceCode) : null;
}

export function resolveWorkspaceProvince(
  db: DatabaseSync,
  workspace: Workspace,
  userId?: string | null,
  salaryProvinceFallback?: string | null,
): ProvinceCode {
  const wsPref = normalizeProvinceCode(readSetting(db, `province:${workspace}`));
  if (wsPref) {
    return wsPref;
  }

  let userProvince: ProvinceCode | null = null;
  if (workspace !== 'demo' && userId) {
    const row = normalizeRow<{ province: string | null }>(
      db.prepare(`SELECT province FROM users WHERE id = ?`).get(userId) as
        | Record<string, unknown>
        | undefined,
    );
    userProvince = normalizeProvinceCode(row?.province);
    if (userProvince && userProvince !== 'QC') {
      return userProvince;
    }
  }

  if (workspace !== 'demo') {
    const globalPref = normalizeProvinceCode(readSetting(db, 'province'));
    if (globalPref) {
      return globalPref;
    }
  }

  const salaryPref = normalizeProvinceCode(salaryProvinceFallback);
  if (salaryPref) {
    return salaryPref;
  }

  return userProvince ?? 'QC';
}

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
    province: normalizeProvinceCode(row.province) ?? 'QC',
    updatedAt: String(row.updated_at),
  };
}

function mapBudgetCategoryRow(
  row: Record<string, unknown>,
): BudgetCategory & { rolloverEnabled: boolean } {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    bucket: row.bucket as TransactionBucket,
    parentId: row.parent_id ? String(row.parent_id) : null,
    monthlyLimit: Number(row.monthly_limit),
    rolloverEnabled: Boolean(row.rollover_enabled),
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

function enrichRecurringBill(item: RecurringItem, asOfDate: string): RecurringBill {
  const dueMs = Date.parse(`${item.nextDueDate}T00:00:00Z`);
  const refMs = Date.parse(`${asOfDate}T00:00:00Z`);
  const daysUntilDue =
    Number.isFinite(dueMs) && Number.isFinite(refMs)
      ? Math.round((dueMs - refMs) / 86_400_000)
      : 0;
  const isOverdue = item.active && daysUntilDue < 0;
  const isDueWithin14Days = item.active && daysUntilDue >= 0 && daysUntilDue <= 14;
  return {
    ...item,
    daysUntilDue,
    isOverdue,
    isDueWithin14Days,
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonthsIso(isoDate: string, months: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthZero = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDay);
  return `${targetYear}-${String(targetMonthZero + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

function advanceIsoDateByCadence(isoDate: string, cadence: RecurringCadence): string {
  switch (cadence) {
    case 'weekly':
      return addDaysIso(isoDate, 7);
    case 'biweekly':
      return addDaysIso(isoDate, 14);
    case 'monthly':
      return addMonthsIso(isoDate, 1);
    case 'quarterly':
      return addMonthsIso(isoDate, 3);
    case 'annual':
      return addMonthsIso(isoDate, 12);
  }
}

function mapSavingsGoalRow(
  row: Record<string, unknown>,
  linkedAccountBalanceCad: number | null = null,
  asOfDate?: string,
): SavingsGoal {
  const targetAmount = Number(row.target_amount);
  const currentAmount = Number(row.current_amount);
  const monthlyContribution = Number(row.monthly_contribution);
  const targetDate = row.target_date ? String(row.target_date) : null;
  const linkedAccountId = row.linked_account_id ? String(row.linked_account_id) : null;
  const autoSyncBalance = Boolean(row.auto_sync_balance);

  const pace = computeGoalPace({
    targetAmount,
    currentAmount,
    monthlyContribution,
    targetDate,
    linkedAccountId,
    autoSyncBalance,
    linkedAccountBalanceCad,
    asOfDate,
  });

  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    targetAmount,
    currentAmount,
    monthlyContribution,
    targetDate,
    linkedAccountId,
    autoSyncBalance,
    linkedAccountBalanceCad,
    projectedHitDate: pace.projectedHitDate,
    neededThisMonthCad: pace.neededThisMonthCad,
    remainingAmountCad: pace.remainingAmountCad,
    progressPct: pace.progressPct,
    isOnTrack: pace.isOnTrack,
    paceStatus: pace.paceStatus,
    priority: Number(row.priority),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function loadAccountBalancesCadById(
  db: DatabaseSync,
  workspace: Workspace,
  fxRate: number,
): Map<string, number> {
  const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
  const balances = new Map<string, number>();
  for (const acc of accountsSummary) {
    balances.set(acc.id, round2(acc.totalValueCad));
  }
  return balances;
}

function loadWorkspaceBudgetSplit(
  db: DatabaseSync,
  workspace: Workspace,
): { split: BudgetSplitConfig; isDefault: boolean; updatedAt: string | null } {
  const row = normalizeRow<{ value: string; updated_at: string }>(
    db
      .prepare(`SELECT value, updated_at FROM app_settings WHERE key = ?`)
      .get(`budget_split:${workspace}`) as Record<string, unknown> | undefined,
  );
  if (!row?.value) {
    return {
      split: { ...DEFAULT_BUDGET_SPLIT },
      isDefault: true,
      updatedAt: null,
    };
  }
  try {
    const parsed = JSON.parse(row.value) as Partial<BudgetSplitConfig>;
    const needs = Number(parsed.needs);
    const wants = Number(parsed.wants);
    const savings = Number(parsed.savings);
    if (
      [needs, wants, savings].every((n) => Number.isFinite(n) && n >= 0 && n <= 100) &&
      Math.abs(needs + wants + savings - 100) < 0.05
    ) {
      return {
        split: {
          needs: round2(needs),
          wants: round2(wants),
          savings: round2(savings),
        },
        isDefault: false,
        updatedAt: row.updated_at ? String(row.updated_at) : null,
      };
    }
  } catch {
    // Fall back to default 50/30/20 split
  }
  return {
    split: { ...DEFAULT_BUDGET_SPLIT },
    isDefault: true,
    updatedAt: null,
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
    const today = getLocalIsoDate();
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

  const today = getLocalIsoDate();
  return { month: today.slice(0, 7), asOfDate: today };
}

const bucketSchema = z.enum(['needs', 'wants', 'savings', 'income', 'transfer']);
const cadenceSchema = z.enum(['weekly', 'biweekly', 'monthly', 'quarterly', 'annual']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const provinceCodeSchema = z
  .string()
  .trim()
  .refine((val) => VALID_PROVINCE_SET.has(val.toUpperCase()), {
    message: 'Province must be a valid Canadian province or territory code',
  })
  .transform((val) => val.toUpperCase() as ProvinceCode);

const budgetSplitSchema = z
  .object({
    needs: z.number().finite().min(0).max(100),
    wants: z.number().finite().min(0).max(100),
    savings: z.number().finite().min(0).max(100),
  })
  .refine((val) => Math.abs(val.needs + val.wants + val.savings - 100) <= 0.01, {
    message: 'Budget split percentages (needs + wants + savings) must sum to 100',
  });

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
  province: provinceCodeSchema.optional(),
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(100),
  bucket: bucketSchema,
  parentId: z.string().min(1).nullable().optional(),
  monthlyLimit: z.number().finite().min(0),
  rolloverEnabled: z.boolean().optional().default(false),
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
  autoSyncBalance: z.boolean().optional(),
  auto_sync_balance: z.boolean().optional(),
  priority: z.number().int().min(1).max(1000).optional().default(1),
});

const updateGoalSchema = createGoalSchema.partial();

const yearMonthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;

const setCategoryMonthLimitSchema = z.object({
  month: z.string().regex(yearMonthRegex, 'Expected YYYY-MM format'),
  monthlyLimit: z.number().finite().min(0).max(1_000_000),
  applyAsDefault: z.boolean().optional(),
});

const copyMonthLimitsSchema = z.object({
  fromMonth: z.string().regex(yearMonthRegex, 'Expected YYYY-MM format'),
  toMonth: z.string().regex(yearMonthRegex, 'Expected YYYY-MM format'),
});

const moveMoneySchema = z.object({
  month: z.string().regex(yearMonthRegex, 'Expected YYYY-MM format'),
  fromCategoryId: z.string().min(1),
  toCategoryId: z.string().min(1),
  amount: z.number().finite().positive(),
});

const ruleMatchTypeSchema = z.enum(['contains', 'starts_with', 'regex']);

const createRuleSchema = z.object({
  pattern: z.string().trim().min(1).max(200),
  matchType: ruleMatchTypeSchema.optional().default('contains'),
  category: z.string().trim().min(1).max(100),
  bucket: bucketSchema,
  merchantOverride: z.string().trim().max(120).nullable().optional(),
  cleanPayee: z.string().trim().max(120).nullable().optional(),
  splitPct: z.number().finite().min(0.01).max(100).nullable().optional(),
  sharedLabel: z.string().trim().max(80).nullable().optional(),
  isShared: z.boolean().optional().default(false),
  isTransfer: z.boolean().optional().default(false),
  priority: z.number().int().min(0).max(10000).optional().default(0),
  enabled: z.boolean().optional().default(true),
});

const updateRuleSchema = createRuleSchema.partial();

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [yStr, mStr] = ym.split('-');
  const total = Number(yStr) * 12 + (Number(mStr) - 1) + deltaMonths;
  const targetYear = Math.floor(total / 12);
  const targetMonth = (((total % 12) + 12) % 12) + 1;
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
}

function formatMonthShortLabel(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const mIdx = Number(mStr) - 1;
  const shortMonth = SHORT_MONTH_NAMES[mIdx] ?? ym;
  return `${shortMonth} '${yStr.slice(-2)}`;
}

function loadMonthLimitOverrides(
  db: DatabaseSync,
  workspace: Workspace,
): Map<string, Map<string, number>> {
  // key: month -> (categoryId -> monthlyLimit)
  const byMonth = new Map<string, Map<string, number>>();
  const rows = normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT category_id, month, monthly_limit FROM budget_category_limits WHERE workspace = ?`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  for (const row of rows) {
    const m = String(row.month);
    const catId = String(row.category_id);
    const limit = Number(row.monthly_limit) || 0;
    let catMap = byMonth.get(m);
    if (!catMap) {
      catMap = new Map<string, number>();
      byMonth.set(m, catMap);
    }
    catMap.set(catId, limit);
  }
  return byMonth;
}

function applyMonthOverrides(
  categories: BudgetCategory[],
  month: string,
  overridesByMonth: Map<string, Map<string, number>>,
): BudgetCategory[] {
  const catMap = overridesByMonth.get(month);
  if (!catMap || catMap.size === 0) return categories;
  return categories.map((cat) => {
    const override = catMap.get(cat.id);
    return override !== undefined ? { ...cat, monthlyLimit: override } : cat;
  });
}

function listMonthsInRange(startYm: string, endYm: string): string[] {
  const result: string[] = [];
  let cursor = startYm;
  let guard = 0;
  while (cursor <= endYm && guard < 120) {
    result.push(cursor);
    cursor = shiftYearMonth(cursor, 1);
    guard += 1;
  }
  return result;
}

export function createBudgetRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const requestedMonth = typeof req.query.month === 'string' ? req.query.month : undefined;
    const { month, asOfDate } = resolveBudgetMonthAndAsOf(db, workspace, requestedMonth);

    const salaryRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const salaryProfile = salaryRow ? mapSalaryProfileRow(salaryRow) : null;
    const salarySummary = computeSalarySummary(salaryProfile);

    const baseCategories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM budget_categories WHERE workspace = ? ORDER BY sort_order ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapBudgetCategoryRow);

    const overridesByMonth = loadMonthLimitOverrides(db, workspace);

    const customRangeMatch = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(month);
    const isYtdPeriod = !customRangeMatch && /^\d{4}-YTD$/i.test(month);
    const isYearPeriod = !customRangeMatch && /^\d{4}$/.test(month);
    const isSingleMonth = yearMonthRegex.test(month);

    let effectiveCategories = baseCategories;
    const overrideFlags = new Map<string, boolean>();
    if (isSingleMonth) {
      const catMap = overridesByMonth.get(month);
      effectiveCategories = baseCategories.map((cat) => {
        const override = catMap?.get(cat.id);
        if (override !== undefined) {
          overrideFlags.set(cat.id, true);
          return { ...cat, monthlyLimit: override };
        }
        return cat;
      });
    } else if (isYearPeriod || isYtdPeriod) {
      const yearStr = month.slice(0, 4);
      const endYm = isYtdPeriod ? asOfDate.slice(0, 7) : `${yearStr}-12`;
      const includedMonths = listMonthsInRange(`${yearStr}-01`, endYm);
      if (includedMonths.length > 0) {
        effectiveCategories = baseCategories.map((cat) => {
          let sum = 0;
          let hasAny = false;
          for (const m of includedMonths) {
            const ov = overridesByMonth.get(m)?.get(cat.id);
            if (ov !== undefined) {
              hasAny = true;
              sum += ov;
            } else {
              sum += cat.monthlyLimit;
            }
          }
          if (hasAny) {
            overrideFlags.set(cat.id, true);
            return { ...cat, monthlyLimit: round2(sum / includedMonths.length) };
          }
          return cat;
        });
      }
    }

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

    const { split: budgetSplit } = loadWorkspaceBudgetSplit(db, workspace);

    const budgetSummary = computeMonthlyBudgetSummary(
      effectiveTransactions,
      effectiveCategories,
      month,
      asOfDate,
      budgetSplit,
    );

    // Determine anchor month for MoM deltas, rollover, and 6-month trend
    const anchorMonth = isSingleMonth
      ? month
      : customRangeMatch
        ? customRangeMatch[2]!.slice(0, 7)
        : isYearPeriod
          ? `${month.slice(0, 4)}-12`
          : asOfDate.slice(0, 7);

    const prevMonth = shiftYearMonth(anchorMonth, -1);
    const prevMonthSummary = computeMonthlyBudgetSummary(
      effectiveTransactions,
      applyMonthOverrides(baseCategories, prevMonth, overridesByMonth),
      prevMonth,
      asOfDate,
      budgetSplit,
    );
    const prevSpentByCatId = new Map<string, number>();
    for (const prevCat of prevMonthSummary.categories) {
      prevSpentByCatId.set(prevCat.id, prevCat.spentCad);
    }

    const rolloverEnabledByCatId = new Map<string, boolean>();
    for (const cat of baseCategories) {
      rolloverEnabledByCatId.set(cat.id, Boolean(cat.rolloverEnabled));
    }

    const rolloverByCatId = new Map<string, number>();
    if (isSingleMonth) {
      let earliestTxMonth: string | null = null;
      for (const tx of effectiveTransactions) {
        const ym = tx.date.slice(0, 7);
        if (yearMonthRegex.test(ym) && (!earliestTxMonth || ym < earliestTxMonth)) {
          earliestTxMonth = ym;
        }
      }
      const twelveMonthsBack = shiftYearMonth(anchorMonth, -12);
      const startRolloverMonth =
        earliestTxMonth && earliestTxMonth < anchorMonth
          ? earliestTxMonth < twelveMonthsBack
            ? twelveMonthsBack
            : earliestTxMonth
          : prevMonth;

      const rolloverMonths = listMonthsInRange(startRolloverMonth, prevMonth);
      for (const rm of rolloverMonths) {
        const rmSummary =
          rm === prevMonth
            ? prevMonthSummary
            : computeMonthlyBudgetSummary(
                effectiveTransactions,
                applyMonthOverrides(baseCategories, rm, overridesByMonth),
                rm,
                asOfDate,
                budgetSplit,
              );
        for (const rmCat of rmSummary.categories) {
          const priorLimitCad = round2(rmCat.spentCad + rmCat.remainingCad);
          const nextRollover = computeCategoryRollover({
            rolloverEnabled: Boolean(rolloverEnabledByCatId.get(rmCat.id)),
            priorLimitCad,
            priorSpentCad: rmCat.spentCad,
            priorRolloverInCad: rolloverByCatId.get(rmCat.id) ?? 0,
          });
          rolloverByCatId.set(rmCat.id, nextRollover);
        }
      }
    }

    const enrichedCategories: BudgetCategoryStatus[] = budgetSummary.categories.map((cat) => {
      const prevSpent = round2(prevSpentByCatId.get(cat.id) ?? 0);
      const momDeltaPct =
        prevSpent > 0 ? round2(((cat.spentCad - prevSpent) / prevSpent) * 100) : null;
      const rolloverEnabled = Boolean(rolloverEnabledByCatId.get(cat.id));
      const rolloverInCad = isSingleMonth ? round2(rolloverByCatId.get(cat.id) ?? 0) : 0;
      const assignedCad = round2(cat.spentCad + cat.remainingCad);
      const availableCad = computeCategoryAvailableCad(assignedCad, cat.spentCad, rolloverInCad);
      return {
        ...cat,
        hasLimitOverride: Boolean(overrideFlags.get(cat.id)),
        prevMonthSpentCad: prevSpent,
        momDeltaPct,
        rolloverEnabled,
        rolloverInCad,
        assignedCad,
        availableCad,
      };
    });

    const totalRolloverInCad = round2(
      enrichedCategories
        .filter((c) => !c.parentId)
        .reduce((sum, c) => sum + (c.rolloverInCad ?? 0), 0),
    );

    const monthlyIncomeForAssign =
      budgetSummary.actualIncomeCad > 0
        ? budgetSummary.actualIncomeCad
        : salarySummary.monthlyNetCad;
    const readyToAssignSummary = computeReadyToAssign(
      monthlyIncomeForAssign,
      budgetSummary.totalBudgetedCad,
    );

    const sixMonthTrend: BudgetSixMonthTrendPoint[] = [];
    for (let offset = -5; offset <= 0; offset += 1) {
      const trendYm = shiftYearMonth(anchorMonth, offset);
      const trendCats = applyMonthOverrides(baseCategories, trendYm, overridesByMonth);
      const trendSummary = computeMonthlyBudgetSummary(
        effectiveTransactions,
        trendCats,
        trendYm,
        asOfDate,
        budgetSplit,
      );
      sixMonthTrend.push({
        month: trendYm,
        label: formatMonthShortLabel(trendYm),
        budgetedCad: round2(trendSummary.totalBudgetedCad),
        spentCad: round2(trendSummary.totalSpentCad),
      });
    }

    const rawRecurringItems = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM recurring_items WHERE workspace = ? ORDER BY next_due_date ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapRecurringItemRow);

    const recurringItems: RecurringBill[] = rawRecurringItems.map((item) =>
      enrichRecurringBill(item, asOfDate),
    );

    const upcomingItems = recurringItems.filter(
      (r) => r.active && !r.isIncome && (r.isDueWithin14Days || r.isOverdue),
    );
    const upcoming14Days = {
      items: upcomingItems,
      totalCad: round2(upcomingItems.reduce((sum, r) => sum + r.amount, 0)),
      count: upcomingItems.length,
    };

    const monthlyRecurringTotalCad = round2(
      recurringItems
        .filter((r) => r.active && !r.isIncome)
        .reduce((sum, r) => sum + recurringToMonthlyCad(r), 0),
    );

    const accountBalances = loadAccountBalancesCadById(db, workspace, fxRate);
    const rawGoalRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM savings_goals WHERE workspace = ? ORDER BY priority ASC, created_at ASC`)
        .all(workspace) as Record<string, unknown>[],
    );
    const updateGoalAmountStmt = db.prepare(
      `UPDATE savings_goals SET current_amount = ?, updated_at = ? WHERE id = ? AND workspace = ?`,
    );
    const syncNowIso = new Date().toISOString();
    const savingsGoals: SavingsGoal[] = rawGoalRows.map((row) => {
      const linkedAccountId = row.linked_account_id ? String(row.linked_account_id) : null;
      const linkedBalance =
        linkedAccountId && accountBalances.has(linkedAccountId)
          ? accountBalances.get(linkedAccountId)!
          : null;
      const goal = mapSavingsGoalRow(row, linkedBalance, asOfDate);
      if (goal.autoSyncBalance && goal.linkedAccountId && linkedBalance !== null) {
        const syncedAmount = Math.max(0, round2(linkedBalance));
        if (Math.abs(syncedAmount - goal.currentAmount) > 0.005) {
          updateGoalAmountStmt.run(syncedAmount, syncNowIso, goal.id, workspace);
          return {
            ...goal,
            currentAmount: syncedAmount,
            updatedAt: syncNowIso,
          };
        }
      }
      return goal;
    });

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
      readyToAssignCad: readyToAssignSummary.readyToAssignCad,
      totalAssignedCad: readyToAssignSummary.totalAssignedCad,
      totalRolloverInCad,
      bucketBreakdown: budgetSummary.bucketBreakdown,
      categories: enrichedCategories,
      recurringItems,
      monthlyRecurringTotalCad,
      upcoming14Days,
      savingsGoals,
      auditSummary,
      sixMonthTrend,
    };

    res.json(response);
  });

  router.get('/split', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { split, isDefault, updatedAt } = loadWorkspaceBudgetSplit(db, workspace);
    const response: BudgetSplitResponse = { split, isDefault, updatedAt };
    res.json(response);
  });

  router.put('/split', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const parsed = budgetSplitSchema.parse(req.body);
    const split: BudgetSplitConfig = {
      needs: round2(parsed.needs),
      wants: round2(parsed.wants),
      savings: round2(parsed.savings),
    };
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(`budget_split:${workspace}`, JSON.stringify(split), nowIso);
    const response: BudgetSplitResponse = {
      split,
      isDefault: false,
      updatedAt: nowIso,
    };
    res.json(response);
  });

  router.put('/salary', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const body = upsertSalarySchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const employerMatchSum = body.deductions
      .filter((d) => d.isEmployerMatch || d.kind === 'retirement_match')
      .reduce((sum, d) => sum + d.amount, 0);
    const employerMatchPerPay =
      body.employerMatchPerPay !== undefined ? body.employerMatchPerPay : round2(employerMatchSum);

    const existing = normalizeRow<{ id: string; province: string }>(
      db
        .prepare(
          `SELECT id, province FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(workspace) as Record<string, unknown> | undefined,
    );

    const resolvedProvince =
      body.province ??
      (existing ? normalizeProvinceCode(existing.province) : null) ??
      resolveWorkspaceProvince(db, workspace, user?.id);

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
        resolvedProvince,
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
        resolvedProvince,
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
         id, workspace, name, bucket, parent_id, monthly_limit, rollover_enabled, color, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.bucket,
      parentId,
      body.monthlyLimit,
      body.rolloverEnabled ? 1 : 0,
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
    const nextName = body.name ?? existing.name;
    const nextRolloverEnabled =
      body.rolloverEnabled !== undefined ? body.rolloverEnabled : existing.rolloverEnabled;

    runInTransaction(db, () => {
      db.prepare(
        `UPDATE budget_categories
         SET name = ?, bucket = ?, parent_id = ?, monthly_limit = ?, rollover_enabled = ?, color = ?, sort_order = ?, updated_at = ?
         WHERE id = ? AND workspace = ?`,
      ).run(
        nextName,
        body.bucket ?? existing.bucket,
        nextParentId,
        body.monthlyLimit ?? existing.monthlyLimit,
        nextRolloverEnabled ? 1 : 0,
        body.color ?? existing.color,
        body.sortOrder ?? existing.sortOrder,
        nowIso,
        id,
        workspace,
      );

      if (body.name !== undefined && body.name !== existing.name) {
        db.prepare(
          `UPDATE transactions
           SET category = ?, updated_at = ?
           WHERE workspace = ? AND LOWER(category) = LOWER(?)`,
        ).run(nextName, nowIso, workspace, existing.name);

        db.prepare(
          `UPDATE recurring_items
           SET category = ?, updated_at = ?
           WHERE workspace = ? AND LOWER(category) = LOWER(?)`,
        ).run(nextName, nowIso, workspace, existing.name);
      }
    });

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

    runInTransaction(db, () => {
      const targetRow = normalizeRow<{ id: string; name: string }>(
        db
          .prepare(`SELECT id, name FROM budget_categories WHERE id = ? AND workspace = ?`)
          .get(id, workspace) as Record<string, unknown> | undefined,
      );
      if (!targetRow) {
        throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Budget category not found');
      }

      const namesToUncategorize = new Set<string>([String(targetRow.name)]);
      const queue: string[] = [String(targetRow.id)];
      while (queue.length > 0) {
        const currentParentId = queue.shift()!;
        const childRows = normalizeRows<{ id: string; name: string }>(
          db
            .prepare(`SELECT id, name FROM budget_categories WHERE parent_id = ? AND workspace = ?`)
            .all(currentParentId, workspace) as Record<string, unknown>[],
        );
        for (const child of childRows) {
          namesToUncategorize.add(String(child.name));
          queue.push(String(child.id));
        }
      }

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

      const nowIso = new Date().toISOString();
      const updateTxStmt = db.prepare(
        `UPDATE transactions
         SET category = 'Uncategorized', updated_at = ?
         WHERE workspace = ? AND LOWER(category) = LOWER(?)`,
      );
      const updateRecStmt = db.prepare(
        `UPDATE recurring_items
         SET category = 'Uncategorized', updated_at = ?
         WHERE workspace = ? AND LOWER(category) = LOWER(?)`,
      );

      for (const catName of namesToUncategorize) {
        if (catName.trim().toLowerCase() === 'uncategorized') continue;
        updateTxStmt.run(nowIso, workspace, catName);
        updateRecStmt.run(nowIso, workspace, catName);
      }
    });

    res.json({ ok: true, id });
  });

  router.put('/categories/:id/limit', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = setCategoryMonthLimitSchema.parse(req.body);

    const existing = db
      .prepare(`SELECT id, monthly_limit FROM budget_categories WHERE id = ? AND workspace = ?`)
      .get(id, workspace) as Record<string, unknown> | undefined;
    if (!existing) {
      throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Budget category not found');
    }

    const nowIso = new Date().toISOString();
    const limitVal = round2(body.monthlyLimit);

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO budget_category_limits (workspace, category_id, month, monthly_limit, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace, category_id, month)
         DO UPDATE SET monthly_limit = excluded.monthly_limit, updated_at = excluded.updated_at`,
      ).run(workspace, id, body.month, limitVal, nowIso);

      if (body.applyAsDefault) {
        db.prepare(
          `UPDATE budget_categories SET monthly_limit = ?, updated_at = ? WHERE id = ? AND workspace = ?`,
        ).run(limitVal, nowIso, id, workspace);
      }
    });

    res.json({ ok: true, categoryId: id, month: body.month, monthlyLimit: limitVal });
  });

  router.post('/limits/copy-month', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = copyMonthLimitsSchema.parse(req.body);

    const baseCategories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM budget_categories WHERE workspace = ?`)
        .all(workspace) as Record<string, unknown>[],
    ).map(mapBudgetCategoryRow);

    const overridesByMonth = loadMonthLimitOverrides(db, workspace);
    const sourceCategories = applyMonthOverrides(
      baseCategories,
      body.fromMonth,
      overridesByMonth,
    );
    const nowIso = new Date().toISOString();

    let copiedCount = 0;
    runInTransaction(db, () => {
      const stmt = db.prepare(
        `INSERT INTO budget_category_limits (workspace, category_id, month, monthly_limit, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace, category_id, month)
         DO UPDATE SET monthly_limit = excluded.monthly_limit, updated_at = excluded.updated_at`,
      );
      for (const cat of sourceCategories) {
        stmt.run(workspace, cat.id, body.toMonth, round2(cat.monthlyLimit), nowIso);
        copiedCount += 1;
      }
    });

    const response: CopyMonthLimitsResponse = {
      fromMonth: body.fromMonth,
      toMonth: body.toMonth,
      copiedCount,
    };
    res.json(response);
  });

  router.post('/move-money', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = moveMoneySchema.parse(req.body);
    const amount = round2(body.amount);

    if (body.fromCategoryId === body.toCategoryId) {
      throw new HttpError(400, 'SAME_CATEGORY', 'Source and destination categories must differ');
    }

    const baseCategories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM budget_categories WHERE workspace = ?`)
        .all(workspace) as Record<string, unknown>[],
    ).map(mapBudgetCategoryRow);

    const byId = new Map(baseCategories.map((c) => [c.id, c]));
    const toCat = byId.get(body.toCategoryId);
    if (!toCat) {
      throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Destination budget category not found');
    }

    const isFromReadyToAssign = body.fromCategoryId === 'ready_to_assign';
    const fromCat = isFromReadyToAssign ? null : byId.get(body.fromCategoryId);
    if (!isFromReadyToAssign && !fromCat) {
      throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Source budget category not found');
    }

    const overridesByMonth = loadMonthLimitOverrides(db, workspace);
    const monthOverrides = overridesByMonth.get(body.month);

    const currentToLimit = monthOverrides?.get(toCat.id) ?? toCat.monthlyLimit;
    const nextToLimit = round2(currentToLimit + amount);

    let nextFromLimit = 0;
    if (fromCat) {
      const currentFromLimit = monthOverrides?.get(fromCat.id) ?? fromCat.monthlyLimit;
      if (currentFromLimit + 0.005 < amount) {
        throw new HttpError(
          400,
          'INSUFFICIENT_ASSIGNED',
          `Cannot move $${amount.toFixed(2)} from "${fromCat.name}" (only $${currentFromLimit.toFixed(2)} assigned)`,
        );
      }
      nextFromLimit = round2(Math.max(0, currentFromLimit - amount));
    }

    const nowIso = new Date().toISOString();
    runInTransaction(db, () => {
      const upsertStmt = db.prepare(
        `INSERT INTO budget_category_limits (workspace, category_id, month, monthly_limit, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace, category_id, month)
         DO UPDATE SET monthly_limit = excluded.monthly_limit, updated_at = excluded.updated_at`,
      );
      if (fromCat) {
        upsertStmt.run(workspace, fromCat.id, body.month, nextFromLimit, nowIso);
      }
      upsertStmt.run(workspace, toCat.id, body.month, nextToLimit, nowIso);
    });

    const updatedOverrides = loadMonthLimitOverrides(db, workspace);
    const effectiveCats = applyMonthOverrides(baseCategories, body.month, updatedOverrides);
    const totalAssignedCad = round2(
      effectiveCats
        .filter((c) => !c.parentId)
        .reduce((sum, c) => sum + Math.max(0, c.monthlyLimit), 0),
    );

    const salaryRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const salarySummary = computeSalarySummary(salaryRow ? mapSalaryProfileRow(salaryRow) : null);
    const transactions = normalizeRows<Record<string, unknown>>(
      db.prepare(`SELECT * FROM transactions WHERE workspace = ?`).all(workspace) as Record<
        string,
        unknown
      >[],
    ).map(mapTransactionRow);
    const monthSummary = computeMonthlyBudgetSummary(
      transactions,
      effectiveCats,
      body.month,
      getLocalIsoDate(),
    );
    const monthlyIncomeForAssign =
      monthSummary.actualIncomeCad > 0
        ? monthSummary.actualIncomeCad
        : salarySummary.monthlyNetCad;
    const { readyToAssignCad } = computeReadyToAssign(monthlyIncomeForAssign, totalAssignedCad);

    const response: MoveBudgetMoneyResponse = {
      ok: true,
      month: body.month,
      fromCategoryId: body.fromCategoryId,
      toCategoryId: body.toCategoryId,
      amount,
      readyToAssignCad,
    };
    res.json(response);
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

  router.post('/recurring/:id/mark-paid', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM recurring_items WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'RECURRING_NOT_FOUND', 'Recurring item not found');
    }
    const existing = mapRecurringItemRow(existingRow);
    const previousDueDate = existing.nextDueDate;
    const nextDueDate = advanceIsoDateByCadence(previousDueDate, existing.cadence);
    const todayIso = getLocalIsoDate();
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE recurring_items
       SET next_due_date = ?,
           last_seen_date = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(nextDueDate, todayIso, nowIso, id, workspace);

    const updatedItem = mapRecurringItemRow(
      normalizeRow(
        db.prepare(`SELECT * FROM recurring_items WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    const response: MarkRecurringPaidResponse = {
      item: enrichRecurringBill(updatedItem, todayIso),
      previousDueDate,
      nextDueDate,
    };
    res.json(response);
  });

  router.post('/goals', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const body = createGoalSchema.parse(req.body);
    const accountBalances = loadAccountBalancesCadById(db, workspace, fxRate);

    if (body.linkedAccountId && !accountBalances.has(body.linkedAccountId)) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
    }

    const autoSyncBalance = Boolean(body.autoSyncBalance ?? body.auto_sync_balance ?? false);
    const linkedBalance = body.linkedAccountId
      ? (accountBalances.get(body.linkedAccountId) ?? null)
      : null;
    const currentAmount =
      autoSyncBalance && body.linkedAccountId && linkedBalance !== null
        ? Math.max(0, round2(linkedBalance))
        : body.currentAmount;

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO savings_goals (
         id, workspace, name, target_amount, current_amount, monthly_contribution,
         target_date, linked_account_id, auto_sync_balance, priority, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.targetAmount,
      currentAmount,
      body.monthlyContribution,
      body.targetDate ?? null,
      body.linkedAccountId ?? null,
      autoSyncBalance ? 1 : 0,
      body.priority,
      nowIso,
      nowIso,
    );

    const goal = mapSavingsGoalRow(
      normalizeRow(
        db.prepare(`SELECT * FROM savings_goals WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
      linkedBalance,
    );
    res.status(201).json({ goal });
  });

  router.patch('/goals/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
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

    const accountBalances = loadAccountBalancesCadById(db, workspace, fxRate);
    if (body.linkedAccountId && !accountBalances.has(body.linkedAccountId)) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
    }

    const nextLinkedAccountId =
      body.linkedAccountId !== undefined ? body.linkedAccountId : existing.linkedAccountId;
    const linkedBalance =
      nextLinkedAccountId && accountBalances.has(nextLinkedAccountId)
        ? accountBalances.get(nextLinkedAccountId)!
        : null;
    const autoSyncInput = body.autoSyncBalance ?? body.auto_sync_balance;
    const nextAutoSync =
      autoSyncInput !== undefined ? Boolean(autoSyncInput) : Boolean(existing.autoSyncBalance);
    const nextCurrentAmount =
      nextAutoSync && nextLinkedAccountId && linkedBalance !== null
        ? Math.max(0, round2(linkedBalance))
        : (body.currentAmount ?? existing.currentAmount);

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE savings_goals
       SET name = ?,
           target_amount = ?,
           current_amount = ?,
           monthly_contribution = ?,
           target_date = ?,
           linked_account_id = ?,
           auto_sync_balance = ?,
           priority = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.name ?? existing.name,
      body.targetAmount ?? existing.targetAmount,
      nextCurrentAmount,
      body.monthlyContribution ?? existing.monthlyContribution,
      body.targetDate !== undefined ? body.targetDate : existing.targetDate,
      nextLinkedAccountId,
      nextAutoSync ? 1 : 0,
      body.priority ?? existing.priority,
      nowIso,
      id,
      workspace,
    );

    const goal = mapSavingsGoalRow(
      normalizeRow(
        db.prepare(`SELECT * FROM savings_goals WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
      linkedBalance,
    );
    res.json({ goal });
  });

  router.post('/goals/:id/sync-balance', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const { id } = req.params;

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM savings_goals WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'GOAL_NOT_FOUND', 'Savings goal not found');
    }
    const existing = mapSavingsGoalRow(existingRow);
    if (!existing.linkedAccountId) {
      throw new HttpError(400, 'NO_LINKED_ACCOUNT', 'Savings goal has no linked account');
    }

    const accountBalances = loadAccountBalancesCadById(db, workspace, fxRate);
    if (!accountBalances.has(existing.linkedAccountId)) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Linked account not found');
    }

    const linkedBalance = accountBalances.get(existing.linkedAccountId)!;
    const syncedAmount = Math.max(0, round2(linkedBalance));
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE savings_goals SET current_amount = ?, updated_at = ? WHERE id = ? AND workspace = ?`,
    ).run(syncedAmount, nowIso, id, workspace);

    const goal = mapSavingsGoalRow(
      normalizeRow(
        db.prepare(`SELECT * FROM savings_goals WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
      linkedBalance,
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

  router.get('/rules', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const rules = getWorkspaceRules(db, workspace);
    const response: RulesListResponse = { rules };
    res.json(response);
  });

  router.post('/rules', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createRuleSchema.parse(req.body);

    if (body.matchType === 'regex') {
      try {
        new RegExp(body.pattern, 'i');
      } catch {
        throw new HttpError(400, 'INVALID_REGEX', 'Invalid regular expression pattern');
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const isTransfer = body.isTransfer || body.bucket === 'transfer';

    db.prepare(
      `INSERT INTO categorization_rules (
         id, workspace, pattern, match_type, category, bucket, merchant_override,
         clean_payee, split_pct, shared_label, is_shared,
         is_transfer, priority, enabled, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.pattern,
      body.matchType,
      body.category,
      body.bucket,
      body.merchantOverride ?? null,
      body.cleanPayee ?? null,
      body.splitPct ?? null,
      body.sharedLabel ?? null,
      body.isShared ? 1 : 0,
      isTransfer ? 1 : 0,
      body.priority,
      body.enabled ? 1 : 0,
      nowIso,
    );

    const createdRow = normalizeRow<Record<string, unknown>>(
      db.prepare(`SELECT * FROM categorization_rules WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >,
    )!;
    const response: RuleResponse = { rule: mapRuleRow(createdRow) };
    res.status(201).json(response);
  });

  router.patch('/rules/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateRuleSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM categorization_rules WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'RULE_NOT_FOUND', 'Categorization rule not found');
    }
    const existing = mapRuleRow(existingRow);

    const nextMatchType = body.matchType ?? existing.matchType;
    const nextPattern = body.pattern ?? existing.pattern;
    if (nextMatchType === 'regex') {
      try {
        new RegExp(nextPattern, 'i');
      } catch {
        throw new HttpError(400, 'INVALID_REGEX', 'Invalid regular expression pattern');
      }
    }

    const nextBucket = body.bucket ?? existing.bucket;
    const nextIsTransfer =
      body.isTransfer !== undefined
        ? body.isTransfer || nextBucket === 'transfer'
        : existing.isTransfer || nextBucket === 'transfer';

    db.prepare(
      `UPDATE categorization_rules
       SET pattern = ?,
           match_type = ?,
           category = ?,
           bucket = ?,
           merchant_override = ?,
           clean_payee = ?,
           split_pct = ?,
           shared_label = ?,
           is_shared = ?,
           is_transfer = ?,
           priority = ?,
           enabled = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      nextPattern,
      nextMatchType,
      body.category ?? existing.category,
      nextBucket,
      body.merchantOverride !== undefined ? body.merchantOverride : (existing.merchantOverride ?? null),
      body.cleanPayee !== undefined ? body.cleanPayee : (existing.cleanPayee ?? null),
      body.splitPct !== undefined ? body.splitPct : (existing.splitPct ?? null),
      body.sharedLabel !== undefined ? body.sharedLabel : (existing.sharedLabel ?? null),
      body.isShared !== undefined ? (body.isShared ? 1 : 0) : existing.isShared ? 1 : 0,
      nextIsTransfer ? 1 : 0,
      body.priority ?? existing.priority,
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      id,
      workspace,
    );

    const updatedRow = normalizeRow<Record<string, unknown>>(
      db.prepare(`SELECT * FROM categorization_rules WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >,
    )!;
    const response: RuleResponse = { rule: mapRuleRow(updatedRow) };
    res.json(response);
  });

  router.delete('/rules/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const result = db
      .prepare(`DELETE FROM categorization_rules WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'RULE_NOT_FOUND', 'Categorization rule not found');
    }
    res.json({ ok: true, id });
  });

  router.post('/rules/apply-existing', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const updatedCount = applyRulesToWorkspace(db, workspace);
    const response: ApplyRulesResponse = { updatedCount };
    res.json(response);
  });

  return router;
}
