import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows } from '../db/connection.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { listUnifiedRooms } from '../services/contributionRooms.js';
import {
  loadWorkspaceAccountsAndSummary,
  resolveRouteFhsaEligibility,
  round2,
} from './accounts.js';
import { normalizeProvinceCode, resolveWorkspaceProvince } from './budget.js';
import { getAuthenticatedUser, isDemoGuestSession } from '../middleware/pinAuth.js';
import { HttpError, resolveWorkspace, toPublicWorkspace, userLiveWorkspace } from './system.js';
import { computeSalarySummary } from '@shared/analytics/budget';
import type {
  PayFrequency,
  PlanningScenario,
  PostRetirementConfig,
  ProvinceCode,
  SalaryDeduction,
  SalaryProfile,
  Workspace,
} from '@shared/types/finance';
import type {
  PlannerDefaultsResponse,
  PlannerScope,
  PlanningScenarioResponse,
  PostRetirementConfigResponse,
  PostRetirementScenario,
  PostRetirementScenarioResponse,
  PostRetirementScenariosResponse,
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

const provinceCodeSchema = z
  .string()
  .trim()
  .refine((val) => VALID_PROVINCE_SET.has(val.toUpperCase()), {
    message: 'Province must be a valid Canadian province or territory code',
  })
  .transform((val) => val.toUpperCase() as ProvinceCode);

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
    safeWithdrawalRatePct:
      row.safe_withdrawal_rate_pct === null || row.safe_withdrawal_rate_pct === undefined
        ? 4
        : Number(row.safe_withdrawal_rate_pct),
    annualRetirementSpending:
      row.annual_retirement_spending === null || row.annual_retirement_spending === undefined
        ? null
        : Number(row.annual_retirement_spending),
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
  safeWithdrawalRatePct: z.number().finite().min(0.5).max(20).optional(),
  annualRetirementSpending: z.number().finite().min(0).nullable().optional(),
  retirementAge: z.number().int().min(18).max(110).nullable().optional().default(null),
  currentAge: z.number().int().min(18).max(100).nullable().optional().default(null),
});

const updateScenarioSchema = createScenarioSchema.partial();

const additionalPensionSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().max(120),
  category: z.enum(['rregop', 'employer_db', 'employer_dc', 'cpp', 'annuity', 'foreign', 'other']),
  monthlyAmount: z.number().finite().min(0),
  startAge: z.number().finite().min(0).max(120),
  endAge: z
    .number()
    .finite()
    .min(0)
    .max(120)
    .nullable()
    .optional()
    .transform((v) => (v === null ? undefined : v)),
  indexed: z.boolean().optional(),
});

const postRetirementInputsSchema = z.object({
  startingBalances: z.object({
    tfsa: z.number().finite().min(0),
    rrsp: z.number().finite().min(0),
    nonReg: z.number().finite().min(0),
    cash: z.number().finite().min(0),
  }),
  retirementAge: z.number().finite().min(18).max(110),
  planUntilAge: z.number().finite().min(19).max(120),
  monthlySpendingCad: z.number().finite().min(0),
  slowGoAge: z.number().finite().min(18).max(120),
  slowGoPct: z.number().finite().min(0).max(200),
  noGoAge: z.number().finite().min(18).max(120),
  noGoPct: z.number().finite().min(0).max(200),
  noGoHealthcareMonthly: z.number().finite().min(0),
  qppMonthly: z.number().finite().min(0),
  qppStartAge: z.number().finite().min(18).max(110),
  oasMonthly: z.number().finite().min(0),
  oasStartAge: z.number().finite().min(18).max(110),
  pensionMonthly: z.number().finite().min(0),
  pensionStartAge: z.number().finite().min(18).max(110),
  additionalPensions: z.array(additionalPensionSchema).optional(),
  expectedReturnPct: z.number().finite().min(-50).max(50),
  cashReturnPct: z.number().finite().min(-50).max(50),
  inflationPct: z.number().finite().min(0).max(30),
  withdrawalOrder: z.enum(['rrsp_first', 'non_reg_first', 'balanced']),
  taxMode: z.enum(['quebec_auto', 'custom_flat']),
  customTaxRatePct: z.number().finite().min(0).max(100),
  nonRegInclusionPct: z.number().finite().min(0).max(100),
  startCalendarYear: z.number().int().min(1900).max(2200).optional(),
  province: provinceCodeSchema.optional(),
});

const postRetirementConfigShape = {
  inputs: postRetirementInputsSchema,
  locked: z.boolean(),
  lockedFields: z
    .array(z.enum(['startingBalances', 'retirementAge', 'monthlySpendingCad', 'inflationPct']))
    .optional(),
  valuationMode: z.enum(['real', 'nominal']).optional(),
  updatedAt: z.string().optional(),
};

const postRetirementConfigSchema = z.object(postRetirementConfigShape);
const storedPostRetirementConfigSchema = z.object({
  ...postRetirementConfigShape,
  locked: z.boolean().optional().default(false),
});

const scopeSchema = z.enum(['personal', 'household']).default('personal');

function resolvePlannerWorkspace(
  db: DatabaseSync,
  req: Request,
): { workspace: Workspace; scope: PlannerScope; householdId: string | null } {
  const scope: PlannerScope = scopeSchema.parse(req.query.scope ?? 'personal');
  if (scope === 'personal') {
    return { workspace: resolveWorkspace(db, req), scope: 'personal', householdId: null };
  }

  if (isDemoGuestSession(req)) {
    throw new HttpError(
      403,
      'DEMO_RESTRICTED',
      'Sign in to a personal profile to manage household plans.',
    );
  }
  const user = getAuthenticatedUser(req, db);
  if (!user) {
    throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to manage household plans.');
  }

  const selfRow = normalizeRow<{ household_id: string | null }>(
    db.prepare(`SELECT household_id FROM users WHERE id = ?`).get(user.id) as
      | Record<string, unknown>
      | undefined,
  );
  const householdId = selfRow?.household_id ? String(selfRow.household_id) : null;
  if (!householdId) {
    throw new HttpError(
      403,
      'HOUSEHOLD_REQUIRED',
      'Join or create a household to manage household plans.',
    );
  }

  return {
    workspace: `h:${householdId}:live` as Workspace,
    scope: 'household',
    householdId,
  };
}

function computeWorkspacePlannerDefaults(
  db: DatabaseSync,
  ws: Workspace,
  fxRate: number,
) {
  const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, ws, fxRate);
  const visibleAccounts = accountsSummary.filter((a) => !a.isHidden);

  let totalAssetsCad = 0;
  let currentInvested = 0;
  let currentDebt = 0;
  let weightedAprNumerator = 0;
  let weightedAprDenominator = 0;
  let monthlyDebtPayment = 0;

  const debtAccounts: NonNullable<PlannerDefaultsResponse['debtAccounts']> = [];
  const balancesByAccountType: NonNullable<PlannerDefaultsResponse['balancesByAccountType']> = {
    tfsa: 0,
    rrsp: 0,
    fhsa: 0,
    nonReg: 0,
    cash: 0,
  };

  for (const acc of visibleAccounts) {
    if (acc.accountClass === 'investment') {
      const val = Math.max(0, acc.totalValueCad);
      currentInvested += val;
      totalAssetsCad += val;
      if (acc.subtype === 'tfsa') {
        balancesByAccountType.tfsa += val;
      } else if (acc.subtype === 'rrsp') {
        balancesByAccountType.rrsp += val;
      } else if (acc.subtype === 'fhsa') {
        balancesByAccountType.fhsa += val;
      } else {
        balancesByAccountType.nonReg += val;
      }
    } else if (acc.accountClass === 'banking') {
      if (acc.totalValueCad >= 0) {
        totalAssetsCad += acc.totalValueCad;
        balancesByAccountType.cash += acc.totalValueCad;
      } else {
        currentDebt += Math.abs(acc.totalValueCad);
      }
    } else if (acc.accountClass === 'asset') {
      if (acc.totalValueCad >= 0) {
        totalAssetsCad += acc.totalValueCad;
      } else {
        currentDebt += Math.abs(acc.totalValueCad);
      }
    } else if (acc.accountClass === 'credit' || acc.accountClass === 'liability') {
      const debtAmt = acc.totalValueCad < 0 ? Math.abs(acc.totalValueCad) : 0;
      currentDebt += debtAmt;
      if (debtAmt > 0) {
        const apr = acc.apr !== null && Number.isFinite(acc.apr) ? round2(acc.apr) : 0;
        debtAccounts.push({
          id: acc.id,
          name: acc.name,
          balanceCad: round2(debtAmt),
          apr,
        });
        if (acc.apr !== null && Number.isFinite(acc.apr)) {
          weightedAprNumerator += debtAmt * acc.apr;
          weightedAprDenominator += debtAmt;
        }
        if (acc.minimumPayment !== null && Number.isFinite(acc.minimumPayment)) {
          monthlyDebtPayment += acc.minimumPayment;
        }
      }
    }
  }

  balancesByAccountType.tfsa = round2(balancesByAccountType.tfsa);
  balancesByAccountType.rrsp = round2(balancesByAccountType.rrsp);
  balancesByAccountType.fhsa = round2(balancesByAccountType.fhsa);
  balancesByAccountType.nonReg = round2(balancesByAccountType.nonReg);
  balancesByAccountType.cash = round2(balancesByAccountType.cash);

  currentInvested = round2(currentInvested);
  totalAssetsCad = round2(totalAssetsCad);
  currentDebt = round2(currentDebt);
  const currentNetWorth = round2(totalAssetsCad - currentDebt);

  // Monthly income from salary profile or actual average income transactions
  const salaryRow = normalizeRow<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(ws) as Record<string, unknown> | undefined,
  );
  let monthlyIncome = 0;
  let salaryProfileId: string | null = null;
  let employerMatchMonthlyCad = 0;
  let salaryProvince: ProvinceCode | null = null;

  if (salaryRow) {
    let deductions: SalaryDeduction[] = [];
    try {
      deductions = JSON.parse(String(salaryRow.deductions_json || '[]')) as SalaryDeduction[];
    } catch {
      deductions = [];
    }
    salaryProfileId = String(salaryRow.id);
    salaryProvince = normalizeProvinceCode(salaryRow.province);
    const profile: SalaryProfile = {
      id: salaryProfileId,
      workspace: ws,
      name: String(salaryRow.name),
      payFrequency: salaryRow.pay_frequency as PayFrequency,
      grossPerPay: Number(salaryRow.gross_per_pay),
      netPerPay: Number(salaryRow.net_per_pay),
      deductions,
      employerMatchPerPay: Number(salaryRow.employer_match_per_pay),
      province: salaryProvince ?? 'QC',
      updatedAt: String(salaryRow.updated_at),
    };
    const salarySummary = computeSalarySummary(profile);
    monthlyIncome = salarySummary.monthlyNetCad;
    employerMatchMonthlyCad = salarySummary.monthlyEmployerMatchCad;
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
        .all(ws) as Record<string, unknown>[],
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
      .all(ws) as Record<string, unknown>[],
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
        .get(ws) as Record<string, unknown> | undefined,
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
      .all(ws) as Record<string, unknown>[],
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
        .get(ws) as Record<string, unknown> | undefined,
    );
    const budgetLimit = Number(savingsBudget?.total ?? 0);
    monthlyContribution =
      budgetLimit > 0 ? round2(budgetLimit) : round2(Math.max(0, monthlyIncome - monthlyExpenses));
  }

  return {
    totalAssetsCad,
    currentInvested,
    currentDebt,
    currentNetWorth,
    weightedAprNumerator,
    weightedAprDenominator,
    monthlyDebtPayment: round2(monthlyDebtPayment),
    monthlyIncome,
    monthlyExpenses,
    monthlyContribution,
    salaryProfileId,
    employerMatchMonthlyCad,
    salaryProvince,
    debtAccounts,
    balancesByAccountType,
  };
}

export function createPlannerRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const { workspace, scope, householdId } = resolvePlannerWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;

    if (scope === 'household' && householdId) {
      const householdUsers = normalizeRows<{
        id: string;
        username: string;
        display_name: string;
        date_of_birth: string | null;
      }>(
        db
          .prepare(
            `SELECT id, username, display_name, date_of_birth FROM users WHERE household_id = ? ORDER BY created_at ASC, LOWER(username) ASC`,
          )
          .all(householdId) as Record<string, unknown>[],
      );

      let totalAssetsCad = 0;
      let currentInvested = 0;
      let currentDebt = 0;
      let weightedAprNumerator = 0;
      let weightedAprDenominator = 0;
      let monthlyDebtPayment = 0;
      let monthlyIncome = 0;
      let monthlyExpenses = 0;
      let monthlyContribution = 0;
      let employerMatchMonthlyCad = 0;
      const balancesByAccountType: NonNullable<PlannerDefaultsResponse['balancesByAccountType']> = {
        tfsa: 0,
        rrsp: 0,
        fhsa: 0,
        nonReg: 0,
        cash: 0,
      };

      const householdMembers: NonNullable<PlannerDefaultsResponse['householdMembers']> = [];

      for (const member of householdUsers) {
        const memberWorkspace = userLiveWorkspace(member.id);
        const d = computeWorkspacePlannerDefaults(db, memberWorkspace, fxRate);
        totalAssetsCad += d.totalAssetsCad;
        currentInvested += d.currentInvested;
        currentDebt += d.currentDebt;
        weightedAprNumerator += d.weightedAprNumerator;
        weightedAprDenominator += d.weightedAprDenominator;
        monthlyDebtPayment += d.monthlyDebtPayment;
        monthlyIncome += d.monthlyIncome;
        monthlyExpenses += d.monthlyExpenses;
        monthlyContribution += d.monthlyContribution;
        employerMatchMonthlyCad += d.employerMatchMonthlyCad;
        balancesByAccountType.tfsa += d.balancesByAccountType.tfsa;
        balancesByAccountType.rrsp += d.balancesByAccountType.rrsp;
        balancesByAccountType.fhsa += d.balancesByAccountType.fhsa;
        balancesByAccountType.nonReg += d.balancesByAccountType.nonReg;
        balancesByAccountType.cash += d.balancesByAccountType.cash;

        const memberScenarioRow = normalizeRow<Record<string, unknown>>(
          db
            .prepare(
              `SELECT * FROM planning_scenarios WHERE workspace = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
            )
            .get(memberWorkspace) as Record<string, unknown> | undefined,
        );
        const memberScenario = memberScenarioRow ? mapScenarioRow(memberScenarioRow) : null;

        const postRetRow = normalizeRow<{ value: string }>(
          db
            .prepare(`SELECT value FROM app_settings WHERE key = ?`)
            .get(`post_retirement:${memberWorkspace}`) as Record<string, unknown> | undefined,
        );
        let memberPostRetirementConfig: PostRetirementConfig | null = null;
        if (postRetRow?.value) {
          try {
            const parsed = JSON.parse(postRetRow.value);
            const validated = postRetirementConfigSchema.safeParse(parsed);
            if (validated.success) {
              memberPostRetirementConfig = validated.data;
            }
          } catch {
            memberPostRetirementConfig = null;
          }
        }

        householdMembers.push({
          id: member.id,
          username: member.username,
          displayName: member.display_name,
          dateOfBirth: member.date_of_birth ?? null,
          currentNetWorth: round2(d.totalAssetsCad - d.currentDebt),
          currentInvested: round2(d.currentInvested),
          currentDebt: round2(d.currentDebt),
          monthlyIncome: round2(d.monthlyIncome),
          monthlyExpenses: round2(d.monthlyExpenses),
          monthlyContribution: round2(d.monthlyContribution),
          employerMatchMonthlyCad: round2(d.employerMatchMonthlyCad),
          balancesByAccountType: d.balancesByAccountType,
          currentAge: memberScenario?.currentAge ?? null,
          retirementAge: memberScenario?.retirementAge ?? null,
          expectedReturnPct: memberScenario?.expectedReturnPct ?? null,
          horizonYears: memberScenario?.horizonYears ?? null,
          postRetirementConfig: memberPostRetirementConfig,
        });
      }

      balancesByAccountType.tfsa = round2(balancesByAccountType.tfsa);
      balancesByAccountType.rrsp = round2(balancesByAccountType.rrsp);
      balancesByAccountType.fhsa = round2(balancesByAccountType.fhsa);
      balancesByAccountType.nonReg = round2(balancesByAccountType.nonReg);
      balancesByAccountType.cash = round2(balancesByAccountType.cash);

      const province = resolveWorkspaceProvince(db, user ? userLiveWorkspace(user.id) : 'live', user?.id, null);
      const scenarios = normalizeRows<Record<string, unknown>>(
        db
          .prepare(`SELECT * FROM planning_scenarios WHERE workspace = ? ORDER BY created_at ASC, id ASC`)
          .all(workspace) as Record<string, unknown>[],
      ).map(mapScenarioRow);

      const response: PlannerDefaultsResponse = {
        activeWorkspace: 'live',
        scope: 'household',
        monthlyIncome: round2(monthlyIncome),
        monthlyExpenses: round2(monthlyExpenses),
        monthlyContribution: round2(monthlyContribution),
        currentNetWorth: round2(totalAssetsCad - currentDebt),
        currentInvested: round2(currentInvested),
        currentDebt: round2(currentDebt),
        weightedDebtApr:
          weightedAprDenominator > 0 ? round2(weightedAprNumerator / weightedAprDenominator) : 0,
        monthlyDebtPayment: round2(monthlyDebtPayment),
        province,
        salaryProfileId: null,
        employerMatchMonthlyCad: round2(employerMatchMonthlyCad),
        debtAccounts: [],
        balancesByAccountType,
        registeredRooms: [],
        scenarios,
        householdMembers,
      };
      res.json(response);
      return;
    }

    const d = computeWorkspacePlannerDefaults(db, workspace, fxRate);
    const weightedDebtApr =
      d.weightedAprDenominator > 0 ? round2(d.weightedAprNumerator / d.weightedAprDenominator) : 0;
    const province = resolveWorkspaceProvince(db, workspace, user?.id, d.salaryProvince);

    const fhsaEligible = resolveRouteFhsaEligibility(db, user?.id);
    const allRooms = listUnifiedRooms(db, workspace, { fhsaEligible, fxRate });
    const latestTaxYear =
      allRooms.length > 0 ? Math.max(...allRooms.map((r) => r.taxYear)) : null;
    const registeredRooms =
      latestTaxYear !== null ? allRooms.filter((r) => r.taxYear === latestTaxYear) : [];

    const scenarios = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM planning_scenarios WHERE workspace = ? ORDER BY created_at ASC, id ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(mapScenarioRow);

    const response: PlannerDefaultsResponse = {
      activeWorkspace: toPublicWorkspace(workspace),
      scope: 'personal',
      monthlyIncome: d.monthlyIncome,
      monthlyExpenses: d.monthlyExpenses,
      monthlyContribution: d.monthlyContribution,
      currentNetWorth: d.currentNetWorth,
      currentInvested: d.currentInvested,
      currentDebt: d.currentDebt,
      weightedDebtApr,
      monthlyDebtPayment: d.monthlyDebtPayment,
      province,
      salaryProfileId: d.salaryProfileId,
      employerMatchMonthlyCad: d.employerMatchMonthlyCad,
      debtAccounts: d.debtAccounts,
      balancesByAccountType: d.balancesByAccountType,
      registeredRooms,
      scenarios,
    };

    res.json(response);
  });

  router.get('/post-retirement', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const row = normalizeRow<{ value: string; updated_at: string }>(
      db
        .prepare(`SELECT value, updated_at FROM app_settings WHERE key = ?`)
        .get(`post_retirement:${workspace}`) as Record<string, unknown> | undefined,
    );

    let config: PostRetirementConfig | null = null;
    if (row?.value) {
      try {
        const parsed = storedPostRetirementConfigSchema.safeParse(JSON.parse(row.value));
        if (parsed.success) {
          config = {
            ...parsed.data,
            updatedAt: parsed.data.updatedAt ?? (row.updated_at ? String(row.updated_at) : undefined),
          };
        }
      } catch {
        config = null;
      }
    }

    const response: PostRetirementConfigResponse = { config };
    res.json(response);
  });

  router.put('/post-retirement', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const parsed = postRetirementConfigSchema.parse(req.body);
    const nowIso = new Date().toISOString();
    const config: PostRetirementConfig = {
      ...parsed,
      updatedAt: nowIso,
    };

    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(`post_retirement:${workspace}`, JSON.stringify(config), nowIso);

    const response: PostRetirementConfigResponse = { config };
    res.json(response);
  });

  const postRetirementScenarioCreateSchema = z.object({
    name: z.string().trim().min(1, 'Projection name is required').max(80),
    config: postRetirementConfigSchema,
  });

  const postRetirementScenarioUpdateSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    config: postRetirementConfigSchema.optional(),
  });

  const readPostRetirementScenarios = (workspace: string): PostRetirementScenario[] => {
    const row = normalizeRow<{ value: string }>(
      db
        .prepare(`SELECT value FROM app_settings WHERE key = ?`)
        .get(`post_retirement_scenarios:${workspace}`) as Record<string, unknown> | undefined,
    );
    if (!row?.value) return [];
    try {
      const parsed = JSON.parse(row.value);
      if (!Array.isArray(parsed)) return [];
      const out: PostRetirementScenario[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const cfgParsed = storedPostRetirementConfigSchema.safeParse(rec.config);
        if (typeof rec.id === 'string' && typeof rec.name === 'string' && cfgParsed.success) {
          out.push({
            id: rec.id,
            name: rec.name,
            config: cfgParsed.data,
            createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
            updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  const writePostRetirementScenarios = (
    workspace: string,
    scenarios: PostRetirementScenario[],
    nowIso: string,
  ): void => {
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(`post_retirement_scenarios:${workspace}`, JSON.stringify(scenarios), nowIso);
  };

  router.get('/post-retirement/scenarios', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const scenarios = readPostRetirementScenarios(workspace);
    const response: PostRetirementScenariosResponse = { scenarios };
    res.json(response);
  });

  router.post('/post-retirement/scenarios', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const body = postRetirementScenarioCreateSchema.parse(req.body);
    const nowIso = new Date().toISOString();
    const scenarios = readPostRetirementScenarios(workspace);
    const scenario: PostRetirementScenario = {
      id: crypto.randomUUID(),
      name: body.name,
      config: { ...body.config, updatedAt: nowIso },
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    scenarios.push(scenario);
    writePostRetirementScenarios(workspace, scenarios, nowIso);
    const response: PostRetirementScenarioResponse = { scenario };
    res.status(201).json(response);
  });

  router.patch('/post-retirement/scenarios/:id', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const { id } = req.params;
    const body = postRetirementScenarioUpdateSchema.parse(req.body);
    const nowIso = new Date().toISOString();
    const scenarios = readPostRetirementScenarios(workspace);
    const idx = scenarios.findIndex((s) => s.id === id);
    if (idx < 0) {
      throw new HttpError(404, 'SCENARIO_NOT_FOUND', 'Post-retirement projection not found');
    }
    const existing = scenarios[idx];
    const updated: PostRetirementScenario = {
      ...existing,
      name: body.name ?? existing.name,
      config: body.config ? { ...body.config, updatedAt: nowIso } : existing.config,
      updatedAt: nowIso,
    };
    scenarios[idx] = updated;
    writePostRetirementScenarios(workspace, scenarios, nowIso);
    const response: PostRetirementScenarioResponse = { scenario: updated };
    res.json(response);
  });

  router.delete('/post-retirement/scenarios/:id', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
    const { id } = req.params;
    const nowIso = new Date().toISOString();
    const scenarios = readPostRetirementScenarios(workspace);
    const next = scenarios.filter((s) => s.id !== id);
    if (next.length === scenarios.length) {
      throw new HttpError(404, 'SCENARIO_NOT_FOUND', 'Post-retirement projection not found');
    }
    writePostRetirementScenarios(workspace, next, nowIso);
    res.json({ ok: true });
  });

  router.post('/scenarios', (req, res) => {
    const { workspace } = resolvePlannerWorkspace(db, req);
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
         safe_withdrawal_rate_pct, annual_retirement_spending,
         retirement_age, current_age, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      body.safeWithdrawalRatePct ?? 4,
      body.annualRetirementSpending ?? null,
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
    const { workspace } = resolvePlannerWorkspace(db, req);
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
           safe_withdrawal_rate_pct = ?,
           annual_retirement_spending = ?,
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
      body.safeWithdrawalRatePct ?? existing.safeWithdrawalRatePct ?? 4,
      body.annualRetirementSpending !== undefined
        ? body.annualRetirementSpending
        : (existing.annualRetirementSpending ?? null),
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
    const { workspace } = resolvePlannerWorkspace(db, req);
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
