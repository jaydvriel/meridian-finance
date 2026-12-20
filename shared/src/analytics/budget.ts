import type {
  BudgetCategory,
  BudgetSplitConfig,
  PayFrequency,
  RecurringCadence,
  SalaryProfile,
  Transaction,
  TransactionBucket,
} from '../types/finance';
import type { BudgetBucketSummary, BudgetCategoryStatus } from '../types/api';

export const DEFAULT_BUDGET_SPLIT: BudgetSplitConfig = {
  needs: 50,
  wants: 30,
  savings: 20,
};

export function resolveBudgetSplit(
  splitTargets?: Partial<BudgetSplitConfig> | null,
): BudgetSplitConfig {
  if (!splitTargets) return { ...DEFAULT_BUDGET_SPLIT };
  const needs = Number(splitTargets.needs);
  const wants = Number(splitTargets.wants);
  const savings = Number(splitTargets.savings);
  if (
    [needs, wants, savings].every((n) => Number.isFinite(n) && n >= 0 && n <= 100) &&
    Math.abs(needs + wants + savings - 100) < 0.05
  ) {
    return {
      needs: Math.round(needs * 10) / 10,
      wants: Math.round(wants * 10) / 10,
      savings: Math.round(savings * 10) / 10,
    };
  }
  return { ...DEFAULT_BUDGET_SPLIT };
}

export function getSplitTargetPct(
  bucket: TransactionBucket,
  splitTargets?: Partial<BudgetSplitConfig> | null,
): number {
  const split = resolveBudgetSplit(splitTargets);
  if (bucket === 'needs') return split.needs;
  if (bucket === 'wants') return split.wants;
  if (bucket === 'savings') return split.savings;
  return 0;
}

export interface SalarySummary {
  paychecksPerYear: number;
  monthlyGrossCad: number;
  monthlyNetCad: number;
  monthlyDeductionsCad: number;
  monthlyEmployerMatchCad: number;
  effectiveDeductionPct: number;
}

export type BudgetPacingStatus = 'on_track' | 'watch' | 'over';

export interface PacingBudgetCategoryStatus extends BudgetCategoryStatus {
  pacingRatio: number;
  pacingStatus: BudgetPacingStatus;
}

export interface MonthlyBudgetSummary {
  month: string;
  actualIncomeCad: number;
  totalSpentCad: number;
  totalBudgetedCad: number;
  netSavingsCad: number;
  savingsRatePct: number;
  monthElapsedRatio: number;
  categories: PacingBudgetCategoryStatus[];
  bucketBreakdown: BudgetBucketSummary[];
  topOverspent: Array<{
    category: string;
    spentCad: number;
    limitCad: number;
  }>;
}

export interface DetectedRecurringCandidate {
  name: string;
  merchant: string;
  normalizedMerchant: string;
  amount: number;
  isIncome: boolean;
  cadence: RecurringCadence;
  category: string;
  bucket: TransactionBucket;
  occurrences: number;
  lastSeenDate: string;
  nextDueDate: string;
  accountId: string | null;
  confidence: number;
}

const PAYCHECKS_PER_YEAR: Record<PayFrequency, number> = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
};

function round2(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function round4(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function computeSalarySummary(profile: SalaryProfile | null): SalarySummary {
  if (!profile) {
    return {
      paychecksPerYear: 0,
      monthlyGrossCad: 0,
      monthlyNetCad: 0,
      monthlyDeductionsCad: 0,
      monthlyEmployerMatchCad: 0,
      effectiveDeductionPct: 0,
    };
  }

  const paychecksPerYear = PAYCHECKS_PER_YEAR[profile.payFrequency] ?? 12;
  const monthlyFactor = paychecksPerYear / 12;

  const grossPerPay = Math.max(0, Number.isFinite(profile.grossPerPay) ? profile.grossPerPay : 0);
  const netPerPay = Math.max(0, Number.isFinite(profile.netPerPay) ? profile.netPerPay : 0);

  const employeeDeductions = profile.deductions.filter(
    (d) => !d.isEmployerMatch && d.kind !== 'retirement_match',
  );
  const deductionsPerPay =
    employeeDeductions.length > 0
      ? employeeDeductions.reduce(
          (sum, d) => sum + (Number.isFinite(d.amount) ? Math.max(0, d.amount) : 0),
          0,
        )
      : Math.max(0, grossPerPay - netPerPay);

  const matchDeductionsSum = profile.deductions
    .filter((d) => d.isEmployerMatch === true || d.kind === 'retirement_match')
    .reduce((sum, d) => sum + (Number.isFinite(d.amount) ? Math.max(0, d.amount) : 0), 0);

  const employerMatchPerPay =
    Number.isFinite(profile.employerMatchPerPay) && profile.employerMatchPerPay > 0
      ? profile.employerMatchPerPay
      : matchDeductionsSum;

  const monthlyGrossCad = round2(grossPerPay * monthlyFactor);
  const monthlyNetCad = round2(netPerPay * monthlyFactor);
  const monthlyDeductionsCad = round2(deductionsPerPay * monthlyFactor);
  const monthlyEmployerMatchCad = round2(employerMatchPerPay * monthlyFactor);
  const effectiveDeductionPct =
    monthlyGrossCad > 0 ? round4((monthlyDeductionsCad / monthlyGrossCad) * 100) : 0;

  return {
    paychecksPerYear,
    monthlyGrossCad,
    monthlyNetCad,
    monthlyDeductionsCad,
    monthlyEmployerMatchCad,
    effectiveDeductionPct,
  };
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeMonthElapsedRatio(monthYYYYMM: string, asOfDate?: string): number {
  const parts = monthYYYYMM.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return 1;
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const refDate = asOfDate ?? getLocalTodayIso();
  const refMonth = refDate.slice(0, 7);

  if (monthYYYYMM < refMonth) {
    return 1;
  }
  if (monthYYYYMM > refMonth) {
    return 0;
  }

  const day = Number(refDate.slice(8, 10));
  const clampedDay = Number.isFinite(day) ? Math.min(daysInMonth, Math.max(1, day)) : daysInMonth;
  return round4(clampedDay / daysInMonth);
}

function computeYearElapsedRatio(yearYYYY: string, asOfDate?: string): number {
  const year = Number(yearYYYY);
  if (!Number.isFinite(year)) {
    return 1;
  }

  const refDate = asOfDate ?? getLocalTodayIso();
  const refYear = Number(refDate.slice(0, 4));
  if (Number.isFinite(refYear)) {
    if (year < refYear) return 1;
    if (year > refYear) return 0;
  }

  const startMs = Date.UTC(year, 0, 1);
  const endMs = Date.UTC(year + 1, 0, 1);
  const daysInYear = Math.round((endMs - startMs) / 86400000);

  const refMonth = Number(refDate.slice(5, 7));
  const refDay = Number(refDate.slice(8, 10));
  if (!Number.isFinite(refMonth) || !Number.isFinite(refDay)) {
    return 1;
  }
  const refMs = Date.UTC(year, refMonth - 1, refDay);
  const dayOfYear = Math.min(daysInYear, Math.max(1, Math.floor((refMs - startMs) / 86400000) + 1));
  return round4(dayOfYear / daysInYear);
}

function parseCustomRangePeriod(period: string): { from: string; to: string; days: number } | null {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(period);
  if (!match) return null;
  const from = match[1]!;
  const to = match[2]!;
  if (from > to) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const startMs = Date.UTC(fy!, fm! - 1, fd!);
  const endMs = Date.UTC(ty!, tm! - 1, td!);
  const days = Math.max(1, Math.floor((endMs - startMs) / 86400000) + 1);
  return { from, to, days };
}

export function computeMonthlyBudgetSummary(
  transactions: Transaction[],
  categories: BudgetCategory[],
  monthYYYYMM: string,
  asOfDate?: string,
  splitTargets?: BudgetSplitConfig,
): MonthlyBudgetSummary {
  const customRange = parseCustomRangePeriod(monthYYYYMM);
  const isYtd = !customRange && /^\d{4}-YTD$/i.test(monthYYYYMM);
  const isYearly = !customRange && /^\d{4}$/.test(monthYYYYMM);
  const periodYear = monthYYYYMM.slice(0, 4);
  const refDate = asOfDate ?? getLocalTodayIso();
  const yearElapsedRatio = isYtd || isYearly ? computeYearElapsedRatio(periodYear, refDate) : 1;
  const limitMultiplier = customRange
    ? round4((customRange.days / 365.25) * 12)
    : isYearly
      ? 12
      : isYtd
        ? round4(yearElapsedRatio * 12)
        : 1;
  const monthElapsedRatio = customRange
    ? 1
    : isYearly
      ? yearElapsedRatio
      : isYtd
        ? 1
        : computeMonthElapsedRatio(monthYYYYMM, refDate);

  const nonTransferTxs = transactions.filter((tx) => {
    if (tx.isTransfer || tx.bucket === 'transfer') return false;
    if (customRange) {
      return tx.date >= customRange.from && tx.date <= customRange.to;
    }
    if (isYtd) {
      return tx.date.startsWith(`${periodYear}-`) && tx.date <= refDate;
    }
    if (isYearly) {
      return tx.date.startsWith(`${periodYear}-`);
    }
    return tx.date.startsWith(monthYYYYMM);
  });

  let actualIncomeCad = 0;
  let needsNetOutflow = 0;
  let wantsNetOutflow = 0;
  let savingsNetOutflow = 0;

  const spentByCategoryKey = new Map<string, number>();

  for (const tx of nonTransferTxs) {
    const amountCad = Number.isFinite(tx.amountCad) ? tx.amountCad : 0;

    if (tx.bucket === 'income') {
      actualIncomeCad += amountCad;
      continue;
    }

    // Outflows are negative, refunds are positive
    const netOutflow = -amountCad;
    if (tx.bucket === 'needs') {
      needsNetOutflow += netOutflow;
    } else if (tx.bucket === 'wants') {
      wantsNetOutflow += netOutflow;
    } else if (tx.bucket === 'savings') {
      savingsNetOutflow += netOutflow;
    }

    const catKey = tx.category.trim().toLowerCase();
    spentByCategoryKey.set(catKey, (spentByCategoryKey.get(catKey) ?? 0) + netOutflow);
  }

  actualIncomeCad = round2(Math.max(0, actualIncomeCad));
  const needsSpentCad = round2(Math.max(0, needsNetOutflow));
  const wantsSpentCad = round2(Math.max(0, wantsNetOutflow));
  const explicitSavingsCad = round2(Math.max(0, savingsNetOutflow));

  const totalSpentCad = round2(needsSpentCad + wantsSpentCad);
  const netSavingsCad = round2(actualIncomeCad - totalSpentCad);
  const savingsRatePct =
    actualIncomeCad > 0 ? round4((netSavingsCad / actualIncomeCad) * 100) : 0;

  const sortedCategories = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);

  const directSpentById = new Map<string, number>();
  const childrenByParentId = new Map<string, BudgetCategory[]>();
  for (const cat of sortedCategories) {
    const catKey = cat.name.trim().toLowerCase();
    directSpentById.set(cat.id, spentByCategoryKey.get(catKey) ?? 0);
    if (cat.parentId) {
      const list = childrenByParentId.get(cat.parentId) ?? [];
      list.push(cat);
      childrenByParentId.set(cat.parentId, list);
    }
  }

  const sumSubtreeOutflow = (categoryId: string, visited: Set<string>): number => {
    if (visited.has(categoryId)) return 0;
    visited.add(categoryId);
    let total = directSpentById.get(categoryId) ?? 0;
    const children = childrenByParentId.get(categoryId) ?? [];
    for (const child of children) {
      total += sumSubtreeOutflow(child.id, visited);
    }
    return total;
  };

  const enrichedCategories: PacingBudgetCategoryStatus[] = sortedCategories.map((cat) => {
    const periodLimit = round2(Math.max(0, cat.monthlyLimit) * limitMultiplier);
    const spentCad = round2(Math.max(0, sumSubtreeOutflow(cat.id, new Set())));
    const remainingCad = round2(periodLimit - spentCad);
    const utilizationPct =
      periodLimit > 0
        ? round4((spentCad / periodLimit) * 100)
        : spentCad > 0
          ? 100
          : 0;

    let pacingRatio = 0;
    if (periodLimit > 0 && monthElapsedRatio > 0) {
      pacingRatio = round4(spentCad / (periodLimit * monthElapsedRatio));
    } else if (periodLimit > 0 && monthElapsedRatio === 0) {
      pacingRatio = spentCad > 0 ? round4(spentCad / periodLimit) : 0;
    } else if (spentCad > 0) {
      pacingRatio = 1;
    }

    let pacingStatus: BudgetPacingStatus = 'on_track';
    if (periodLimit > 0 ? spentCad > periodLimit : spentCad > 0) {
      pacingStatus = 'over';
    } else if (pacingRatio > 1.05) {
      pacingStatus = 'watch';
    }

    return {
      ...cat,
      spentCad,
      remainingCad,
      utilizationPct,
      pacingRatio,
      pacingStatus,
    };
  });

  const topLevelCategories = sortedCategories.filter((c) => !c.parentId);

  const totalBudgetedCad = round2(
    topLevelCategories.reduce((sum, c) => sum + Math.max(0, c.monthlyLimit) * limitMultiplier, 0),
  );

  const budgetedByBucket = {
    needs: round2(
      topLevelCategories
        .filter((c) => c.bucket === 'needs')
        .reduce((sum, c) => sum + Math.max(0, c.monthlyLimit) * limitMultiplier, 0),
    ),
    wants: round2(
      topLevelCategories
        .filter((c) => c.bucket === 'wants')
        .reduce((sum, c) => sum + Math.max(0, c.monthlyLimit) * limitMultiplier, 0),
    ),
    savings: round2(
      topLevelCategories
        .filter((c) => c.bucket === 'savings')
        .reduce((sum, c) => sum + Math.max(0, c.monthlyLimit) * limitMultiplier, 0),
    ),
  };

  const savingsBucketSpentCad = round2(
    Math.max(explicitSavingsCad, Math.max(0, netSavingsCad)),
  );
  const pctDenominator =
    actualIncomeCad > 0
      ? actualIncomeCad
      : needsSpentCad + wantsSpentCad + savingsBucketSpentCad;

  const targets = resolveBudgetSplit(splitTargets);

  const bucketBreakdown: BudgetBucketSummary[] = [
    {
      bucket: 'needs',
      targetPct: targets.needs,
      actualPct: pctDenominator > 0 ? round4((needsSpentCad / pctDenominator) * 100) : 0,
      budgetedCad: budgetedByBucket.needs,
      spentCad: needsSpentCad,
    },
    {
      bucket: 'wants',
      targetPct: targets.wants,
      actualPct: pctDenominator > 0 ? round4((wantsSpentCad / pctDenominator) * 100) : 0,
      budgetedCad: budgetedByBucket.wants,
      spentCad: wantsSpentCad,
    },
    {
      bucket: 'savings',
      targetPct: targets.savings,
      actualPct: pctDenominator > 0 ? round4((savingsBucketSpentCad / pctDenominator) * 100) : 0,
      budgetedCad: budgetedByBucket.savings,
      spentCad: savingsBucketSpentCad,
    },
  ];

  const topOverspent = enrichedCategories
    .filter((c) => c.monthlyLimit > 0 && c.remainingCad < 0)
    .sort((a, b) => a.remainingCad - b.remainingCad)
    .slice(0, 5)
    .map((c) => ({
      category: c.name,
      spentCad: c.spentCad,
      limitCad: round2(c.spentCad + c.remainingCad),
    }));

  return {
    month: monthYYYYMM,
    actualIncomeCad,
    totalSpentCad,
    totalBudgetedCad,
    netSavingsCad,
    savingsRatePct,
    monthElapsedRatio,
    categories: enrichedCategories,
    bucketBreakdown,
    topOverspent,
  };
}

function normalizeMerchantName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/#\d+/g, '')
    .replace(/\b\d{4,}\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function daysBetweenIso(startIso: string, endIso: string): number {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  return Math.round((endMs - startMs) / 86_400_000);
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

function computeNextDueDate(lastSeenDate: string, cadence: RecurringCadence): string {
  switch (cadence) {
    case 'weekly':
      return addDaysIso(lastSeenDate, 7);
    case 'biweekly':
      return addDaysIso(lastSeenDate, 14);
    case 'monthly':
      return addMonthsIso(lastSeenDate, 1);
    case 'quarterly':
      return addMonthsIso(lastSeenDate, 3);
    case 'annual':
      return addMonthsIso(lastSeenDate, 12);
  }
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

interface CadenceSpec {
  cadence: RecurringCadence;
  targetDays: number;
  medianMin: number;
  medianMax: number;
  gapMin: number;
  gapMax: number;
}

const CADENCE_SPECS: CadenceSpec[] = [
  { cadence: 'weekly', targetDays: 7, medianMin: 6, medianMax: 8, gapMin: 5, gapMax: 9 },
  { cadence: 'biweekly', targetDays: 14, medianMin: 12, medianMax: 16, gapMin: 11, gapMax: 17 },
  { cadence: 'monthly', targetDays: 30, medianMin: 26, medianMax: 35, gapMin: 25, gapMax: 36 },
  { cadence: 'quarterly', targetDays: 90, medianMin: 80, medianMax: 100, gapMin: 75, gapMax: 105 },
  { cadence: 'annual', targetDays: 365, medianMin: 350, medianMax: 380, gapMin: 345, gapMax: 385 },
];

export function detectRecurringTransactions(
  transactions: Transaction[],
): DetectedRecurringCandidate[] {
  const groups = new Map<string, Transaction[]>();

  for (const tx of transactions) {
    if (tx.isTransfer || tx.bucket === 'transfer') {
      continue;
    }

    const rawName = tx.merchant.trim() || tx.description.trim();
    const norm = normalizeMerchantName(rawName);
    if (!norm) {
      continue;
    }

    const direction = tx.amountCad >= 0 ? 'in' : 'out';
    const key = `${norm}::${direction}`;
    const list = groups.get(key);
    if (list) {
      list.push(tx);
    } else {
      groups.set(key, [tx]);
    }
  }

  const candidates: DetectedRecurringCandidate[] = [];

  for (const [key, txs] of groups.entries()) {
    if (txs.length < 2) {
      continue;
    }

    const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date));
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i += 1) {
      gaps.push(daysBetweenIso(sorted[i - 1].date, sorted[i].date));
    }

    const medGap = median(gaps);
    const matchedSpec = CADENCE_SPECS.find(
      (spec) => medGap >= spec.medianMin && medGap <= spec.medianMax,
    );
    if (!matchedSpec) {
      continue;
    }

    const matchingGapsCount = gaps.filter(
      (g) => g >= matchedSpec.gapMin && g <= matchedSpec.gapMax,
    ).length;
    const cadenceMatchRatio = matchingGapsCount / gaps.length;
    if (cadenceMatchRatio < 0.75) {
      continue;
    }

    const absAmounts = sorted.map((t) => Math.abs(t.amountCad));
    const medAmount = median(absAmounts);
    if (medAmount <= 0) {
      continue;
    }

    const minAmount = Math.min(...absAmounts);
    const maxAmount = Math.max(...absAmounts);
    if (minAmount <= 0 || maxAmount / minAmount > 1.25) {
      continue;
    }

    const consistentAmountCount = absAmounts.filter(
      (a) => Math.abs(a - medAmount) / medAmount <= 0.15,
    ).length;
    const amountMatchRatio = consistentAmountCount / absAmounts.length;
    if (amountMatchRatio < 0.75) {
      continue;
    }

    const latest = sorted[sorted.length - 1];
    const normalizedMerchant = key.split('::')[0];
    const displayMerchant = latest.merchant.trim() || latest.description.trim();
    const isIncome = latest.amountCad >= 0;
    const avgDeviation =
      absAmounts.reduce((sum, a) => sum + Math.abs(a - medAmount) / medAmount, 0) /
      absAmounts.length;
    const confidence = round2(
      Math.min(0.99, Math.max(0.5, 0.55 * cadenceMatchRatio + 0.45 * (1 - avgDeviation))),
    );

    candidates.push({
      name: displayMerchant,
      merchant: displayMerchant,
      normalizedMerchant,
      amount: round2(Math.abs(latest.amountCad)),
      isIncome,
      cadence: matchedSpec.cadence,
      category: latest.category,
      bucket: latest.bucket,
      occurrences: sorted.length,
      lastSeenDate: latest.date,
      nextDueDate: computeNextDueDate(latest.date, matchedSpec.cadence),
      accountId: latest.accountId ?? null,
      confidence,
    });
  }

  return candidates.sort((a, b) => b.amount - a.amount || b.occurrences - a.occurrences);
}

// ---------------------------------------------------------------------------
// YNAB-style Rollover, Ready to Assign, and Savings Goal Pace Helpers
// ---------------------------------------------------------------------------

export interface CategoryRolloverInput {
  rolloverEnabled: boolean;
  priorLimitCad: number;
  priorSpentCad: number;
  priorRolloverInCad?: number;
}

/**
 * Opt-in rollover: positive surplus from prior month carries forward into
 * rolloverInCad; negative overspending resets to $0.
 */
export function computeCategoryRollover(input: CategoryRolloverInput): number {
  if (!input.rolloverEnabled) {
    return 0;
  }
  const priorLimit = Number.isFinite(input.priorLimitCad) ? Math.max(0, input.priorLimitCad) : 0;
  const priorRollover =
    input.priorRolloverInCad != null && Number.isFinite(input.priorRolloverInCad)
      ? Math.max(0, input.priorRolloverInCad)
      : 0;
  const priorSpent = Number.isFinite(input.priorSpentCad) ? Math.max(0, input.priorSpentCad) : 0;
  const surplus = priorLimit + priorRollover - priorSpent;
  return surplus > 0 ? round2(surplus) : 0;
}

export function computeCategoryAvailableCad(
  monthlyLimitCad: number,
  spentCad: number,
  rolloverInCad = 0,
): number {
  const limit = Number.isFinite(monthlyLimitCad) ? Math.max(0, monthlyLimitCad) : 0;
  const spent = Number.isFinite(spentCad) ? Math.max(0, spentCad) : 0;
  const rollover = Number.isFinite(rolloverInCad) ? Math.max(0, rolloverInCad) : 0;
  return round2(limit + rollover - spent);
}

export interface ReadyToAssignSummary {
  monthlyIncomeCad: number;
  totalAssignedCad: number;
  readyToAssignCad: number;
  isOverAssigned: boolean;
}

export function computeReadyToAssign(
  monthlyIncomeCad: number,
  totalAssignedCad: number,
): ReadyToAssignSummary {
  const income = round2(Math.max(0, Number.isFinite(monthlyIncomeCad) ? monthlyIncomeCad : 0));
  const assigned = round2(Math.max(0, Number.isFinite(totalAssignedCad) ? totalAssignedCad : 0));
  const readyToAssignCad = round2(income - assigned);
  return {
    monthlyIncomeCad: income,
    totalAssignedCad: assigned,
    readyToAssignCad,
    isOverAssigned: readyToAssignCad < 0,
  };
}

export interface GoalPaceInput {
  targetAmount: number;
  currentAmount: number;
  monthlyContribution: number;
  targetDate?: string | null;
  linkedAccountId?: string | null;
  autoSyncBalance?: boolean;
  linkedAccountBalanceCad?: number | null;
  asOfDate?: string;
}

export type GoalPaceStatus = 'completed' | 'ahead' | 'on_track' | 'behind' | 'no_plan';

export interface GoalPaceResult {
  effectiveCurrentAmountCad: number;
  remainingAmountCad: number;
  progressPct: number;
  neededThisMonthCad: number;
  monthsRemainingToTargetDate: number | null;
  projectedHitDate: string | null;
  isOnTrack: boolean;
  paceStatus: GoalPaceStatus;
}

function parseYearMonthFromIso(iso: string | null | undefined): { year: number; month: number } | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return null;
  }
  return { year, month };
}

export function computeGoalPace(input: GoalPaceInput): GoalPaceResult {
  const refDate = input.asOfDate ?? getLocalTodayIso();
  const targetAmount = Number.isFinite(input.targetAmount) ? Math.max(0, round2(input.targetAmount)) : 0;
  const fallbackCurrent = Number.isFinite(input.currentAmount) ? Math.max(0, round2(input.currentAmount)) : 0;
  const hasLinkedBalance =
    Boolean(input.linkedAccountId) &&
    input.linkedAccountBalanceCad != null &&
    Number.isFinite(input.linkedAccountBalanceCad);
  const effectiveCurrentAmountCad = hasLinkedBalance
    ? Math.max(0, round2(input.linkedAccountBalanceCad as number))
    : fallbackCurrent;

  const monthlyContribution = Number.isFinite(input.monthlyContribution)
    ? Math.max(0, round2(input.monthlyContribution))
    : 0;

  const remainingAmountCad = round2(Math.max(0, targetAmount - effectiveCurrentAmountCad));
  const progressPct =
    targetAmount > 0
      ? round4(Math.min(100, (effectiveCurrentAmountCad / targetAmount) * 100))
      : 100;

  let projectedHitDate: string | null = null;
  if (remainingAmountCad <= 0) {
    projectedHitDate = refDate;
  } else if (monthlyContribution > 0) {
    const monthsNeeded = Math.ceil(remainingAmountCad / monthlyContribution);
    projectedHitDate = addMonthsIso(refDate, monthsNeeded);
  }

  const refYm = parseYearMonthFromIso(refDate);
  const targetYm = parseYearMonthFromIso(input.targetDate);
  let monthsRemainingToTargetDate: number | null = null;
  if (refYm && targetYm) {
    const diff = (targetYm.year - refYm.year) * 12 + (targetYm.month - refYm.month);
    monthsRemainingToTargetDate = Math.max(0, diff);
  }

  let neededThisMonthCad = 0;
  if (remainingAmountCad <= 0) {
    neededThisMonthCad = 0;
  } else if (monthsRemainingToTargetDate !== null) {
    const divisor = Math.max(1, monthsRemainingToTargetDate);
    neededThisMonthCad = round2(remainingAmountCad / divisor);
  } else {
    neededThisMonthCad = round2(Math.min(remainingAmountCad, monthlyContribution));
  }

  let paceStatus: GoalPaceStatus;
  let isOnTrack: boolean;
  if (remainingAmountCad <= 0) {
    paceStatus = 'completed';
    isOnTrack = true;
  } else if (monthsRemainingToTargetDate !== null) {
    if (monthlyContribution >= neededThisMonthCad * 1.05) {
      paceStatus = 'ahead';
      isOnTrack = true;
    } else if (monthlyContribution >= neededThisMonthCad) {
      paceStatus = 'on_track';
      isOnTrack = true;
    } else {
      paceStatus = 'behind';
      isOnTrack = false;
    }
  } else if (monthlyContribution > 0) {
    paceStatus = 'on_track';
    isOnTrack = true;
  } else {
    paceStatus = 'no_plan';
    isOnTrack = false;
  }

  return {
    effectiveCurrentAmountCad,
    remainingAmountCad,
    progressPct,
    neededThisMonthCad,
    monthsRemainingToTargetDate,
    projectedHitDate,
    isOnTrack,
    paceStatus,
  };
}

