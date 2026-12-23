import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import {
  getEffectiveFxRate,
  refreshMarketQuotesAndBenchmarks,
} from '../services/marketDataService.js';
import { classifySecurity } from '../services/securityClassifier.js';
import {
  loadWorkspaceAccountsAndSummary,
  mapHoldingRow,
  resolveRouteFhsaEligibility,
  round2,
} from './accounts.js';
import {
  listUnifiedRooms,
  toContributionRoomResponse,
  upsertUnifiedRoomsBatch,
} from '../services/contributionRooms.js';
import { getAuthenticatedUser, isDemoGuestSession } from '../middleware/pinAuth.js';
import { getLocalIsoDate, HttpError, resolveWorkspace, userLiveWorkspace } from './system.js';
import {
  computeAllocations,
  computeDividendSummary,
  computePerformanceSeries,
  computeRebalancePlan,
  toCad,
} from '@shared/analytics/portfolio';
import { computeCanadianTaxSummary } from '@shared/analytics/canadianTax';
import type {
  BenchmarkPoint,
  Currency,
  InvestmentActivity,
  PortfolioSnapshot,
  TimeRange,
  Workspace,
} from '@shared/types/finance';
import type {
  ContributionRoomResponse,
  HoldingResponse,
  InvestmentsHouseholdMemberSummary,
  InvestmentsOverviewResponse,
  InvestmentsScope,
} from '@shared/types/api';

function mapActivityRow(row: Record<string, unknown>): InvestmentActivity {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    accountId: String(row.account_id),
    date: String(row.date),
    type: row.type as InvestmentActivity['type'],
    symbol: row.symbol ? String(row.symbol) : null,
    description: String(row.description),
    quantity: row.quantity === null || row.quantity === undefined ? null : Number(row.quantity),
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    amount: Number(row.amount),
    currency: row.currency as Currency,
    fees: Number(row.fees),
    externalActivityId: row.external_activity_id ? String(row.external_activity_id) : null,
    source: row.source as InvestmentActivity['source'],
    createdAt: String(row.created_at),
  };
}

function mapSnapshotRow(row: Record<string, unknown>): PortfolioSnapshot {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    date: String(row.date),
    totalValueCad: Number(row.total_value_cad),
    contributionsCad: Number(row.contributions_cad),
    cashCad: Number(row.cash_cad),
    fxRate: Number(row.fx_rate),
  };
}

const rangeSchema = z.enum(['1D', '1W', '1M', '3M', '6M', 'YTD', '1Y', 'ALL']).default('1Y');
const scopeSchema = z.enum(['personal', 'household']).default('personal');

const createHoldingSchema = z.object({
  accountId: z.string().min(1),
  symbol: z.string().trim().min(1, 'Symbol is required').max(32),
  name: z.string().trim().min(1, 'Name is required').max(200),
  quantity: z.number().finite().min(0),
  avgCost: z.number().finite().min(0),
  currency: z.enum(['CAD', 'USD']),
  assetClass: z.enum(['equity', 'fixed_income', 'cash_equiv', 'reit', 'crypto', 'other']),
  sector: z.string().trim().min(1).max(120),
  geography: z.enum(['Canada', 'US', 'International', 'Global']),
  targetWeight: z.number().finite().min(0).max(100).optional().default(0),
  annualDividendPerShare: z.number().finite().min(0).optional().default(0),
});

const updateHoldingSchema = createHoldingSchema.partial();

const rebalanceSchema = z.object({
  contributionCad: z.number().finite().min(0),
  allowSells: z.boolean().optional().default(false),
  accountId: z.string().min(1).nullable().optional(),
});

const updateTargetWeightsSchema = z.object({
  weights: z
    .array(
      z
        .object({
          symbol: z.string().trim().min(1).optional(),
          holdingId: z.string().trim().min(1).optional(),
          targetWeight: z.number().finite().min(0).max(100),
        })
        .refine((item) => Boolean(item.holdingId || item.symbol), {
          message: 'Each target weight entry requires holdingId or symbol',
        }),
    )
    .min(1),
});

export function createInvestmentsRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/tax-summary', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const currentYear = new Date().getUTCFullYear();
    const rawYear = typeof req.query.year === 'string' ? Number(req.query.year) : currentYear;
    const taxYear =
      Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2100 ? rawYear : currentYear;

    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const { accounts } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
    const activities = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM investment_activities
           WHERE workspace = ?
           ORDER BY date ASC, created_at ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapActivityRow);

    const summary = computeCanadianTaxSummary(accounts, activities, fxRate, taxYear);
    res.json(summary);
  });

  router.get('/', (req, res) => {
    const range: TimeRange = rangeSchema.parse(req.query.range ?? '1Y');
    const scope: InvestmentsScope = scopeSchema.parse(req.query.scope ?? 'personal');
    const customDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
    const fromDate = customDateSchema.parse(
      typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : undefined,
    );
    const toDate = customDateSchema.parse(
      typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : undefined,
    );
    const customRange = fromDate || toDate ? { from: fromDate, to: toDate } : undefined;

    if (scope === 'household') {
      if (isDemoGuestSession(req)) {
        throw new HttpError(
          403,
          'DEMO_RESTRICTED',
          'Sign in to a personal profile to view household investments.',
        );
      }
      const user = getAuthenticatedUser(req, db);
      if (!user) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to view household investments.');
      }

      const selfRow = normalizeRow<{
        household_id: string | null;
        hh_name: string | null;
      }>(
        db
          .prepare(
            `SELECT u.household_id, h.name AS hh_name
             FROM users u
             LEFT JOIN households h ON h.id = u.household_id
             WHERE u.id = ?`,
          )
          .get(user.id) as Record<string, unknown> | undefined,
      );
      const householdId = selfRow?.household_id ? String(selfRow.household_id) : null;
      if (!householdId || !selfRow?.hh_name) {
        throw new HttpError(
          403,
          'HOUSEHOLD_REQUIRED',
          'Join or create a household to view combined household investments.',
        );
      }

      const fxRate = getEffectiveFxRate(db, user.fxOverride).rate;
      const householdUsers = normalizeRows<{
        id: string;
        username: string;
        display_name: string;
      }>(
        db
          .prepare(
            `SELECT id, username, display_name
             FROM users
             WHERE household_id = ?
             ORDER BY created_at ASC, LOWER(username) ASC`,
          )
          .all(householdId) as Record<string, unknown>[],
      );

      const members: InvestmentsHouseholdMemberSummary[] = [];
      const allHoldings: InvestmentsOverviewResponse['holdings'] = [];
      const allInvestmentAccounts: InvestmentsOverviewResponse['investmentAccounts'] = [];
      let callerHoldings: InvestmentsOverviewResponse['holdings'] = [];
      let callerInvestmentAccounts: InvestmentsOverviewResponse['investmentAccounts'] = [];
      let callerQuotes: InvestmentsOverviewResponse['quotes'] = [];
      const snapshotsByDate = new Map<
        string,
        { totalValueCad: number; contributionsCad: number; cashCad: number; fxRate: number }
      >();

      for (const member of householdUsers) {
        const memberWs = userLiveWorkspace(member.id);
        const isSelf = member.id === user.id;
        const { accountsSummary, enrichedHoldings, quotes, accountsById } =
          loadWorkspaceAccountsAndSummary(db, memberWs, fxRate);

        const memberInvestmentAccounts = accountsSummary.filter(
          (a) => a.accountClass === 'investment' && !a.isHidden,
        );
        const memberVisibleHoldings = enrichedHoldings.filter(
          (h) => !accountsById[h.accountId]?.isHidden,
        );

        // Classify unclassified holdings in memory without mutating other members' rows
        for (const h of memberVisibleHoldings) {
          if (!h.sector || h.sector === 'Unclassified' || h.sector === 'Other') {
            const classified = classifySecurity(h.symbol, h.name, h.currency);
            h.assetClass = classified.assetClass;
            h.sector = classified.sector;
            h.geography = classified.geography;
          }
        }

        const memberMarketValueCad = round2(
          memberVisibleHoldings.reduce((sum, h) => sum + h.marketValueCad, 0),
        );
        const memberCashCad = round2(
          memberInvestmentAccounts.reduce((sum, a) => sum + a.cashBalanceCad, 0),
        );
        const memberPortfolioCad = round2(memberMarketValueCad + memberCashCad);

        members.push({
          id: member.id,
          username: member.username,
          displayName: member.display_name,
          totalPortfolioCad: memberPortfolioCad,
          totalMarketValueCad: memberMarketValueCad,
          totalCashCad: memberCashCad,
        });

        allHoldings.push(...memberVisibleHoldings);
        allInvestmentAccounts.push(...memberInvestmentAccounts);

        if (isSelf) {
          callerHoldings = memberVisibleHoldings;
          callerInvestmentAccounts = memberInvestmentAccounts;
          callerQuotes = quotes;
        }

        const memberSnapshots = normalizeRows<Record<string, unknown>>(
          db
            .prepare(`SELECT * FROM portfolio_snapshots WHERE workspace = ? ORDER BY date ASC`)
            .all(memberWs) as Record<string, unknown>[],
        ).map(mapSnapshotRow);

        for (const snap of memberSnapshots) {
          const prev = snapshotsByDate.get(snap.date);
          if (prev) {
            prev.totalValueCad += snap.totalValueCad;
            prev.contributionsCad += snap.contributionsCad;
            prev.cashCad += snap.cashCad;
          } else {
            snapshotsByDate.set(snap.date, {
              totalValueCad: snap.totalValueCad,
              contributionsCad: snap.contributionsCad,
              cashCad: snap.cashCad,
              fxRate: snap.fxRate,
            });
          }
        }
      }

      const totalMarketValueCad = round2(
        allHoldings.reduce((sum, h) => sum + h.marketValueCad, 0),
      );
      const totalCashCad = round2(
        allInvestmentAccounts.reduce((sum, a) => sum + a.cashBalanceCad, 0),
      );
      const totalPortfolioCad = round2(totalMarketValueCad + totalCashCad);
      const totalCostBasisCad = round2(
        allHoldings.reduce((sum, h) => sum + h.costBasisCad, 0),
      );
      const unrealizedGainCad = round2(totalMarketValueCad - totalCostBasisCad);
      const unrealizedGainPct =
        totalCostBasisCad > 0 ? round2((unrealizedGainCad / totalCostBasisCad) * 100) : 0;

      const dayChangeCad = round2(
        allHoldings.reduce(
          (sum, h) =>
            h.previousClose > 0
              ? sum + toCad((h.currentPrice - h.previousClose) * h.quantity, h.currency, fxRate)
              : sum,
          0,
        ),
      );
      const prevTotalPortfolioCad = totalPortfolioCad - dayChangeCad;
      const dayChangePct =
        prevTotalPortfolioCad > 0 ? round2((dayChangeCad / prevTotalPortfolioCad) * 100) : 0;

      // Forward dividend estimate across household holdings without reading other members' raw activities
      const dividendSummary = computeDividendSummary([], allHoldings, fxRate);
      const allocations = computeAllocations(allHoldings, allInvestmentAccounts, fxRate);

      const callerWs = userLiveWorkspace(user.id);
      const callerActivities = normalizeRows<Record<string, unknown>>(
        db
          .prepare(
            `SELECT * FROM investment_activities WHERE workspace = ? ORDER BY date DESC, created_at DESC, id DESC`,
          )
          .all(callerWs) as Record<string, unknown>[],
      ).map(mapActivityRow);

      const combinedSnapshots: PortfolioSnapshot[] = Array.from(snapshotsByDate.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, agg]) => ({
          id: `hh-snap-${householdId}-${date}`,
          workspace: 'live' as Workspace,
          date,
          totalValueCad: round2(agg.totalValueCad),
          contributionsCad: round2(agg.contributionsCad),
          cashCad: round2(agg.cashCad),
          fxRate: agg.fxRate,
        }));

      const sp500History = normalizeRows<{ symbol: string; date: string; close: number }>(
        db
          .prepare(
            `SELECT symbol, date, close FROM benchmark_history WHERE symbol = '^GSPC' ORDER BY date ASC`,
          )
          .all() as Record<string, unknown>[],
      ) as BenchmarkPoint[];

      const tsxHistory = normalizeRows<{ symbol: string; date: string; close: number }>(
        db
          .prepare(
            `SELECT symbol, date, close FROM benchmark_history WHERE symbol = '^GSPTSE' ORDER BY date ASC`,
          )
          .all() as Record<string, unknown>[],
      ) as BenchmarkPoint[];

      const performanceSeries = computePerformanceSeries(
        combinedSnapshots,
        sp500History,
        tsxHistory,
        range,
        customRange,
      );

      const response: InvestmentsOverviewResponse = {
        range,
        scope: 'household',
        household: {
          id: householdId,
          name: String(selfRow.hh_name),
          memberCount: members.length,
          members,
        },
        fxRate,
        totalMarketValueCad,
        totalCashCad,
        totalPortfolioCad,
        totalCostBasisCad,
        unrealizedGainCad,
        unrealizedGainPct,
        dayChangeCad,
        dayChangePct,
        estimatedAnnualDividendCad: dividendSummary.estimatedAnnualDividendCad,
        portfolioYieldPct: dividendSummary.portfolioYieldPct,
        holdings: callerHoldings,
        investmentAccounts: callerInvestmentAccounts,
        activities: callerActivities,
        performanceSeries,
        allocationByAccountType: allocations.byAccountType,
        allocationByAssetClass: allocations.byAssetClass,
        allocationByCurrency: allocations.byCurrency,
        allocationBySector: allocations.bySector,
        quotes: callerQuotes,
      };

      res.json(response);
      return;
    }

    const workspace = resolveWorkspace(db, req);
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;

    const {
      accountsSummary,
      enrichedHoldings,
      quotes,
      accountsById,
    } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);

    const investmentAccounts = accountsSummary.filter(
      (a) => a.accountClass === 'investment' && !a.isHidden,
    );
    const visibleHoldings = enrichedHoldings.filter((h) => !accountsById[h.accountId]?.isHidden);

    // Backfill detailed Asset Class, Sector, and Geography for any Unclassified/Other holdings
    const updateClassifiedStmt = db.prepare(
      `UPDATE holdings SET asset_class = ?, sector = ?, geography = ? WHERE id = ? AND workspace = ?`,
    );
    for (const h of visibleHoldings) {
      if (!h.sector || h.sector === 'Unclassified' || h.sector === 'Other') {
        const classified = classifySecurity(h.symbol, h.name, h.currency);
        h.assetClass = classified.assetClass;
        h.sector = classified.sector;
        h.geography = classified.geography;
        updateClassifiedStmt.run(
          classified.assetClass,
          classified.sector,
          classified.geography,
          h.id,
          workspace,
        );
      }
    }

    const totalMarketValueCad = round2(
      visibleHoldings.reduce((sum, h) => sum + h.marketValueCad, 0),
    );
    const totalCashCad = round2(
      investmentAccounts.reduce((sum, a) => sum + a.cashBalanceCad, 0),
    );
    const totalPortfolioCad = round2(totalMarketValueCad + totalCashCad);
    const totalCostBasisCad = round2(
      visibleHoldings.reduce((sum, h) => sum + h.costBasisCad, 0),
    );
    const unrealizedGainCad = round2(totalMarketValueCad - totalCostBasisCad);
    const unrealizedGainPct =
      totalCostBasisCad > 0 ? round2((unrealizedGainCad / totalCostBasisCad) * 100) : 0;

    const dayChangeCad = round2(
      visibleHoldings.reduce(
        (sum, h) =>
          h.previousClose > 0
            ? sum + toCad((h.currentPrice - h.previousClose) * h.quantity, h.currency, fxRate)
            : sum,
        0,
      ),
    );
    const prevTotalPortfolioCad = totalPortfolioCad - dayChangeCad;
    const dayChangePct =
      prevTotalPortfolioCad > 0 ? round2((dayChangeCad / prevTotalPortfolioCad) * 100) : 0;

    const activities = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM investment_activities WHERE workspace = ? ORDER BY date DESC, created_at DESC, id DESC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapActivityRow);

    const dividendSummary = computeDividendSummary(activities, visibleHoldings, fxRate);
    const allocations = computeAllocations(visibleHoldings, investmentAccounts, fxRate);

    const snapshots = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM portfolio_snapshots WHERE workspace = ? ORDER BY date ASC`)
        .all(workspace) as Record<string, unknown>[],
    ).map(mapSnapshotRow);

    if (workspace !== 'demo' && totalPortfolioCad > 0) {
      const todayIso = getLocalIsoDate();
      const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
      const contributionsCad =
        lastSnap && lastSnap.contributionsCad > 0 && lastSnap.date < todayIso
          ? round2(lastSnap.contributionsCad)
          : round2(totalCostBasisCad + totalCashCad);

      const snapshotId = `live-snap-${workspace}-${todayIso}`;
      db.prepare(
        `INSERT INTO portfolio_snapshots (
           id, workspace, date, total_value_cad, contributions_cad, cash_cad, fx_rate
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace, date) DO UPDATE SET
           total_value_cad = excluded.total_value_cad,
           contributions_cad = excluded.contributions_cad,
           cash_cad = excluded.cash_cad,
           fx_rate = excluded.fx_rate`,
      ).run(
        snapshotId,
        workspace,
        todayIso,
        round2(totalPortfolioCad),
        contributionsCad,
        round2(totalCashCad),
        fxRate,
      );

      const existingIdx = snapshots.findIndex((s) => s.date === todayIso);
      const todaySnap = {
        id: existingIdx >= 0 ? snapshots[existingIdx].id : snapshotId,
        workspace,
        date: todayIso,
        totalValueCad: round2(totalPortfolioCad),
        contributionsCad,
        cashCad: round2(totalCashCad),
        fxRate,
      };
      if (existingIdx >= 0) {
        snapshots[existingIdx] = todaySnap;
      } else {
        snapshots.push(todaySnap);
      }
    }

    const sp500History = normalizeRows<{ symbol: string; date: string; close: number }>(
      db
        .prepare(
          `SELECT symbol, date, close FROM benchmark_history WHERE symbol = '^GSPC' ORDER BY date ASC`,
        )
        .all() as Record<string, unknown>[],
    ) as BenchmarkPoint[];

    const tsxHistory = normalizeRows<{ symbol: string; date: string; close: number }>(
      db
        .prepare(
          `SELECT symbol, date, close FROM benchmark_history WHERE symbol = '^GSPTSE' ORDER BY date ASC`,
        )
        .all() as Record<string, unknown>[],
    ) as BenchmarkPoint[];

    const performanceSeries = computePerformanceSeries(
      snapshots,
      sp500History,
      tsxHistory,
      range,
      customRange,
    );

    const response: InvestmentsOverviewResponse = {
      range,
      scope: 'personal',
      household: null,
      fxRate,
      totalMarketValueCad,
      totalCashCad,
      totalPortfolioCad,
      totalCostBasisCad,
      unrealizedGainCad,
      unrealizedGainPct,
      dayChangeCad,
      dayChangePct,
      estimatedAnnualDividendCad: dividendSummary.estimatedAnnualDividendCad,
      portfolioYieldPct: dividendSummary.portfolioYieldPct,
      holdings: visibleHoldings,
      investmentAccounts,
      activities,
      performanceSeries,
      allocationByAccountType: allocations.byAccountType,
      allocationByAssetClass: allocations.byAssetClass,
      allocationByCurrency: allocations.byCurrency,
      allocationBySector: allocations.bySector,
      quotes,
    };

    res.json(response);
  });

  router.post('/holdings', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createHoldingSchema.parse(req.body);

    const acc = db
      .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
      .get(body.accountId, workspace);
    if (!acc) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Target account not found in workspace');
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const symbol = body.symbol.trim().toUpperCase();

    db.prepare(
      `INSERT INTO holdings (
         id, workspace, account_id, symbol, name, quantity, avg_cost, currency,
         asset_class, sector, geography, target_weight, annual_dividend_per_share,
         source, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
    ).run(
      id,
      workspace,
      body.accountId,
      symbol,
      body.name,
      body.quantity,
      body.avgCost,
      body.currency,
      body.assetClass,
      body.sector,
      body.geography,
      body.targetWeight,
      body.annualDividendPerShare,
      nowIso,
      nowIso,
    );

    const holding = mapHoldingRow(
      normalizeRow(db.prepare(`SELECT * FROM holdings WHERE id = ?`).get(id) as Record<string, unknown>)!,
    );
    const response: HoldingResponse = { holding };
    res.status(201).json(response);
  });

  router.patch('/holdings/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateHoldingSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db.prepare(`SELECT * FROM holdings WHERE id = ? AND workspace = ?`).get(id, workspace) as
        | Record<string, unknown>
        | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'HOLDING_NOT_FOUND', 'Holding not found');
    }
    const existing = mapHoldingRow(existingRow);

    if (body.accountId && body.accountId !== existing.accountId) {
      const acc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.accountId, workspace);
      if (!acc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Target account not found in workspace');
      }
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE holdings
       SET account_id = ?,
           symbol = ?,
           name = ?,
           quantity = ?,
           avg_cost = ?,
           currency = ?,
           asset_class = ?,
           sector = ?,
           geography = ?,
           target_weight = ?,
           annual_dividend_per_share = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.accountId ?? existing.accountId,
      body.symbol ? body.symbol.trim().toUpperCase() : existing.symbol,
      body.name ?? existing.name,
      body.quantity ?? existing.quantity,
      body.avgCost ?? existing.avgCost,
      body.currency ?? existing.currency,
      body.assetClass ?? existing.assetClass,
      body.sector ?? existing.sector,
      body.geography ?? existing.geography,
      body.targetWeight ?? existing.targetWeight,
      body.annualDividendPerShare ?? existing.annualDividendPerShare,
      nowIso,
      id,
      workspace,
    );

    const holding = mapHoldingRow(
      normalizeRow(db.prepare(`SELECT * FROM holdings WHERE id = ?`).get(id) as Record<string, unknown>)!,
    );
    const response: HoldingResponse = { holding };
    res.json(response);
  });

  router.delete('/holdings/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const result = db
      .prepare(`DELETE FROM holdings WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'HOLDING_NOT_FOUND', 'Holding not found');
    }

    res.json({ ok: true, id });
  });

  router.post('/refresh-quotes', async (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const result = await refreshMarketQuotesAndBenchmarks(db, workspace);
    res.json(result);
  });

  router.post('/rebalance/calculate', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = rebalanceSchema.parse(req.body);
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;

    const { enrichedHoldings, quotesBySymbol, accountsById } = loadWorkspaceAccountsAndSummary(
      db,
      workspace,
      fxRate,
    );

    const filteredHoldings = enrichedHoldings.filter((h) => {
      if (accountsById[h.accountId]?.isHidden) {
        return false;
      }
      if (body.accountId && h.accountId !== body.accountId) {
        return false;
      }
      return true;
    });

    const plan = computeRebalancePlan(
      filteredHoldings,
      quotesBySymbol,
      body.contributionCad,
      body.allowSells,
      fxRate,
    );
    res.json(plan);
  });

  router.put('/target-weights', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = updateTargetWeightsSchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const updated = runInTransaction(db, () => {
      const byIdStmt = db.prepare(
        `UPDATE holdings SET target_weight = ?, updated_at = ? WHERE id = ? AND workspace = ?`,
      );
      const bySymbolStmt = db.prepare(
        `UPDATE holdings SET target_weight = ?, updated_at = ? WHERE UPPER(symbol) = UPPER(?) AND workspace = ?`,
      );

      let count = 0;
      for (const entry of body.weights) {
        if (entry.holdingId) {
          const result = byIdStmt.run(entry.targetWeight, nowIso, entry.holdingId, workspace);
          count += Number(result.changes);
        } else if (entry.symbol) {
          const result = bySymbolStmt.run(entry.targetWeight, nowIso, entry.symbol, workspace);
          count += Number(result.changes);
        }
      }
      return count;
    });

    res.json({ ok: true, updated });
  });

  const contributionRoomSchema = z.object({
    taxYear: z.number().int().min(2009).max(2100).optional(),
    buckets: z.array(
      z.object({
        accountType: z.enum(['tfsa', 'rrsp', 'fhsa']),
        annualLimit: z.number().finite().min(0),
        carryForwardRoom: z.number().finite().min(0),
        ytdContributions: z.number().finite().min(0).optional(),
        ytdWithdrawals: z.number().finite().min(0).optional(),
        ytdMode: z.enum(['auto', 'manual']).optional(),
        notes: z.string().max(500).nullable().optional(),
      }),
    ),
  });

  router.get('/contribution-room', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const fhsaEligible = resolveRouteFhsaEligibility(db, user?.id);

    let taxYear: number | undefined;
    if (typeof req.query.taxYear === 'string' && req.query.taxYear.trim() !== '') {
      taxYear = z.coerce.number().int().min(2009).max(2100).parse(req.query.taxYear);
    }

    const rooms = listUnifiedRooms(db, workspace, {
      fhsaEligible,
      fxRate,
      taxYear,
    });
    const response: ContributionRoomResponse = toContributionRoomResponse(rooms, taxYear);
    res.json(response);
  });

  router.put('/contribution-room', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const fhsaEligible = resolveRouteFhsaEligibility(db, user?.id);
    const body = contributionRoomSchema.parse(req.body);

    const existingRooms = listUnifiedRooms(db, workspace, {
      fhsaEligible,
      fxRate,
      taxYear: body.taxYear,
    });
    const defaultYear = Number(getLocalIsoDate().slice(0, 4)) || 2026;
    const targetYear =
      body.taxYear ??
      (existingRooms.length > 0
        ? Math.max(...existingRooms.map((r) => r.taxYear))
        : defaultYear);

    const rooms = upsertUnifiedRoomsBatch(db, workspace, targetYear, body.buckets, {
      fhsaEligible,
      fxRate,
    });
    const response: ContributionRoomResponse = toContributionRoomResponse(rooms, targetYear);
    res.json(response);
  });

  return router;
}
