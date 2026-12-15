import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows } from '../db/connection.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import {
  getRegisteredRoomsSummary,
  loadWorkspaceAccountsAndSummary,
  round2,
} from './accounts.js';
import { getAuthenticatedUser } from '../middleware/pinAuth.js';
import { HttpError, resolveWorkspace } from './system.js';
import { computeSalarySummary } from '@shared/analytics/budget';
import type {
  PayFrequency,
  PlanningScenario,
  SalaryDeduction,
  SalaryProfile,
  Workspace,
} from '@shared/types/finance';
import type { PlannerDefaultsResponse, PlanningScenarioResponse } from '@shared/types/api';

function mapScenarioRow(row: Record<string, unknown>): PlanningScenario {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    name: String(row.name),
    description: String(row.description),
    monthlyIncome: Number(row.monthly_income),
    monthlyExpenses: Number(row.monthly_expenses),
    monthlyContribution: Number(row.monthly_contribution),
    currentNetWorth: Number(row.current_net_worth),
    currentInvested: Number(row.current_invested),
    currentDebt: Number(row.current_debt),
    debtApr: Number(row.debt_apr),
    monthlyDebtPayment: Number(row.monthly_debt_payment),
    expectedReturnPct: Number(row.expected_return_pct),
    inflationPct: Number(row.inflation_pct),
    horizonYears: Number(row.horizon_years),
    extraMonthlySavings: Number(row.extra_monthly_savings),
    extraDebtPayment: Number(row.extra_debt_payment),
    tfsaAnnualContribution: Number(row.tfsa_annual_contribution),
    rrspAnnualContribution: Number(row.rrsp_annual_contribution),
    fhsaAnnualContribution: Number(row.fhsa_annual_contribution),
    retirementAge:
      row.retirement_age === null || row.retirement_age === undefined
        ? null
        : Number(row.retirement_age),
    currentAge:
      row.current_age === null || row.current_age === undefined ? null : Number(row.current_age),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const createScenarioSchema = z.object({
  name: z.string().trim().min(1, 'Scenario name is required').max(120),
  description: z.string().max(500).optional().default(''),
  monthlyIncome: z.number().finite().min(0),
  monthlyExpenses: z.number().finite().min(0),
  monthlyContribution: z.number().finite().min(0),
  currentNetWorth: z.number().finite(),
  currentInvested: z.number().finite().min(0),
  currentDebt: z.number().finite().min(0),
  debtApr: z.number().finite().min(0).max(100),
  monthlyDebtPayment: z.number().finite().min(0),
  expectedReturnPct: z.number().finite().min(-50).max(50),
  inflationPct: z.number().finite().min(0).max(30),
  horizonYears: z.number().int().min(1).max(60),
  extraMonthlySavings: z.number().finite().min(0).optional().default(0),
  extraDebtPayment: z.number().finite().min(0).optional().default(0),
  tfsaAnnualContribution: z.number().finite().min(0).optional().default(0),
  rrspAnnualContribution: z.number().finite().min(0).optional().default(0),
  fhsaAnnualContribution: z.number().finite().min(0).optional().default(0),
  retirementAge: z.number().int().min(18).max(110).nullable().optional().default(null),
  currentAge: z.number().int().min(18).max(100).nullable().optional().default(null),
});

const updateScenarioSchema = createScenarioSchema.partial();

export function createPlannerRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;

    const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
    const visibleAccounts = accountsSummary.filter((a) => !a.isHidden);

    let totalAssetsCad = 0;
    let currentInvested = 0;
    let currentDebt = 0;
    let weightedAprNumerator = 0;
    let weightedAprDenominator = 0;
    let monthlyDebtPayment = 0;

    for (const acc of visibleAccounts) {
      if (acc.accountClass === 'investment') {
        currentInvested += Math.max(0, acc.totalValueCad);
        totalAssetsCad += Math.max(0, acc.totalValueCad);
      } else if (acc.accountClass === 'banking' || acc.accountClass === 'asset') {
        if (acc.totalValueCad >= 0) {
          totalAssetsCad += acc.totalValueCad;
        } else {
          currentDebt += Math.abs(acc.totalValueCad);
        }
      } else if (acc.accountClass === 'credit' || acc.accountClass === 'liability') {
        const debtAmt = acc.totalValueCad < 0 ? Math.abs(acc.totalValueCad) : 0;
        currentDebt += debtAmt;
        if (debtAmt > 0 && acc.apr !== null && Number.isFinite(acc.apr)) {
          weightedAprNumerator += debtAmt * acc.apr;
          weightedAprDenominator += debtAmt;
        }
        if (debtAmt > 0 && acc.minimumPayment !== null && Number.isFinite(acc.minimumPayment)) {
          monthlyDebtPayment += acc.minimumPayment;
        }
      }
    }

    currentInvested = round2(currentInvested);
    totalAssetsCad = round2(totalAssetsCad);
    currentDebt = round2(currentDebt);
    const currentNetWorth = round2(totalAssetsCad - currentDebt);
    const weightedDebtApr =
      weightedAprDenominator > 0 ? round2(weightedAprNumerator / weightedAprDenominator) : 0;
    monthlyDebtPayment = round2(monthlyDebtPayment);

    // Monthly income from salary profile or actual average income transactions
    const salaryRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(workspace) as Record<string, unknown> | undefined,
    );
    let monthlyIncome = 0;
    if (salaryRow) {
      let deductions: SalaryDeduction[] = [];
      try {
        deductions = JSON.parse(String(salaryRow.deductions_json || '[]')) as SalaryDeduction[];
      } catch {
        deductions = [];
      }
      const profile: SalaryProfile = {
        id: String(salaryRow.id),
        workspace,
        name: String(salaryRow.name),
        payFrequency: salaryRow.pay_frequency as PayFrequency,
        grossPerPay: Number(salaryRow.gross_per_pay),
        netPerPay: Number(salaryRow.net_per_pay),
        deductions,
        employerMatchPerPay: Number(salaryRow.employer_match_per_pay),
        province: String(salaryRow.province),
        updatedAt: String(salaryRow.updated_at),
      };
      monthlyIncome = computeSalarySummary(profile).monthlyNetCad;
    } else {
      const incomeMonths = normalizeRows<{ ym: string; total: number }>(
        db
          .prepare(
            `SELECT substr(date, 1, 7) AS ym, SUM(amount_cad) AS total
             FROM transactions
             WHERE workspace = ? AND is_transfer = 0 AND bucket = 'income' AND amount_cad > 0
             GROUP BY ym
             ORDER BY ym DESC
             LIMIT 3`,
          )
          .all(workspace) as Record<string, unknown>[],
      );
      if (incomeMonths.length > 0) {
        monthlyIncome = round2(
          incomeMonths.reduce((sum, r) => sum + Number(r.total), 0) / incomeMonths.length,
        );
      }
    }

    // Monthly expenses from full months of needs + wants outflows (or budget limits fallback)
    const expenseMonths = normalizeRows<{ ym: string; max_day: number; spent: number }>(
      db
        .prepare(
          `SELECT
             substr(date, 1, 7) AS ym,
             MAX(CAST(substr(date, 9, 2) AS INTEGER)) AS max_day,
             SUM(-amount_cad) AS spent
           FROM transactions
           WHERE workspace = ?
             AND is_transfer = 0
             AND bucket IN ('needs', 'wants')
           GROUP BY ym
           ORDER BY ym DESC
           LIMIT 6`,
        )
        .all(workspace) as Record<string, unknown>[],
    );

    let monthlyExpenses = 0;
    if (expenseMonths.length > 0) {
      const fullMonths = expenseMonths.filter((m) => Number(m.max_day) >= 24);
      const sample = (fullMonths.length > 0 ? fullMonths : expenseMonths).slice(0, 3);
      monthlyExpenses = round2(
        Math.max(0, sample.reduce((sum, m) => sum + Number(m.spent), 0) / sample.length),
      );
    } else {
      const budgetNeedsWants = normalizeRow<{ total: number | null }>(
        db
          .prepare(
            `SELECT SUM(monthly_limit) AS total
             FROM budget_categories
             WHERE workspace = ? AND bucket IN ('needs', 'wants')`,
          )
          .get(workspace) as Record<string, unknown> | undefined,
      );
      monthlyExpenses = round2(Number(budgetNeedsWants?.total ?? 0));
    }

    // Monthly contribution from investment transfers / savings transactions / savings budget
    const savingsFlowMonths = normalizeRows<{ ym: string; total: number }>(
      db
        .prepare(
          `SELECT substr(date, 1, 7) AS ym, SUM(ABS(amount_cad)) AS total
           FROM transactions
           WHERE workspace = ?
             AND amount_cad < 0
             AND (bucket = 'savings' OR (is_transfer = 1 AND category = 'Investment Transfer'))
           GROUP BY ym
           ORDER BY ym DESC
           LIMIT 3`,
        )
        .all(workspace) as Record<string, unknown>[],
    );

    let monthlyContribution = 0;
    if (savingsFlowMonths.length > 0) {
      monthlyContribution = round2(
        savingsFlowMonths.reduce((sum, r) => sum + Number(r.total), 0) / savingsFlowMonths.length,
      );
    } else {
      const savingsBudget = normalizeRow<{ total: number | null }>(
        db
          .prepare(
            `SELECT SUM(monthly_limit) AS total FROM budget_categories WHERE workspace = ? AND bucket = 'savings'`,
          )
          .get(workspace) as Record<string, unknown> | undefined,
      );
      const budgetLimit = Number(savingsBudget?.total ?? 0);
      monthlyContribution =
        budgetLimit > 0 ? round2(budgetLimit) : round2(Math.max(0, monthlyIncome - monthlyExpenses));
    }

    const registeredRooms = getRegisteredRoomsSummary(db, workspace);

    const scenarios = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM planning_scenarios WHERE workspace = ? ORDER BY created_at ASC, id ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapScenarioRow);

    const response: PlannerDefaultsResponse = {
      activeWorkspace: workspace,
      monthlyIncome,
      monthlyExpenses,
      monthlyContribution,
      currentNetWorth,
      currentInvested,
      currentDebt,
      weightedDebtApr,
      monthlyDebtPayment,
      registeredRooms,
      scenarios,
    };

    res.json(response);
  });

  router.post('/scenarios', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createScenarioSchema.parse(req.body);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO planning_scenarios (
         id, workspace, name, description, monthly_income, monthly_expenses,
         monthly_contribution, current_net_worth, current_invested, current_debt,
         debt_apr, monthly_debt_payment, expected_return_pct, inflation_pct,
         horizon_years, extra_monthly_savings, extra_debt_payment,
         tfsa_annual_contribution, rrsp_annual_contribution, fhsa_annual_contribution,
         retirement_age, current_age, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.name,
      body.description,
      body.monthlyIncome,
      body.monthlyExpenses,
      body.monthlyContribution,
      body.currentNetWorth,
      body.currentInvested,
      body.currentDebt,
      body.debtApr,
      body.monthlyDebtPayment,
      body.expectedReturnPct,
      body.inflationPct,
      body.horizonYears,
      body.extraMonthlySavings,
      body.extraDebtPayment,
      body.tfsaAnnualContribution,
      body.rrspAnnualContribution,
      body.fhsaAnnualContribution,
      body.retirementAge ?? null,
      body.currentAge ?? null,
      nowIso,
      nowIso,
    );

    const scenario = mapScenarioRow(
      normalizeRow(
        db.prepare(`SELECT * FROM planning_scenarios WHERE id = ?`).get(id) as Record<
          string,
          unknown
        >,
      )!,
    );
    const response: PlanningScenarioResponse = { scenario };
    res.status(201).json(response);
  });

  router.patch('/scenarios/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateScenarioSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM planning_scenarios WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'SCENARIO_NOT_FOUND', 'Planning scenario not found');
    }
    const existing = mapScenarioRow(existingRow);

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE planning_scenarios
       SET name = ?,
           description = ?,
           monthly_income = ?,
           monthly_expenses = ?,
           monthly_contribution = ?,
           current_net_worth = ?,
           current_invested = ?,
           current_debt = ?,
           debt_apr = ?,
           monthly_debt_payment = ?,
           expected_return_pct = ?,
           inflation_pct = ?,
           horizon_years = ?,
           extra_monthly_savings = ?,
           extra_debt_payment = ?,
           tfsa_annual_contribution = ?,
           rrsp_annual_contribution = ?,
           fhsa_annual_contribution = ?,
           retirement_age = ?,
           current_age = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.name ?? existing.name,
      body.description ?? existing.description,
      body.monthlyIncome ?? existing.monthlyIncome,
      body.monthlyExpenses ?? existing.monthlyExpenses,
      body.monthlyContribution ?? existing.monthlyContribution,
      body.currentNetWorth ?? existing.currentNetWorth,
      body.currentInvested ?? existing.currentInvested,
      body.currentDebt ?? existing.currentDebt,
      body.debtApr ?? existing.debtApr,
      body.monthlyDebtPayment ?? existing.monthlyDebtPayment,
      body.expectedReturnPct ?? existing.expectedReturnPct,
      body.inflationPct ?? existing.inflationPct,
      body.horizonYears ?? existing.horizonYears,
      body.extraMonthlySavings ?? existing.extraMonthlySavings,
      body.extraDebtPayment ?? existing.extraDebtPayment,
      body.tfsaAnnualContribution ?? existing.tfsaAnnualContribution,
      body.rrspAnnualContribution ?? existing.rrspAnnualContribution,
      body.fhsaAnnualContribution ?? existing.fhsaAnnualContribution,
      body.retirementAge !== undefined ? body.retirementAge : existing.retirementAge,
      body.currentAge !== undefined ? body.currentAge : existing.currentAge,
      nowIso,
      id,
      workspace,
    );

    const scenario = mapScenarioRow(
      normalizeRow(
        db.prepare(`SELECT * FROM planning_scenarios WHERE id = ?`).get(id) as Record<
          string,
          unknown
        >,
      )!,
    );
    const response: PlanningScenarioResponse = { scenario };
    res.json(response);
  });

  router.delete('/scenarios/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const result = db
      .prepare(`DELETE FROM planning_scenarios WHERE id = ? AND workspace = ?`)
      .run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'SCENARIO_NOT_FOUND', 'Planning scenario not found');
    }

    res.json({ ok: true, id });
  });

  return router;
}
