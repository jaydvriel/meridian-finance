import type {
  BudgetCategoryStatus,
  BudgetOverviewResponse,
  DashboardResponse,
} from '@shared/types/api';
import type { CategorizationRule, Transaction } from '@shared/types/finance';
import type { RecommendationItem } from '../components/ui/RecommendationsBox';
import { formatCurrency, formatPct } from './format';

const MAX_ITEMS = 4;

/* -------------------------------------------------------------------------- */
/* 1. Overview Recommendations                                                */
/* -------------------------------------------------------------------------- */

export interface OverviewRecommendationCallbacks {
  onNavigate: (path: string) => void;
}

export function buildOverviewRecommendations(
  data: DashboardResponse,
  callbacks: OverviewRecommendationCallbacks,
  options?: { fhsaEligible?: boolean },
): RecommendationItem[] {
  const items: RecommendationItem[] = [];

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
      onAction: () => callbacks.onNavigate('/accounts'),
    });
  }

  // 2. Budget overrun or setup
  if (data.budgetSummary.totalBudgetedCad > 0) {
    const { totalSpentCad, totalBudgetedCad, topOverspent } = data.budgetSummary;
    const remaining = totalBudgetedCad - totalSpentCad;
    const usedPct = (totalSpentCad / totalBudgetedCad) * 100;
    if (remaining < 0 || topOverspent.length > 0) {
      const topCat = topOverspent[0];
      items.push({
        id: 'ov-budget-over',
        priority: 'high',
        badgeLabel: 'Over Budget',
        title: topCat
          ? `${topCat.category} is over limit (${formatCurrency(topCat.spentCad, 'CAD', { decimals: 0 })} / ${formatCurrency(topCat.limitCad, 'CAD', { decimals: 0 })})`
          : `Monthly spending exceeds budget by ${formatCurrency(Math.abs(remaining), 'CAD')}`,
        detail: `Total spent ${formatCurrency(totalSpentCad, 'CAD')} of ${formatCurrency(totalBudgetedCad, 'CAD')} (${formatPct(usedPct, false, 1)}). Review over-limit categories and adjust discretionary spending.`,
        actionLabel: 'Review Budget',
        onAction: () => callbacks.onNavigate('/budget'),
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
      onAction: () => callbacks.onNavigate('/budget'),
    });
  }

  // 3. 50 / 30 / 20 cash-flow imbalance
  const cf = data.cashFlowThisMonth;
  const needsBucket = data.budgetSummary.buckets.find((b) => b.bucket === 'needs');
  const wantsBucket = data.budgetSummary.buckets.find((b) => b.bucket === 'wants');
  if (cf.incomeCad > 0) {
    const targetSavingsCad = cf.incomeCad * 0.2;
    const savingsGap = targetSavingsCad - cf.netSavingsCad;
    if (cf.savingsRatePct < 20 && savingsGap > 25) {
      const driver =
        wantsBucket && wantsBucket.actualPct > 30
          ? `Wants are at ${formatPct(wantsBucket.actualPct, false, 1)} (target 30%, ${formatCurrency(wantsBucket.spentCad, 'CAD', { decimals: 0 })})`
          : needsBucket && needsBucket.actualPct > 50
            ? `Needs are at ${formatPct(needsBucket.actualPct, false, 1)} (target 50%, ${formatCurrency(needsBucket.spentCad, 'CAD', { decimals: 0 })})`
            : `Savings rate is ${formatPct(cf.savingsRatePct, false, 1)}`;
      items.push({
        id: 'ov-savings-gap',
        priority: cf.savingsRatePct < 10 ? 'high' : 'medium',
        badgeLabel: `${formatPct(cf.savingsRatePct, false, 1)} Saved`,
        title: `Free up ${formatCurrency(savingsGap, 'CAD', { decimals: 0 })}/mo to hit 20% savings`,
        detail: `${driver}. Redirecting ${formatCurrency(savingsGap, 'CAD', { decimals: 0 })} this month brings your savings rate to 20% (${formatCurrency(targetSavingsCad, 'CAD', { decimals: 0 })}).`,
        actionLabel: 'Inspect Allocation',
        onAction: () => callbacks.onNavigate('/budget'),
      });
    }
  }

  // 4. High-interest credit card / liability paydown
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
      onAction: () => callbacks.onNavigate('/planner'),
    });
  }

  // 5. Registered CRA room & idle cash deployment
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
        onAction: () => callbacks.onNavigate('/investments'),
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
      onAction: () => callbacks.onNavigate('/planner'),
    });
  }

  return items.slice(0, MAX_ITEMS);
}

/* -------------------------------------------------------------------------- */
/* 2. Budget & Salary Recommendations                                         */
/* -------------------------------------------------------------------------- */

export interface BudgetRecommendationCallbacks {
  onQuickEditCategory: (cat: BudgetCategoryStatus) => void;
  onViewCategoryTransactions: (categoryName: string) => void;
  onOpenGoalModal: (goalId: string) => void;
  onOpenSalaryModal: () => void;
}

export interface BudgetPacingContext {
  dayOfMonth: number;
  daysInMonth: number;
  elapsedRatio: number;
  state: 'past' | 'current' | 'future';
}

export function buildBudgetRecommendations(
  overview: BudgetOverviewResponse,
  pacing: BudgetPacingContext,
  monthlyNetSalaryCad: number,
  callbacks: BudgetRecommendationCallbacks,
): RecommendationItem[] {
  const items: RecommendationItem[] = [];
  const daysLeft = Math.max(1, pacing.daysInMonth - pacing.dayOfMonth);

  // 1. Over-budget categories (sorted by largest dollar overrun)
  const overCats = [...overview.categories]
    .filter((c) => c.monthlyLimit > 0 && c.spentCad > c.monthlyLimit)
    .sort((a, b) => b.spentCad - b.monthlyLimit - (a.spentCad - a.monthlyLimit));

  for (const cat of overCats.slice(0, 2)) {
    const overrun = cat.spentCad - cat.monthlyLimit;
    const pct = (cat.spentCad / cat.monthlyLimit) * 100;
    items.push({
      id: `bd-over-${cat.id}`,
      priority: 'high',
      badgeLabel: `+${formatCurrency(overrun, 'CAD', { decimals: 0 })} Over`,
      title: `${cat.name} exceeded its ${formatCurrency(cat.monthlyLimit, 'CAD', { decimals: 0 })} limit`,
      detail: `Spent ${formatCurrency(cat.spentCad, 'CAD')} (${formatPct(pct, false, 0)} of budget). Inspect ${cat.name} charges or raise the limit if this baseline changed.`,
      actionLabel: 'Inspect Spend',
      onAction: () => callbacks.onViewCategoryTransactions(cat.name),
    });
  }

  // 2. Fast-pacing "Watch" categories in current month
  if (pacing.state === 'current' && pacing.elapsedRatio > 0 && pacing.elapsedRatio < 1) {
    const watchCats = [...overview.categories]
      .filter(
        (c) =>
          c.monthlyLimit > 0 &&
          c.spentCad <= c.monthlyLimit &&
          c.spentCad / (c.monthlyLimit * pacing.elapsedRatio) > 1.1,
      )
      .sort(
        (a, b) =>
          b.spentCad / (b.monthlyLimit * pacing.elapsedRatio) -
          a.spentCad / (a.monthlyLimit * pacing.elapsedRatio),
      );

    const topWatch = watchCats[0];
    if (topWatch) {
      const projected = topWatch.spentCad / pacing.elapsedRatio;
      const remaining = Math.max(0, topWatch.monthlyLimit - topWatch.spentCad);
      const dailyCap = remaining / daysLeft;
      items.push({
        id: `bd-watch-${topWatch.id}`,
        priority: 'medium',
        badgeLabel: 'Fast Pacing',
        title: `${topWatch.name} is pacing toward ${formatCurrency(projected, 'CAD', { decimals: 0 })}`,
        detail: `At day ${pacing.dayOfMonth} of ${pacing.daysInMonth}, you have ${formatCurrency(remaining, 'CAD', { decimals: 0 })} left. Keep ${topWatch.name} under ${formatCurrency(dailyCap, 'CAD')}/day for the next ${daysLeft} days to stay under ${formatCurrency(topWatch.monthlyLimit, 'CAD', { decimals: 0 })}.`,
        actionLabel: 'Edit Limit',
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

  // 4. 50/30/20 allocation drift
  const incomeCad = overview.actualIncomeThisMonthCad;
  const needsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'needs');
  const wantsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'wants');
  const savingsSummary = overview.bucketBreakdown.find((b) => b.bucket === 'savings');
  const needsCad = needsSummary?.spentCad ?? 0;
  const wantsCad = wantsSummary?.spentCad ?? 0;
  const needsPct = needsSummary?.actualPct ?? 0;
  const wantsPct = wantsSummary?.actualPct ?? 0;
  const savingsCad = savingsSummary?.spentCad ?? Math.max(0, incomeCad - overview.totalSpentThisMonthCad);
  const savingsPct = incomeCad > 0 ? (savingsCad / incomeCad) * 100 : 0;

  if (incomeCad > 0 && savingsPct < 20) {
    const neededSavings = incomeCad * 0.2 - savingsCad;
    if (neededSavings > 25) {
      const topTarget =
        wantsPct > 30
          ? `trimming Wants (${formatPct(wantsPct, false, 1)} vs 30% target, ${formatCurrency(wantsCad, 'CAD', { decimals: 0 })})`
          : needsPct > 50
            ? `reducing Needs (${formatPct(needsPct, false, 1)} vs 50% target, ${formatCurrency(needsCad, 'CAD', { decimals: 0 })})`
            : `boosting monthly savings transfers`;
      items.push({
        id: 'bd-503020',
        priority: savingsPct < 0 ? 'high' : 'medium',
        badgeLabel: `${formatPct(savingsPct, false, 1)} Saved`,
        title: `Close the ${formatCurrency(neededSavings, 'CAD', { decimals: 0 })} gap to a 20% savings rate`,
        detail: `Focus on ${topTarget} to move from ${formatCurrency(savingsCad, 'CAD', { decimals: 0 })} saved toward ${formatCurrency(incomeCad * 0.2, 'CAD', { decimals: 0 })}/mo.`,
      });
    }
  }

  // 5. Top recurring subscription/want review or savings goal pacing
  const activeWantsRecurring = overview.recurringItems
    .filter((r) => r.active && !r.isIncome && r.bucket === 'wants')
    .sort((a, b) => b.amount - a.amount);
  if (activeWantsRecurring.length > 0 && items.length < MAX_ITEMS) {
    const totalWantsMonthly = activeWantsRecurring.reduce((sum, r) => sum + r.amount, 0);
    const topSub = activeWantsRecurring[0];
    if (totalWantsMonthly >= 50) {
      items.push({
        id: `bd-sub-${topSub.id}`,
        priority: 'opportunity',
        badgeLabel: 'Recurring',
        title: `Audit ${activeWantsRecurring.length} recurring discretionary ${activeWantsRecurring.length === 1 ? 'bill' : 'bills'} (${formatCurrency(totalWantsMonthly, 'CAD', { decimals: 0 })}/cycle)`,
        detail: `Largest discretionary recurring item is ${topSub.name} at ${formatCurrency(topSub.amount, 'CAD')}. Trimming unused subscriptions directly boosts monthly surplus.`,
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
  if (offPaceGoal && items.length < MAX_ITEMS) {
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
    });
  }

  if (items.length === 0) {
    items.push({
      id: 'bd-ontrack',
      priority: 'positive',
      badgeLabel: 'On Track',
      title: 'All budget categories are pacing within limits',
      detail: `You've spent ${formatCurrency(overview.totalSpentThisMonthCad, 'CAD')} of ${formatCurrency(overview.totalBudgetedCad, 'CAD')} budgeted with no categories over limit.`,
    });
  }

  return items.slice(0, MAX_ITEMS);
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
): RecommendationItem[] {
  if (transactions.length === 0) {
    return [];
  }

  const items: RecommendationItem[] = [];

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
    const sampleName = uncatTxs[0].merchant || uncatTxs[0].description;
    const targetCategory = uncatTxs[0].category || 'Uncategorized';
    items.push({
      id: 'tx-uncategorized',
      priority: 'high',
      badgeLabel: `${uncatTxs.length} Uncategorized`,
      title: `Categorize ${uncatTxs.length} uncategorized ${uncatTxs.length === 1 ? 'entry' : 'entries'} (${formatCurrency(uncatSum, 'CAD')})`,
      detail: `Entries like "${sampleName}" are sitting in ${targetCategory}. Assigning categories keeps your 50/30/20 split and category budgets accurate.`,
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
      detail: `${formatCurrency(sumSuspect, 'CAD')} in rows like "${suspectTransfers[0].merchant || suspectTransfers[0].description}" look like account transfers. Running Rules & pairing prevents double-counting.`,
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
    { label: string; totalCad: number; count: number; txs: Transaction[] }
  >();
  for (const t of transactions) {
    if (t.isTransfer || t.amountCad >= 0 || t.bucket !== 'wants') continue;
    const label = (t.merchant || t.description || '').trim();
    if (!label) continue;
    const key = label.toLowerCase();
    const prev = wantsByMerchant.get(key);
    if (prev) {
      prev.totalCad += Math.abs(t.amountCad);
      prev.count += 1;
      prev.txs.push(t);
    } else {
      wantsByMerchant.set(key, { label, totalCad: Math.abs(t.amountCad), count: 1, txs: [t] });
    }
  }
  const topWantMerchant = Array.from(wantsByMerchant.values()).sort(
    (a, b) => b.totalCad - a.totalCad,
  )[0];
  if (topWantMerchant && topWantMerchant.totalCad >= 100 && items.length < MAX_ITEMS) {
    const shareOfOutflows =
      totalOutflowCad > 0 ? (topWantMerchant.totalCad / totalOutflowCad) * 100 : 0;
    items.push({
      id: `tx-top-want-${topWantMerchant.label.toLowerCase()}`,
      priority: 'medium',
      badgeLabel: 'Top Discretionary',
      title: `${topWantMerchant.label} is your #1 Wants spend (${formatCurrency(topWantMerchant.totalCad, 'CAD')})`,
      detail: `Across ${topWantMerchant.count} ${topWantMerchant.count === 1 ? 'charge' : 'charges'}, this accounts for ${formatPct(shareOfOutflows, false, 1)} of filtered outflows. Cutting by 25% saves ${formatCurrency(topWantMerchant.totalCad * 0.25, 'CAD')}.`,
      relatedTransactions: topWantMerchant.txs,
    });
  }

  // 5. Net outflow warning if outflows > inflows in current view
  if (totalInflowCad > 0 && totalOutflowCad > totalInflowCad && items.length < MAX_ITEMS) {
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
    });
  }

  return items.slice(0, MAX_ITEMS);
}
