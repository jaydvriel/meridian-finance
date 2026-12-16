import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows } from '../db/connection.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { listUnifiedRooms, resolveFhsaEligibility } from '../services/contributionRooms.js';
import { loadWorkspaceAccountsAndSummary, round2 } from './accounts.js';
import { resolveBudgetMonthAndAsOf } from './budget.js';
import { getAuthenticatedUser } from '../middleware/pinAuth.js';
import {
  getLocalIsoDate,
  readSetting,
  resolveWorkspace,
  toPublicWorkspace,
} from './system.js';
import { mapTransactionRow } from './transactions.js';
import { computeMonthlyBudgetSummary, resolveBudgetSplit } from '@shared/analytics/budget';
import { findPossibleDuplicates } from '@shared/analytics/duplicates';
import type {
  BudgetCategory,
  BudgetSplitConfig,
  ConnectionItem,
  ConnectionProvider,
  ConnectionStatus,
  PortfolioSnapshot,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type { DashboardResponse, NetWorthHistoryPoint } from '@shared/types/api';

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function subtractDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function subtractMonthsIso(isoDate: string, months: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const totalMonths = year * 12 + (month - 1) - months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthZero = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDay);
  return `${targetYear}-${String(targetMonthZero + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function createDashboardRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;

    const { accountsSummary, enrichedHoldings, accountsById } = loadWorkspaceAccountsAndSummary(
      db,
      workspace,
      fxRate,
    );

    const visibleAccounts = accountsSummary.filter((a) => !a.isHidden);
    const visibleHoldings = enrichedHoldings.filter((h) => !accountsById[h.accountId]?.isHidden);

    let liquidCashCad = 0;
    let totalInvestmentsCad = 0;
    let totalAssetsCad = 0;
    let totalLiabilitiesCad = 0;
    let usdExposureCad = 0;

    for (const acc of visibleAccounts) {
      if (acc.accountClass === 'banking') {
        liquidCashCad += acc.cashBalanceCad;
        if (acc.totalValueCad >= 0) {
          totalAssetsCad += acc.totalValueCad;
        } else {
          totalLiabilitiesCad += Math.abs(acc.totalValueCad);
        }
        if (acc.currency === 'USD' && acc.cashBalanceCad > 0) {
          usdExposureCad += acc.cashBalanceCad;
        }
      } else if (acc.accountClass === 'investment') {
        totalInvestmentsCad += acc.totalValueCad;
        if (acc.totalValueCad >= 0) {
          totalAssetsCad += acc.totalValueCad;
        } else {
          totalLiabilitiesCad += Math.abs(acc.totalValueCad);
        }
        if (acc.currency === 'USD' && acc.cashBalanceCad > 0) {
          usdExposureCad += acc.cashBalanceCad;
        }
      } else if (acc.accountClass === 'asset') {
        if (acc.totalValueCad >= 0) {
          totalAssetsCad += acc.totalValueCad;
        } else {
          totalLiabilitiesCad += Math.abs(acc.totalValueCad);
        }
        if (acc.currency === 'USD' && acc.totalValueCad > 0) {
          usdExposureCad += acc.totalValueCad;
        }
      } else if (acc.accountClass === 'credit' || acc.accountClass === 'liability') {
        if (acc.totalValueCad <= 0) {
          totalLiabilitiesCad += Math.abs(acc.totalValueCad);
        } else {
          totalAssetsCad += acc.totalValueCad;
        }
      }
    }

    for (const h of visibleHoldings) {
      if (h.currency === 'USD' && h.marketValueCad > 0) {
        usdExposureCad += h.marketValueCad;
      }
    }

    liquidCashCad = round2(liquidCashCad);
    totalInvestmentsCad = round2(totalInvestmentsCad);
    totalAssetsCad = round2(totalAssetsCad);
    totalLiabilitiesCad = round2(totalLiabilitiesCad);
    usdExposureCad = round2(usdExposureCad);
    const netWorthCad = round2(totalAssetsCad - totalLiabilitiesCad);

    // 12-month net worth history built from portfolio snapshots + current non-investment assets/liabilities
    const snapshots = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM portfolio_snapshots WHERE workspace = ? ORDER BY date ASC`)
        .all(workspace) as Record<string, unknown>[],
    ).map(
      (r): PortfolioSnapshot => ({
        id: String(r.id),
        workspace: toPublicWorkspace(String(r.workspace)),
        date: String(r.date),
        totalValueCad: Number(r.total_value_cad),
        contributionsCad: Number(r.contributions_cad),
        cashCad: Number(r.cash_cad),
        fxRate: Number(r.fx_rate),
      }),
    );

    const nonInvestAssetsCad = round2(totalAssetsCad - totalInvestmentsCad);
    const todayIso = getLocalIsoDate();

    let netWorthHistory: NetWorthHistoryPoint[] = [];
    if (snapshots.length > 0) {
      const latestSnapDate = snapshots[snapshots.length - 1].date;
      const cutoffDate = subtractMonthsIso(latestSnapDate, 12);
      const recentSnapshots = snapshots.filter((s) => s.date >= cutoffDate);

      netWorthHistory = recentSnapshots.map((s) => {
        const investmentsCad = round2(s.totalValueCad);
        const assetsCad = round2(investmentsCad + nonInvestAssetsCad);
        const liabilitiesCad = totalLiabilitiesCad;
        return {
          date: s.date,
          netWorthCad: round2(assetsCad - liabilitiesCad),
          assetsCad,
          liabilitiesCad,
          investmentsCad,
        };
      });

      if (netWorthHistory.length > 0) {
        const lastIdx = netWorthHistory.length - 1;
        netWorthHistory[lastIdx] = {
          ...netWorthHistory[lastIdx],
          netWorthCad,
          assetsCad: totalAssetsCad,
          liabilitiesCad: totalLiabilitiesCad,
          investmentsCad: totalInvestmentsCad,
        };
      }
    } else {
      netWorthHistory = [
        {
          date: todayIso,
          netWorthCad,
          assetsCad: totalAssetsCad,
          liabilitiesCad: totalLiabilitiesCad,
          investmentsCad: totalInvestmentsCad,
        },
      ];
    }

    // 30-day delta
    let netWorthDelta30dCad = 0;
    let netWorthDelta30dPct = 0;
    if (netWorthHistory.length > 1) {
      const latestPoint = netWorthHistory[netWorthHistory.length - 1];
      const targetRefDate = subtractDaysIso(latestPoint.date, 30);
      let refPoint = netWorthHistory[0];
      for (const pt of netWorthHistory) {
        if (pt.date <= targetRefDate) {
          refPoint = pt;
        } else {
          break;
        }
      }
      netWorthDelta30dCad = round2(netWorthCad - refPoint.netWorthCad);
      netWorthDelta30dPct =
        refPoint.netWorthCad !== 0
          ? round2((netWorthDelta30dCad / Math.abs(refPoint.netWorthCad)) * 100)
          : 0;
    }

    // Current month cash flow & budget summary
    const { month, asOfDate } = resolveBudgetMonthAndAsOf(db, workspace);
    const allTransactions = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT t.*,
                  a.name AS account_name,
                  tp.date AS transfer_pair_date,
                  tp.account_id AS transfer_pair_account_id
           FROM transactions t
           LEFT JOIN accounts a ON a.id = t.account_id
           LEFT JOIN transactions tp ON tp.id = t.transfer_pair_id
           WHERE t.workspace = ?
           ORDER BY t.date DESC, t.created_at DESC, t.id DESC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map((row) => {
      const tx = mapTransactionRow(row);
      if (!tx.accountName && accountsById[tx.accountId]) {
        tx.accountName = accountsById[tx.accountId].name;
      }
      return tx;
    });

    const baseCategories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM budget_categories WHERE workspace = ? ORDER BY sort_order ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(
      (r): BudgetCategory => ({
        id: String(r.id),
        workspace: r.workspace as Workspace,
        name: String(r.name),
        bucket: r.bucket as TransactionBucket,
        parentId: r.parent_id ? String(r.parent_id) : null,
        monthlyLimit: Number(r.monthly_limit),
        color: String(r.color),
        sortOrder: Number(r.sort_order),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }),
    );

    const limitOverrides = normalizeRows<{ category_id: string; monthly_limit: number }>(
      db
        .prepare(
          `SELECT category_id, monthly_limit
           FROM budget_category_limits
           WHERE workspace = ? AND month = ?`,
        )
        .all(workspace, month) as Record<string, unknown>[],
    );
    const limitByCategoryId = new Map<string, number>();
    for (const row of limitOverrides) {
      limitByCategoryId.set(String(row.category_id), Number(row.monthly_limit) || 0);
    }
    const categories = baseCategories.map((cat) => {
      const override = limitByCategoryId.get(cat.id);
      return override !== undefined ? { ...cat, monthlyLimit: override } : cat;
    });

    let splitTargets: BudgetSplitConfig | undefined;
    const rawSplit = readSetting(db, `budget_split:${workspace}`);
    if (rawSplit) {
      try {
        const parsed = JSON.parse(rawSplit) as Partial<BudgetSplitConfig> & {
          split?: Partial<BudgetSplitConfig>;
        };
        splitTargets = resolveBudgetSplit(parsed.split ?? parsed);
      } catch {
        splitTargets = undefined;
      }
    }

    const budgetSummaryCalc = computeMonthlyBudgetSummary(
      allTransactions,
      categories,
      month,
      asOfDate,
      splitTargets,
    );

    const categoryByLowerName = new Map(
      budgetSummaryCalc.categories.map((c) => [c.name.trim().toLowerCase(), c]),
    );
    const topOverspent = budgetSummaryCalc.topOverspent.map((item) => {
      const cat = categoryByLowerName.get(item.category.trim().toLowerCase());
      return {
        ...item,
        categoryId: cat?.id,
        bucket: cat?.bucket,
        month,
      };
    });

    const fhsaSettingKey = user ? `fhsa_eligible_${user.id}` : 'fhsa_eligible';
    const fhsaRaw = readSetting(db, fhsaSettingKey);
    const fhsaEligible = fhsaRaw === null ? true : resolveFhsaEligibility(db, user?.id);
    const registeredRooms = listUnifiedRooms(db, workspace, {
      fhsaEligible,
      fxRate,
    });

    const accountIdsByConn = new Map<string, string[]>();
    for (const acc of accountsSummary) {
      if (acc.connectionId) {
        const list = accountIdsByConn.get(acc.connectionId) ?? [];
        list.push(acc.id);
        accountIdsByConn.set(acc.connectionId, list);
      }
    }

    const connectionRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT
             c.id, c.workspace, c.provider, c.institution_name, c.institution_id,
             c.status, c.last_sync_at, c.last_error, c.created_at, c.updated_at,
             COUNT(a.id) AS account_count
           FROM connections c
           LEFT JOIN accounts a ON a.connection_id = c.id
           WHERE c.workspace = ?
           GROUP BY c.id
           ORDER BY c.created_at ASC, c.id ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    );

    const connectionItems: ConnectionItem[] = connectionRows.map((r) => {
      const connId = String(r.id);
      const accountIds = accountIdsByConn.get(connId) ?? [];
      return {
        id: connId,
        workspace: toPublicWorkspace(String(r.workspace)),
        provider: r.provider as ConnectionProvider,
        institutionName: String(r.institution_name),
        institutionId: r.institution_id ? String(r.institution_id) : null,
        status: r.status as ConnectionStatus,
        lastSyncAt: r.last_sync_at ? String(r.last_sync_at) : null,
        lastError: r.last_error ? String(r.last_error) : null,
        accountCount: Number(r.account_count ?? 0),
        accountIds,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });

    const pendingReviewCount = allTransactions.filter(
      (t) => t.reviewState === 'pending' && !t.isTransfer && t.bucket !== 'transfer',
    ).length;

    const dupCutoff = subtractDaysIso(asOfDate, 365);
    const dupCandidates = allTransactions.filter(
      (t) => !t.isTransfer && t.bucket !== 'transfer' && t.date >= dupCutoff,
    );
    const possibleDuplicatesCount = findPossibleDuplicates(dupCandidates).length;

    const firedStockRow = normalizeRow<{ c: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stock_alerts WHERE workspace = ? AND triggered_at IS NOT NULL`,
        )
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const firedStockAlertsCount = Number(firedStockRow?.c ?? 0);

    const upcomingCutoff = addDaysIso(asOfDate, 7);
    const upcomingBillsRow = normalizeRow<{ c: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM recurring_items
           WHERE workspace = ? AND active = 1 AND is_income = 0 AND next_due_date <= ?`,
        )
        .get(workspace, upcomingCutoff) as Record<string, unknown> | undefined,
    );
    const upcomingBillsCount = Number(upcomingBillsRow?.c ?? 0);

    const response: DashboardResponse = {
      workspace: toPublicWorkspace(workspace),
      netWorthCad,
      totalAssetsCad,
      totalLiabilitiesCad,
      liquidCashCad,
      totalInvestmentsCad,
      usdExposureCad,
      netWorthDelta30dCad,
      netWorthDelta30dPct,
      netWorthHistory,
      cashFlowThisMonth: {
        month,
        incomeCad: budgetSummaryCalc.actualIncomeCad,
        expensesCad: budgetSummaryCalc.totalSpentCad,
        netSavingsCad: budgetSummaryCalc.netSavingsCad,
        savingsRatePct: budgetSummaryCalc.savingsRatePct,
      },
      budgetSummary: {
        totalBudgetedCad: budgetSummaryCalc.totalBudgetedCad,
        totalSpentCad: budgetSummaryCalc.totalSpentCad,
        buckets: budgetSummaryCalc.bucketBreakdown,
        topOverspent,
      },
      registeredRooms,
      accountsSummary: visibleAccounts,
      recentTransactions: allTransactions.slice(0, 10),
      connectionsHealth: {
        total: connectionItems.length,
        connected: connectionItems.filter((c) => c.status === 'connected').length,
        needsReauth: connectionItems.filter((c) => c.status === 'needs_reauth').length,
        error: connectionItems.filter((c) => c.status === 'error').length,
        items: connectionItems,
      },
      fxRate,
      pendingReviewCount,
      possibleDuplicatesCount,
      firedStockAlertsCount,
      upcomingBillsCount,
    };

    res.json(response);
  });

  return router;
}
