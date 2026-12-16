import type {
  BudgetCategoryStatus,
  BudgetOverviewResponse,
  BudgetSplitConfig,
  DashboardResponse,
} from '@shared/types/api';
import type {
  CategorizationRule,
  RecurringCadence,
  Transaction,
} from '@shared/types/finance';
import type { RecommendationItem } from '../components/ui/RecommendationsBox';
import { DEFAULT_BUDGET_SPLIT, formatSplitLabel, isValidBudgetSplit } from './budgetSplit';
import { formatCurrency, formatPct } from './format';
import {
  buildAccountsHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildPlannerHref,
  buildTransactionsHref,
  getMonthRangeForDate,
} from './navigation';

function resolveSplitTargets(
  explicit?: BudgetSplitConfig | null,
  buckets?: Array<{ bucket: string; targetPct: number }>,
): BudgetSplitConfig {
  if (explicit && isValidBudgetSplit(explicit)) {
    return explicit;
  }
  if (buckets && buckets.length > 0) {
    const needs = buckets.find((b) => b.bucket === 'needs')?.targetPct;
    const wants = buckets.find((b) => b.bucket === 'wants')?.targetPct;
    const savings = buckets.find((b) => b.bucket === 'savings')?.targetPct;
    if (
      typeof needs === 'number' &&
      typeof wants === 'number' &&
      typeof savings === 'number' &&
      isValidBudgetSplit({ needs, wants, savings })
    ) {
      return { needs, wants, savings };
    }
  }
  return DEFAULT_BUDGET_SPLIT;
}

function inferBudgetPeriodBounds(period: string): { from: string; to: string } | null {
  const customMatch = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(period.trim());
  if (customMatch) {
    return { from: customMatch[1], to: customMatch[2] };
  }
  if (/^\d{4}-YTD$/i.test(period.trim())) {
    const year = period.trim().slice(0, 4);
    return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
  if (/^\d{4}$/.test(period.trim())) {
    const year = period.trim();
    return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
  return getMonthRangeForDate(period);
}

function inferPeriodMultiplier(period: string): number {
  const trimmed = period.trim();
  const customMatch = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (customMatch) {
    const [fy, fm, fd] = customMatch[1].split('-').map(Number);
    const [ty, tm, td] = customMatch[2].split('-').map(Number);
    const startMs = Date.UTC(fy, fm - 1, fd);
    const endMs = Date.UTC(ty, tm - 1, td);
    const days = Math.max(1, Math.floor((endMs - startMs) / 86_400_000) + 1);
    return (days / 365.25) * 12;
  }
  if (/^\d{4}$/.test(trimmed)) {
    return 12;
  }
  if (/^\d{4}-YTD$/i.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const now = new Date();
    const curYear = now.getFullYear();
    if (year < curYear) return 12;
    if (year > curYear) return 0;
    const startMs = Date.UTC(year, 0, 1);
    const endMs = Date.UTC(year + 1, 0, 1);
    const daysInYear = Math.round((endMs - startMs) / 86_400_000);
    const dayOfYear = Math.max(
      1,
      Math.floor((Date.UTC(year, now.getMonth(), now.getDate()) - startMs) / 86_400_000) + 1,
    );
    return (dayOfYear / daysInYear) * 12;
  }
  return 1;
}

function resolveCategoryPeriodLimit(
  cat: BudgetCategoryStatus,
  period: string,
  explicitMultiplier?: number,
): number {
  if (cat.monthlyLimit <= 0) return 0;
  if (typeof explicitMultiplier === 'number' && Number.isFinite(explicitMultiplier) && explicitMultiplier > 0) {
    return Math.round(cat.monthlyLimit * explicitMultiplier * 100) / 100;
  }
  if (Number.isFinite(cat.remainingCad)) {
    const derived = Math.round((cat.spentCad + cat.remainingCad) * 100) / 100;
    if (derived > 0) return derived;
  }
  const fallbackMultiplier = inferPeriodMultiplier(period);
  return Math.round(cat.monthlyLimit * fallbackMultiplier * 100) / 100;
}

function recurringMonthlyAmount(amount: number, cadence: RecurringCadence): number {
  const abs = Math.abs(amount);
  switch (cadence) {
    case 'weekly':
      return abs * (52 / 12);
    case 'biweekly':
      return abs * (26 / 12);
    case 'quarterly':
      return abs / 3;
    case 'annual':
      return abs / 12;
    case 'monthly':
    default:
      return abs;
  }
}

/* -------------------------------------------------------------------------- */
/* 1. Overview Recommendations                                                */
/* -------------------------------------------------------------------------- */

export interface OverviewRecommendationCallbacks {
  onNavigate?: (path: string) => void;
}

export interface OverviewRecommendationOptions {
  fhsaEligible?: boolean;
  budgetSplit?: BudgetSplitConfig;
}

export function buildOverviewRecommendations(
  data: DashboardResponse,
  _callbacks?: OverviewRecommendationCallbacks,
  options?: OverviewRecommendationOptions,
): RecommendationItem[] {
  const items: RecommendationItem[] = [];
  const split = resolveSplitTargets(options?.budgetSplit, data.budgetSummary.buckets);
  const cf = data.cashFlowThisMonth;
  const cfMonth = cf.month;
  const monthRange = cfMonth ? getMonthRangeForDate(cfMonth) : null;

  // 1. Sync / connection health
  const brokenConn = data.connectionsHealth.items.find(
    (c) => c.status === 'needs_reauth' || c.status === 'error',
  );
  if (brokenConn) {
    const isReauth = brokenConn.status === 'needs_reauth';
    items.push({
      id: `ov-conn-${brokenConn.id}`,
      priority: 'high',
      badgeLabel: isReauth ? '2FA Required' : 'Sync Error',
      title: `Reconnect ${brokenConn.institutionName}`,
      detail: brokenConn.lastError
        ? `${brokenConn.lastError} — re-authenticate so balances and transactions stay current.`
        : `Your ${brokenConn.institutionName} link needs attention before your next sync.`,
      actionLabel: 'Fix Connection',
      actionTo: buildAccountsHref({ tab: 'sync', connectionId: brokenConn.id }),
    });
  }

  // 2. Budget overrun or setup
  if (data.budgetSummary.totalBudgetedCad > 0) {
    const { totalSpentCad, totalBudgetedCad, topOverspent } = data.budgetSummary;
    const remaining = totalBudgetedCad - totalSpentCad;
    const usedPct = (totalSpentCad / totalBudgetedCad) * 100;
    if (remaining < 0 || topOverspent.length > 0) {
      const topCat = topOverspent[0];
      const budgetHref = buildBudgetHref({
        tab: 'categories',
        month: topCat?.month ?? cfMonth,
        ...(topCat?.categoryId
          ? { categoryId: topCat.categoryId }
          : topCat
            ? { category: topCat.category }
            : { status: 'over' }),
      });
      items.push({
        id: 'ov-budget-over',
        priority: 'high',
        badgeLabel: 'Over Budget',
        title: topCat
          ? `${topCat.category} is over limit (${formatCurrency(topCat.spentCad, 'CAD', { decimals: 0 })} / ${formatCurrency(topCat.limitCad, 'CAD', { decimals: 0 })})`
          : `Monthly spending exceeds budget by ${formatCurrency(Math.abs(remaining), 'CAD')}`,
        detail: `Total spent ${formatCurrency(totalSpentCad, 'CAD')} of ${formatCurrency(totalBudgetedCad, 'CAD')} (${formatPct(usedPct, false, 1)}). Review over-limit categories and adjust discretionary spending.`,
        actionLabel: 'Review Budget',
        actionTo: budgetHref,
        ...(topCat && monthRange
          ? {
              secondaryActionLabel: 'View Charges',
              secondaryActionTo: buildTransactionsHref({
                category: topCat.category,
                from: monthRange.from,
                to: monthRange.to,
                includeTransfers: false,
              }),
            }
          : {}),
      });
    }
  } else {
    items.push({
      id: 'ov-budget-setup',
      priority: 'opportunity',
      badgeLabel: 'Setup',
      title: 'Set monthly category limits',
      detail: `You have ${formatCurrency(data.budgetSummary.totalSpentCad, 'CAD')} in spending this month without category caps. Adding limits unlocks daily pacing alerts.`,
      actionLabel: 'Set Limits',
      actionTo: buildBudgetHref({ tab: 'categories', month: cfMonth }),
    });
  }

  // 3. Pending review queue (newly synced / imported transactions)
  if ((data.pendingReviewCount ?? 0) > 0) {
    const count = data.pendingReviewCount ?? 0;
    items.push({
      id: 'ov-pending-review',
      priority: 'medium',
      badgeLabel: `${count} To Review`,
      title: `Review ${count} newly synced ${count === 1 ? 'transaction' : 'transactions'}`,
      detail: 'Confirm suggested categories and buckets so your cash-flow split and budget pacing stay accurate.',
      actionLabel: 'Review Transactions',
      actionTo: buildTransactionsHref({ review: true }),
    });
  }

  // 4. Custom allocation cash-flow imbalance (respects user's budgetSplit)
  const needsBucket = data.budgetSummary.buckets.find((b) => b.bucket === 'needs');
  const wantsBucket = data.budgetSummary.buckets.find((b) => b.bucket === 'wants');
  if (cf.incomeCad > 0 && split.savings > 0) {
    const targetSavingsCad = cf.incomeCad * (split.savings / 100);
    const savingsGap = targetSavingsCad - cf.netSavingsCad;
    if (cf.savingsRatePct < split.savings && savingsGap > 25) {
      const wantsOver = Boolean(wantsBucket && wantsBucket.actualPct > split.wants);
      const needsOver = Boolean(needsBucket && needsBucket.actualPct > split.needs);
      const driver = wantsOver && wantsBucket
        ? `Wants are at ${formatPct(wantsBucket.actualPct, false, 1)} (target ${split.wants}%, ${formatCurrency(wantsBucket.spentCad, 'CAD', { decimals: 0 })})`
        : needsOver && needsBucket
          ? `Needs are at ${formatPct(needsBucket.actualPct, false, 1)} (target ${split.needs}%, ${formatCurrency(needsBucket.spentCad, 'CAD', { decimals: 0 })})`
          : `Savings rate is ${formatPct(cf.savingsRatePct, false, 1)}`;
      const focusBucket = wantsOver ? 'wants' : needsOver ? 'needs' : undefined;
      items.push({
        id: 'ov-savings-gap',
        priority: cf.savingsRatePct < split.savings * 0.5 ? 'high' : 'medium',
        badgeLabel: `${formatPct(cf.savingsRatePct, false, 1)} Saved`,
        title: `Free up ${formatCurrency(savingsGap, 'CAD', { decimals: 0 })}/mo to hit ${split.savings}% savings`,
        detail: `${driver}. Redirecting ${formatCurrency(savingsGap, 'CAD', { decimals: 0 })} this month brings your savings rate to ${split.savings}% (${formatCurrency(targetSavingsCad, 'CAD', { decimals: 0 })}).`,
        actionLabel: 'Inspect Allocation',
        actionTo: buildBudgetHref({ month: cfMonth, section: 'split', hash: 'split-heading' }),
        ...(focusBucket && monthRange
          ? {
              secondaryActionLabel: focusBucket === 'wants' ? 'View Wants' : 'View Needs',
              secondaryActionTo: buildTransactionsHref({
                bucket: focusBucket,
                from: monthRange.from,
                to: monthRange.to,
                includeTransfers: false,
              }),
            }
          : {}),
      });
    }
  }

  // 5. High-interest credit card / liability paydown
  const topCreditDebt = [...data.accountsSummary]
    .filter((a) => !a.isHidden && a.accountClass === 'credit' && Math.abs(a.totalValueCad) >= 500)
    .sort((a, b) => Math.abs(b.totalValueCad) - Math.abs(a.totalValueCad))[0];
  if (topCreditDebt) {
    const debtAmt = Math.abs(topCreditDebt.totalValueCad);
    items.push({
      id: `ov-debt-${topCreditDebt.id}`,
      priority: 'medium',
      badgeLabel: 'Debt Focus',
      title: `Pay down ${topCreditDebt.name} (${formatCurrency(debtAmt, 'CAD')})`,
      detail: `Clearing this revolving balance avoids ~20% APR interest (~${formatCurrency((debtAmt * 0.2) / 12, 'CAD')}/mo) and lifts your net worth directly.`,
      actionLabel: 'Model Paydown',
      actionTo: buildPlannerHref({ focus: 'debt' }),
      secondaryActionLabel: 'View Account',
      secondaryActionTo: buildAccountsHref({ tab: 'accounts', accountId: topCreditDebt.id }),
    });
  }

  // 6. Registered CRA room & idle cash deployment
  const tfsaRoom = data.registeredRooms.find((r) => r.accountType === 'tfsa');
  const fhsaRoom = options?.fhsaEligible
    ? data.registeredRooms.find((r) => r.accountType === 'fhsa')
    : undefined;
  const topRoom =
    fhsaRoom && fhsaRoom.remainingRoom >= 500
      ? fhsaRoom
      : tfsaRoom && tfsaRoom.remainingRoom >= 500
        ? tfsaRoom
        : data.registeredRooms.find(
            (r) => r.remainingRoom >= 500 && (options?.fhsaEligible || r.accountType !== 'fhsa'),
          );

  if (topRoom && data.liquidCashCad >= 1000) {
    const deployable = Math.min(topRoom.remainingRoom, Math.round(data.liquidCashCad * 0.5));
    if (deployable >= 250) {
      items.push({
        id: `ov-room-${topRoom.accountType}`,
        priority: 'opportunity',
        badgeLabel: `${topRoom.accountType.toUpperCase()} Room`,
        title: `Deploy ${formatCurrency(deployable, 'CAD', { decimals: 0 })} into your ${topRoom.accountType.toUpperCase()}`,
        detail: `You hold ${formatCurrency(data.liquidCashCad, 'CAD', { decimals: 0 })} in liquid cash and have ${formatCurrency(topRoom.remainingRoom, 'CAD', { decimals: 0 })} of ${topRoom.accountType.toUpperCase()} contribution room left for tax-sheltered growth.`,
        actionLabel: 'Open Investments',
        actionTo: buildInvestmentsHref({
          tab: 'contribution',
          accountType: topRoom.accountType,
        }),
        secondaryActionLabel: 'Adjust Room',
        secondaryActionTo: buildAccountsHref({
          tab: 'accounts',
          room: topRoom.accountType,
          hash: 'registered-rooms',
        }),
      });
    }
  }

  if (items.length === 0) {
    items.push({
      id: 'ov-healthy',
      priority: 'positive',
      badgeLabel: 'On Track',
      title: 'Cash flow, budgets, and accounts are healthy',
      detail: `Your net worth is ${formatCurrency(data.netWorthCad, 'CAD')} with a ${formatPct(cf.savingsRatePct, false, 1)} savings rate this month. Run a long-term scenario in Planning Lab to optimize your target.`,
      actionLabel: 'Open Planning Lab',
      actionTo: buildPlannerHref(),
    });
  }

  return items;
}

/* -------------------------------------------------------------------------- */
/* 2. Budget & Salary Recommendations                                         */
/* -------------------------------------------------------------------------- */

export interface BudgetRecommendationCallbacks {
  onQuickEditCategory: (cat: BudgetCategoryStatus) => void;
  onViewCategoryTransactions: (categoryName: string) => void;
  onOpenGoalModal: (goalId: string) => void;
  onOpenSalaryModal: () => void;
  onFilterBucket?: (bucket: 'needs' | 'wants' | 'savings') => void;
  onOpenBill?: (billId: string) => void;
  onNavigate?: (path: string) => void;
}

export interface BudgetPacingContext {
  dayOfMonth: number;
  daysInMonth: number;
  elapsedRatio: number;
  state: 'past' | 'current' | 'future';
}

export interface BudgetRecommendationOptions {
  budgetSplit?: BudgetSplitConfig;
  periodMultiplier?: number;
}

export function buildBudgetRecommendations(
  overview: BudgetOverviewResponse,
  pacing: BudgetPacingContext,
  monthlyNetSalaryCad: number,
  callbacks: BudgetRecommendationCallbacks,
  options?: BudgetRecommendationOptions,
): RecommendationItem[] {
  const items: RecommendationItem[] = [];
  const daysLeft = Math.max(1, pacing.daysInMonth - pacing.dayOfMonth);
  const split = resolveSplitTargets(options?.budgetSplit, overview.bucketBreakdown);
  const periodBounds = inferBudgetPeriodBounds(overview.month);
  const inferredMultiplier =
    typeof options?.periodMultiplier === 'number' &&
    Number.isFinite(options.periodMultiplier) &&
    options.periodMultiplier > 0
      ? options.periodMultiplier
      : inferPeriodMultiplier(overview.month);
  const isMultiMonth = inferredMultiplier > 1.25;

  // 1. Over-budget categories (using period-scaled limit!)
  const overCats = [...overview.categories]
    .map((cat) => ({
      cat,
      periodLimit: resolveCategoryPeriodLimit(cat, overview.month, options?.periodMultiplier),
    }))
    .filter((entry) => entry.periodLimit > 0 && entry.cat.spentCad > entry.periodLimit)
    .sort((a, b) => b.cat.spentCad - b.periodLimit - (a.cat.spentCad - a.periodLimit));

  for (const { cat, periodLimit } of overCats.slice(0, 2)) {
    const overrun = cat.spentCad - periodLimit;
    const pct = (cat.spentCad / periodLimit) * 100;
    items.push({
      id: `bd-over-${cat.id}`,
      priority: 'high',
      badgeLabel: `+${formatCurrency(overrun, 'CAD', { decimals: 0 })} Over`,
      title: `${cat.name} exceeded its ${formatCurrency(periodLimit, 'CAD', { decimals: 0 })} limit`,
      detail: `Spent ${formatCurrency(cat.spentCad, 'CAD')} (${formatPct(pct, false, 0)} of budget). Inspect ${cat.name} charges or raise the limit if this baseline changed.`,
      actionLabel: 'Inspect Spend',
      onAction: () => callbacks.onViewCategoryTransactions(cat.name),
      secondaryActionLabel: 'Edit Limit',
      secondaryActionTo: buildBudgetHref({
        tab: 'categories',
        month: overview.month,
        categoryId: cat.id,
        editLimit: true,
      }),
      onSecondaryAction: () => callbacks.onQuickEditCategory(cat),
    });
  }

  // 2. Fast-pacing "Watch" categories in current period
  if (pacing.state === 'current' && pacing.elapsedRatio > 0 && pacing.elapsedRatio < 1) {
    const watchCats = [...overview.categories]
      .map((cat) => ({
        cat,
        periodLimit: resolveCategoryPeriodLimit(cat, overview.month, options?.periodMultiplier),
      }))
      .filter(
        ({ cat, periodLimit }) =>
          periodLimit > 0 &&
          cat.spentCad <= periodLimit &&
          cat.spentCad / (periodLimit * pacing.elapsedRatio) > 1.1,
      )
      .sort(
        (a, b) =>
          b.cat.spentCad / (b.periodLimit * pacing.elapsedRatio) -
          a.cat.spentCad / (a.periodLimit * pacing.elapsedRatio),
      );

    const topWatchEntry = watchCats[0];
    if (topWatchEntry) {
      const { cat: topWatch, periodLimit } = topWatchEntry;
      const projected = topWatch.spentCad / pacing.elapsedRatio;
      const remaining = Math.max(0, periodLimit - topWatch.spentCad);
      const dailyCap = remaining / daysLeft;
      items.push({
        id: `bd-watch-${topWatch.id}`,
        priority: 'medium',
        badgeLabel: 'Fast Pacing',
        title: `${topWatch.name} is pacing toward ${formatCurrency(projected, 'CAD', { decimals: 0 })}`,
        detail: `At day ${pacing.dayOfMonth} of ${pacing.daysInMonth}, you have ${formatCurrency(remaining, 'CAD', { decimals: 0 })} left. Keep ${topWatch.name} under ${formatCurrency(dailyCap, 'CAD')}/day for the next ${daysLeft} days to stay under ${formatCurrency(periodLimit, 'CAD', { decimals: 0 })}.`,
        actionLabel: 'Edit Limit',
        actionTo: buildBudgetHref({
          tab: 'categories',
          month: overview.month,
          categoryId: topWatch.id,
          editLimit: true,
        }),
        onAction: () => callbacks.onQuickEditCategory(topWatch),
      });
    }
  }

  // 3. Salary profile missing
  if (!overview.salaryProfile || monthlyNetSalaryCad <= 0) {
    items.push({
      id: 'bd-salary-missing',
      priority: 'opportunity',
      badgeLabel: 'Setup',
      title: 'Configure your paycheque in Salary Studio',
      detail:
        'Adding your gross pay, deductions, and employer RRSP match gives you an accurate expected-net baseline and savings rate.',
      actionLabel: 'Edit Paycheque',
      onAction: callbacks.onOpenSalaryModal,
    });
  }

  // 4. Custom allocation drift (respects budgetSplit)
  const incomeCad = overview.actualIncomeThisMonthCad;
  const needsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'needs');
  const wantsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'wants');
  const savingsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'savings');
  const needsCad = needsSummary?.spentCad ?? 0;
  const wantsCad = wantsSummary?.spentCad ?? 0;
  const needsPct = needsSummary?.actualPct ?? 0;
  const wantsPct = wantsSummary?.actualPct ?? 0;
  const savingsCad =
    savingsSummary?.spentCad ?? Math.max(0, incomeCad - overview.totalSpentThisMonthCad);
  const savingsPct = incomeCad > 0 ? (savingsCad / incomeCad) * 100 : 0;

  if (incomeCad > 0 && split.savings > 0 && savingsPct < split.savings) {
    const targetSavingsCad = incomeCad * (split.savings / 100);
    const neededSavings = targetSavingsCad - savingsCad;
    if (neededSavings > 25) {
      const wantsOver = wantsPct > split.wants;
      const needsOver = needsPct > split.needs;
      const targetBucket: 'wants' | 'needs' | 'savings' = wantsOver
        ? 'wants'
        : needsOver
          ? 'needs'
          : 'savings';
      const topTarget = wantsOver
        ? `trimming Wants (${formatPct(wantsPct, false, 1)} vs ${split.wants}% target, ${formatCurrency(wantsCad, 'CAD', { decimals: 0 })})`
        : needsOver
          ? `reducing Needs (${formatPct(needsPct, false, 1)} vs ${split.needs}% target, ${formatCurrency(needsCad, 'CAD', { decimals: 0 })})`
          : `boosting monthly savings transfers`;
      items.push({
        id: 'bd-503020',
        priority: savingsPct < 0 ? 'high' : 'medium',
        badgeLabel: `${formatPct(savingsPct, false, 1)} Saved`,
        title: `Close the ${formatCurrency(neededSavings, 'CAD', { decimals: 0 })} gap to a ${split.savings}% savings rate`,
        detail: `Focus on ${topTarget} to move from ${formatCurrency(savingsCad, 'CAD', { decimals: 0 })} saved toward ${formatCurrency(targetSavingsCad, 'CAD', { decimals: 0 })}${isMultiMonth ? ' for this period' : '/mo'}.`,
        ...(targetBucket === 'wants' || targetBucket === 'needs'
          ? {
              actionLabel: targetBucket === 'wants' ? 'Review Wants' : 'Review Needs',
              actionTo: buildBudgetHref({
                tab: 'categories',
                month: overview.month,
                bucket: targetBucket,
              }),
              ...(callbacks.onFilterBucket
                ? { onAction: () => callbacks.onFilterBucket?.(targetBucket) }
                : {}),
              ...(periodBounds
                ? {
                    secondaryActionLabel: 'View Transactions',
                    secondaryActionTo: buildTransactionsHref({
                      bucket: targetBucket,
                      from: periodBounds.from,
                      to: periodBounds.to,
                      includeTransfers: false,
                    }),
                  }
                : {}),
            }
          : {
              actionLabel: 'View Savings',
              actionTo: buildTransactionsHref({
                bucket: 'savings',
                ...(periodBounds ? { from: periodBounds.from, to: periodBounds.to } : {}),
                includeTransfers: false,
              }),
              secondaryActionLabel: 'Model in Planner',
              secondaryActionTo: buildPlannerHref({ extraSavings: Math.round(neededSavings) }),
            }),
      });
    }
  }

  // 5. Top recurring subscription/want review (normalized to monthly CAD)
  const activeWantsRecurring = overview.recurringItems
    .filter((r) => r.active && !r.isIncome && r.bucket === 'wants')
    .map((r) => ({ item: r, monthlyCad: recurringMonthlyAmount(r.amount, r.cadence) }))
    .sort((a, b) => b.monthlyCad - a.monthlyCad);
  if (activeWantsRecurring.length > 0) {
    const totalWantsMonthly = activeWantsRecurring.reduce((sum, r) => sum + r.monthlyCad, 0);
    const topSub = activeWantsRecurring[0].item;
    if (totalWantsMonthly >= 50) {
      items.push({
        id: `bd-sub-${topSub.id}`,
        priority: 'opportunity',
        badgeLabel: 'Recurring',
        title: `Audit ${activeWantsRecurring.length} recurring discretionary ${activeWantsRecurring.length === 1 ? 'bill' : 'bills'} (${formatCurrency(totalWantsMonthly, 'CAD', { decimals: 0 })}/mo)`,
        detail: `Largest discretionary recurring item is ${topSub.name} at ${formatCurrency(topSub.amount, 'CAD')} (${topSub.cadence}). Trimming unused subscriptions directly boosts monthly surplus.`,
        actionLabel: 'Manage Bills',
        actionTo: buildBudgetHref({
          tab: 'bills',
          month: overview.month,
          billId: topSub.id,
        }),
        ...(callbacks.onOpenBill
          ? { onAction: () => callbacks.onOpenBill?.(topSub.id) }
          : {}),
        secondaryActionLabel: 'View Charges',
        secondaryActionTo: buildTransactionsHref({
          search: topSub.merchant || topSub.name,
          includeTransfers: false,
        }),
      });
    }
  }

  // 6. Savings goal behind target date
  const offPaceGoal = overview.savingsGoals.find((g) => {
    if (!g.targetDate || g.currentAmount >= g.targetAmount) return false;
    const targetMs = Date.parse(g.targetDate);
    if (!Number.isFinite(targetMs)) return false;
    const monthsLeft = Math.max(
      1,
      Math.round((targetMs - Date.now()) / (1000 * 60 * 60 * 24 * 30.4)),
    );
    const requiredPerMonth = (g.targetAmount - g.currentAmount) / monthsLeft;
    return requiredPerMonth > g.monthlyContribution * 1.1;
  });
  if (offPaceGoal) {
    const targetMs = Date.parse(offPaceGoal.targetDate ?? '');
    const monthsLeft = Math.max(
      1,
      Math.round((targetMs - Date.now()) / (1000 * 60 * 60 * 24 * 30.4)),
    );
    const requiredPerMonth = (offPaceGoal.targetAmount - offPaceGoal.currentAmount) / monthsLeft;
    const boost = requiredPerMonth - offPaceGoal.monthlyContribution;
    items.push({
      id: `bd-goal-${offPaceGoal.id}`,
      priority: 'opportunity',
      badgeLabel: 'Goal Pace',
      title: `Increase "${offPaceGoal.name}" by ${formatCurrency(boost, 'CAD', { decimals: 0 })}/mo`,
      detail: `At ${formatCurrency(offPaceGoal.monthlyContribution, 'CAD', { decimals: 0 })}/mo, you'll miss your ${offPaceGoal.targetDate} target. Raising it to ${formatCurrency(requiredPerMonth, 'CAD', { decimals: 0 })}/mo keeps it on schedule.`,
      actionLabel: 'Adjust Goal',
      onAction: () => callbacks.onOpenGoalModal(offPaceGoal.id),
      secondaryActionLabel: 'View Goals',
      secondaryActionTo: buildBudgetHref({
        tab: 'bills',
        month: overview.month,
        goalId: offPaceGoal.id,
      }),
    });
  }

  if (items.length === 0) {
    items.push({
      id: 'bd-ontrack',
      priority: 'positive',
      badgeLabel: 'On Track',
      title: 'All budget categories are pacing within limits',
      detail: `You've spent ${formatCurrency(overview.totalSpentThisMonthCad, 'CAD')} of ${formatCurrency(overview.totalBudgetedCad, 'CAD')} budgeted with no categories over limit.`,
      actionLabel: 'Open Planning Lab',
      actionTo: buildPlannerHref(),
    });
  }

  return items;
}

/* -------------------------------------------------------------------------- */
/* 3. Transactions Recommendations                                            */
/* -------------------------------------------------------------------------- */

export interface TransactionRecommendationCallbacks {
  onFilterUncategorized: (categoryName: string) => void;
  onApplyRules: () => void;
  onShowTransfersOnly: () => void;
  onCreateRuleForMerchant: (merchantPattern: string, suggestedCategory?: string) => void;
  onShowPendingOnly?: () => void;
  onFilterMerchantWants?: (merchant: string) => void;
}

export interface TransactionRecommendationOptions {
  pendingReviewCount?: number;
  budgetSplit?: BudgetSplitConfig;
}

function matchesAnyRule(rules: CategorizationRule[], description: string, merchant: string): boolean {
  const descLower = description.toLowerCase();
  const merchLower = merchant.toLowerCase();
  for (const r of rules) {
    if (!r.enabled) continue;
    const p = r.pattern.trim().toLowerCase();
    if (!p) continue;
    if (r.matchType === 'contains' && (descLower.includes(p) || merchLower.includes(p))) return true;
    if (r.matchType === 'starts_with' && (descLower.startsWith(p) || merchLower.startsWith(p)))
      return true;
    if (r.matchType === 'regex') {
      try {
        const re = new RegExp(r.pattern, 'i');
        if (re.test(description) || re.test(merchant)) return true;
      } catch {
        // ignore invalid regex
      }
    }
  }
  return false;
}

export function buildTransactionRecommendations(
  transactions: Transaction[],
  rules: CategorizationRule[],
  totalInflowCad: number,
  totalOutflowCad: number,
  callbacks: TransactionRecommendationCallbacks,
  options?: TransactionRecommendationOptions,
): RecommendationItem[] {
  const pendingReviewTxs = transactions.filter((t) => t.reviewState === 'pending');
  const pendingCount = Math.max(pendingReviewTxs.length, options?.pendingReviewCount ?? 0);

  if (transactions.length === 0 && pendingCount === 0) {
    return [];
  }

  const items: RecommendationItem[] = [];
  const split = resolveSplitTargets(options?.budgetSplit);
  const splitLabel = formatSplitLabel(split).replace(/ \/ /g, '/');

  // 0. Pending review queue items (newly synced / imported)
  if (pendingCount > 0) {
    const sample = pendingReviewTxs[0];
    const sampleLabel = sample
      ? sample.displayMerchant || sample.merchant || sample.description
      : '';
    items.push({
      id: 'tx-pending-review',
      priority: 'high',
      badgeLabel: `${pendingCount} Needs Review`,
      title: `Review ${pendingCount} newly synced ${pendingCount === 1 ? 'transaction' : 'transactions'}`,
      detail: sampleLabel
        ? `Entries like "${sampleLabel}" were imported or synced and are awaiting confirmation.`
        : `You have ${pendingCount} newly imported or synced transactions awaiting category confirmation.`,
      actionLabel: 'Review Queue',
      ...(callbacks.onShowPendingOnly
        ? { onAction: callbacks.onShowPendingOnly }
        : { actionTo: buildTransactionsHref({ review: true }) }),
      ...(pendingReviewTxs.length > 0 ? { relatedTransactions: pendingReviewTxs } : {}),
    });
  }

  // 1. Uncategorized / Other transactions
  const uncatTxs = transactions.filter(
    (t) =>
      !t.isTransfer &&
      (!t.category ||
        t.category.toLowerCase() === 'uncategorized' ||
        t.category.toLowerCase() === 'other'),
  );
  if (uncatTxs.length > 0) {
    const uncatSum = uncatTxs.reduce((s, t) => s + Math.abs(t.amountCad), 0);
    const sampleName = uncatTxs[0].displayMerchant || uncatTxs[0].merchant || uncatTxs[0].description;
    const targetCategory = uncatTxs[0].category || 'Uncategorized';
    items.push({
      id: 'tx-uncategorized',
      priority: 'high',
      badgeLabel: `${uncatTxs.length} Uncategorized`,
      title: `Categorize ${uncatTxs.length} uncategorized ${uncatTxs.length === 1 ? 'entry' : 'entries'} (${formatCurrency(uncatSum, 'CAD')})`,
      detail: `Entries like "${sampleName}" are sitting in ${targetCategory}. Assigning categories keeps your ${splitLabel} split and category budgets accurate.`,
      actionLabel: `Filter ${targetCategory}`,
      onAction: () => callbacks.onFilterUncategorized(targetCategory),
      relatedTransactions: uncatTxs,
    });
  }

  // 2. Suspected unmarked internal transfers (e.g. virement / paiement / transfer keywords)
  const suspectTransfers = transactions.filter((t) => {
    if (t.isTransfer) return false;
    const text = `${t.description} ${t.merchant} ${t.category}`.toLowerCase();
    return (
      /\b(transfer|virement|paiement\s+(mastercard|visa|carte)|credit\s+card\s+payment|nbdb|questrade|wealthsimple)\b/i.test(
        text,
      )
    );
  });
  if (suspectTransfers.length > 0) {
    const sumSuspect = suspectTransfers.reduce((s, t) => s + Math.abs(t.amountCad), 0);
    items.push({
      id: 'tx-suspect-transfers',
      priority: 'high',
      badgeLabel: `${suspectTransfers.length} Possible Transfer${suspectTransfers.length === 1 ? '' : 's'}`,
      title: `Review ${suspectTransfers.length} possible unmarked internal ${suspectTransfers.length === 1 ? 'transfer' : 'transfers'}`,
      detail: `${formatCurrency(sumSuspect, 'CAD')} in rows like "${suspectTransfers[0].displayMerchant || suspectTransfers[0].merchant || suspectTransfers[0].description}" look like account transfers. Running Rules & pairing prevents double-counting.`,
      actionLabel: 'Apply Rules Now',
      onAction: callbacks.onApplyRules,
      relatedTransactions: suspectTransfers,
    });
  }

  // 3. Repeated merchant without an auto-categorization rule
  const merchantGroups = new Map<
    string,
    { label: string; count: number; totalCad: number; category: string; txs: Transaction[] }
  >();
  for (const t of transactions) {
    if (t.isTransfer || t.amountCad >= 0) continue;
    const label = (t.merchant || t.description || '').trim();
    if (!label) continue;
    if (matchesAnyRule(rules, t.description, t.merchant)) continue;
    const key = label.toLowerCase();
    const existing = merchantGroups.get(key);
    if (existing) {
      existing.count += 1;
      existing.totalCad += Math.abs(t.amountCad);
      existing.txs.push(t);
    } else {
      merchantGroups.set(key, {
        label,
        count: 1,
        totalCad: Math.abs(t.amountCad),
        category: t.category,
        txs: [t],
      });
    }
  }

  const topUnruled = Array.from(merchantGroups.values())
    .filter((g) => g.count >= 2)
    .sort((a, b) => b.totalCad - a.totalCad)[0];

  if (topUnruled) {
    items.push({
      id: `tx-rule-${topUnruled.label.toLowerCase()}`,
      priority: 'opportunity',
      badgeLabel: `${topUnruled.count}× Repeat`,
      title: `Automate "${topUnruled.label}" with a categorization rule`,
      detail: `${topUnruled.count} transactions totaling ${formatCurrency(topUnruled.totalCad, 'CAD')} have no matching rule yet. Creating one auto-tags future imports.`,
      actionLabel: 'Create Rule',
      onAction: () => callbacks.onCreateRuleForMerchant(topUnruled.label, topUnruled.category),
      relatedTransactions: topUnruled.txs,
    });
  }

  // 4. Top discretionary spending merchant in current view
  const wantsByMerchant = new Map<
    string,
    { label: string; searchTerm: string; totalCad: number; count: number; txs: Transaction[] }
  >();
  for (const t of transactions) {
    if (t.isTransfer || t.amountCad >= 0 || t.bucket !== 'wants') continue;
    const searchTerm = (t.displayMerchant || t.merchant || t.description || '').trim();
    if (!searchTerm) continue;
    const key = searchTerm.toLowerCase();
    const prev = wantsByMerchant.get(key);
    if (prev) {
      prev.totalCad += Math.abs(t.amountCad);
      prev.count += 1;
      prev.txs.push(t);
    } else {
      wantsByMerchant.set(key, {
        label: searchTerm,
        searchTerm,
        totalCad: Math.abs(t.amountCad),
        count: 1,
        txs: [t],
      });
    }
  }
  const topWantMerchant = Array.from(wantsByMerchant.values()).sort(
    (a, b) => b.totalCad - a.totalCad,
  )[0];
  if (topWantMerchant && topWantMerchant.totalCad >= 100) {
    const shareOfOutflows =
      totalOutflowCad > 0 ? (topWantMerchant.totalCad / totalOutflowCad) * 100 : 0;
    items.push({
      id: `tx-top-want-${topWantMerchant.label.toLowerCase()}`,
      priority: 'medium',
      badgeLabel: 'Top Discretionary',
      title: `${topWantMerchant.label} is your #1 Wants spend (${formatCurrency(topWantMerchant.totalCad, 'CAD')})`,
      detail: `Across ${topWantMerchant.count} ${topWantMerchant.count === 1 ? 'charge' : 'charges'}, this accounts for ${formatPct(shareOfOutflows, false, 1)} of filtered outflows. Cutting by 25% saves ${formatCurrency(topWantMerchant.totalCad * 0.25, 'CAD')}.`,
      actionLabel: 'Filter Wants',
      ...(callbacks.onFilterMerchantWants
        ? { onAction: () => callbacks.onFilterMerchantWants?.(topWantMerchant.searchTerm) }
        : {
            actionTo: buildTransactionsHref({
              search: topWantMerchant.searchTerm,
              bucket: 'wants',
              includeTransfers: false,
            }),
          }),
      relatedTransactions: topWantMerchant.txs,
    });
  }

  // 5. Net outflow warning if outflows > inflows in current view
  if (totalInflowCad > 0 && totalOutflowCad > totalInflowCad) {
    const deficit = totalOutflowCad - totalInflowCad;
    items.push({
      id: 'tx-cashflow-deficit',
      priority: 'medium',
      badgeLabel: 'Net Outflow',
      title: `Outflows exceed inflows by ${formatCurrency(deficit, 'CAD')} in this view`,
      detail: `${formatCurrency(totalOutflowCad, 'CAD')} out vs ${formatCurrency(totalInflowCad, 'CAD')} in. Check for unpaired transfers or one-off expenses skewing the period.`,
      actionLabel: 'Inspect Transfers',
      onAction: callbacks.onShowTransfersOnly,
    });
  }

  if (items.length === 0) {
    items.push({
      id: 'tx-clean',
      priority: 'positive',
      badgeLabel: 'Clean Ledger',
      title: 'All visible transactions are categorized and transfer-checked',
      detail: `${transactions.length} transactions reviewed with no uncategorized entries or unmarked transfers detected.`,
      actionLabel: 'View Budget',
      actionTo: buildBudgetHref(),
    });
  }

  return items;
}

