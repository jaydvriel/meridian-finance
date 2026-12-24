import type { PlanningScenario } from '../types/finance';

export interface SimulationInputs {
  currentCashCad: number;
  currentInvestedCad: number;
  currentDebtCad: number;
  debtAprPct: number;
  monthlyDebtPayment: number;
  extraDebtPayment: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  monthlyContribution: number;
  extraMonthlySavings: number;
  expectedReturnPct: number;
  inflationPct: number;
  horizonYears: number;
  safeWithdrawalRatePct?: number;
  /** Annual return volatility (stdev, %) used by Monte Carlo. */
  volatilityPct?: number;
  startDate?: string;
  tfsaAnnualContribution?: number;
  rrspAnnualContribution?: number;
  fhsaAnnualContribution?: number;
  currentAge?: number | null;
  retirementAge?: number | null;
}

export interface ProjectionPoint {
  month: number;
  year: number;
  date: string;
  cashCad: number;
  investedCad: number;
  debtCad: number;
  netWorthCad: number;
  realNetWorthCad: number;
  cumulativeContributionsCad: number;
  investmentGrowthCad: number;
  p10NetWorthCad?: number;
  p50NetWorthCad?: number;
  p90NetWorthCad?: number;
}

export interface MilestoneEstimate {
  id: string;
  label: string;
  targetValueCad: number;
  reached: boolean;
  month: number | null;
  year: number | null;
  date: string | null;
}

export interface DebtVsInvestHorizonSnapshot {
  years: 5 | 10 | 20;
  payDebtNetWorthCad: number;
  investNetWorthCad: number;
  differenceCad: number;
  winner: 'pay_debt' | 'invest' | 'tie';
}

export interface DebtVsInvestComparison {
  extraMonthlyCad: number;
  debtAprPct: number;
  expectedReturnPct: number;
  payDebtResult: SimulationResult;
  investResult: SimulationResult;
  payDebtFreeMonth: number | null;
  investDebtFreeMonth: number | null;
  payDebtTotalInterestCad: number;
  investTotalInterestCad: number;
  interestSavedCad: number;
  horizons: DebtVsInvestHorizonSnapshot[];
  recommendedStrategy: 'pay_debt' | 'invest' | 'tie';
  summary: string;
}

export interface SimulationResult {
  strategyId: 'deterministic' | 'monte-carlo';
  inputs: SimulationInputs;
  points: ProjectionPoint[];
  milestones: MilestoneEstimate[];
  debtFreeMonth: number | null;
  finalNetWorthCad: number;
  finalRealNetWorthCad: number;
  finalInvestedCad: number;
  finalDebtCad: number;
  totalContributionsCad: number;
  totalInvestmentGrowthCad: number;
  totalDebtInterestPaidCad: number;
  fireTargetCad: number;
  fireReachedMonth: number | null;
}

export interface SimulationStrategy {
  readonly id: 'deterministic' | 'monte-carlo';
  run(inputs: SimulationInputs): SimulationResult;
}

function round2(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function addMonthsToDate(startIso: string, monthsToAdd: number): string {
  const [yStr, mStr, dStr] = startIso.split('-');
  const year = Number(yStr) || 2026;
  const month = Number(mStr) || 12;
  const day = Number(dStr) || 1;

  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthZero = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDay);

  return `${targetYear}-${String(targetMonthZero + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

function clampHorizonYears(years: number): number {
  if (!Number.isFinite(years)) {
    return 20;
  }
  return Math.min(40, Math.max(0, Math.round(years)));
}

export function normalizeInputs(inputs: SimulationInputs): SimulationInputs {
  return {
    ...inputs,
    currentCashCad: Number.isFinite(inputs.currentCashCad) ? inputs.currentCashCad : 0,
    currentInvestedCad: Math.max(
      0,
      Number.isFinite(inputs.currentInvestedCad) ? inputs.currentInvestedCad : 0,
    ),
    currentDebtCad: Math.max(0, Number.isFinite(inputs.currentDebtCad) ? inputs.currentDebtCad : 0),
    debtAprPct: Math.max(0, Number.isFinite(inputs.debtAprPct) ? inputs.debtAprPct : 0),
    monthlyDebtPayment: Math.max(
      0,
      Number.isFinite(inputs.monthlyDebtPayment) ? inputs.monthlyDebtPayment : 0,
    ),
    extraDebtPayment: Math.max(
      0,
      Number.isFinite(inputs.extraDebtPayment) ? inputs.extraDebtPayment : 0,
    ),
    monthlyIncome: Math.max(0, Number.isFinite(inputs.monthlyIncome) ? inputs.monthlyIncome : 0),
    monthlyExpenses: Math.max(
      0,
      Number.isFinite(inputs.monthlyExpenses) ? inputs.monthlyExpenses : 0,
    ),
    monthlyContribution: Math.max(
      0,
      Number.isFinite(inputs.monthlyContribution) ? inputs.monthlyContribution : 0,
    ),
    extraMonthlySavings: Math.max(
      0,
      Number.isFinite(inputs.extraMonthlySavings) ? inputs.extraMonthlySavings : 0,
    ),
    expectedReturnPct: Math.max(
      -99,
      Number.isFinite(inputs.expectedReturnPct) ? inputs.expectedReturnPct : 0,
    ),
    inflationPct: Math.max(-50, Number.isFinite(inputs.inflationPct) ? inputs.inflationPct : 0),
    horizonYears: clampHorizonYears(inputs.horizonYears),
    safeWithdrawalRatePct:
      inputs.safeWithdrawalRatePct !== undefined &&
      Number.isFinite(inputs.safeWithdrawalRatePct) &&
      inputs.safeWithdrawalRatePct > 0
        ? inputs.safeWithdrawalRatePct
        : 4.0,
    startDate: inputs.startDate ?? todayIsoDate(),
  };
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class DeterministicCompoundStrategy implements SimulationStrategy {
  readonly id = 'deterministic' as const;

  run(rawInputs: SimulationInputs, monthlyReturnRates?: ArrayLike<number>): SimulationResult {
    const inputs = normalizeInputs(rawInputs);
    const totalMonths = inputs.horizonYears * 12;
    const startDate = inputs.startDate ?? todayIsoDate();

    const monthlyReturnRate = Math.pow(1 + inputs.expectedReturnPct / 100, 1 / 12) - 1;
    const annualInflationRate = inputs.inflationPct / 100;
    const monthlyDebtRate = inputs.debtAprPct / 100 / 12;

    let cash = inputs.currentCashCad;
    let invested = inputs.currentInvestedCad;
    let debt = inputs.currentDebtCad;
    let cumulativeContributions = inputs.currentInvestedCad;
    let totalDebtInterestPaid = 0;

    const startedWithDebt = debt > 0;
    const baseContribution = inputs.monthlyContribution + inputs.extraMonthlySavings;
    const plannedDebtPayment = inputs.monthlyDebtPayment + inputs.extraDebtPayment;
    const trackCashSurplus = inputs.monthlyIncome > 0 || inputs.monthlyExpenses > 0;

    let debtFreeMonth: number | null = debt <= 0 ? 0 : null;

    const points: ProjectionPoint[] = [];

    const pushPoint = (month: number) => {
      const inflationFactor = Math.pow(1 + annualInflationRate, month / 12);
      const netWorth = cash + invested - debt;
      const realNetWorth = inflationFactor > 0 ? netWorth / inflationFactor : netWorth;

      const investedCad = round2(invested);
      const cumulativeContributionsCad = round2(cumulativeContributions);
      const investmentGrowthCad = round2(investedCad - cumulativeContributionsCad);

      points.push({
        month,
        year: round2(month / 12),
        date: addMonthsToDate(startDate, month),
        cashCad: round2(cash),
        investedCad,
        debtCad: round2(debt),
        netWorthCad: round2(netWorth),
        realNetWorthCad: round2(realNetWorth),
        cumulativeContributionsCad,
        investmentGrowthCad,
      });
    };

    pushPoint(0);

    for (let month = 1; month <= totalMonths; month += 1) {
      let rolledOverDebtPayment = 0;
      let contributionThisMonth = 0;

      if (trackCashSurplus) {
        let availableCash = Math.max(0, cash + inputs.monthlyIncome - inputs.monthlyExpenses);

        if (startedWithDebt) {
          if (debt > 0) {
            const interest = debt * monthlyDebtRate;
            totalDebtInterestPaid += interest;
            const balanceWithInterest = debt + interest;
            const desiredPayment = Math.min(balanceWithInterest, plannedDebtPayment);
            const actualPayment = Math.min(desiredPayment, availableCash);
            availableCash -= actualPayment;
            debt = balanceWithInterest - actualPayment;
            if (debt < 1e-6) {
              debt = 0;
            }
            if (debt === 0 && debtFreeMonth === null) {
              debtFreeMonth = month;
            }
            rolledOverDebtPayment = Math.max(0, plannedDebtPayment - desiredPayment);
          } else {
            rolledOverDebtPayment = plannedDebtPayment;
          }
        }

        const desiredContribution = baseContribution + rolledOverDebtPayment;
        contributionThisMonth = Math.min(desiredContribution, availableCash);
        cash = Math.max(0, availableCash - contributionThisMonth);
      } else {
        if (startedWithDebt) {
          if (debt > 0) {
            const interest = debt * monthlyDebtRate;
            totalDebtInterestPaid += interest;
            const balanceWithInterest = debt + interest;
            const actualPayment = Math.min(balanceWithInterest, plannedDebtPayment);
            debt = balanceWithInterest - actualPayment;
            if (debt < 1e-6) {
              debt = 0;
            }
            if (debt === 0 && debtFreeMonth === null) {
              debtFreeMonth = month;
            }
            rolledOverDebtPayment = Math.max(0, plannedDebtPayment - actualPayment);
          } else {
            rolledOverDebtPayment = plannedDebtPayment;
          }
        }

        contributionThisMonth = baseContribution + rolledOverDebtPayment;
      }

      const rateThisMonth = monthlyReturnRates ? monthlyReturnRates[month - 1] : monthlyReturnRate;
      invested = Math.max(0, invested * (1 + rateThisMonth)) + contributionThisMonth;
      cumulativeContributions += contributionThisMonth;

      pushPoint(month);
    }

    const swr = inputs.safeWithdrawalRatePct ?? 4.0;
    const annualExpenses = inputs.monthlyExpenses * 12;
    const fireTargetCad = annualExpenses > 0 ? round2(annualExpenses / (swr / 100)) : 0;

    const netWorthTargets: Array<{ id: string; label: string; target: number }> = [
      { id: 'nw-100k', label: '$100k Net Worth', target: 100_000 },
      { id: 'nw-250k', label: '$250k Net Worth', target: 250_000 },
      { id: 'nw-500k', label: '$500k Net Worth', target: 500_000 },
      { id: 'nw-1m', label: '$1M Net Worth', target: 1_000_000 },
    ];

    const milestones: MilestoneEstimate[] = netWorthTargets.map((m) => {
      const hit = points.find((p) => p.netWorthCad >= m.target);
      return {
        id: m.id,
        label: m.label,
        targetValueCad: m.target,
        reached: Boolean(hit),
        month: hit ? hit.month : null,
        year: hit ? hit.year : null,
        date: hit ? hit.date : null,
      };
    });

    const debtFreePoint =
      debtFreeMonth !== null ? points.find((p) => p.month === debtFreeMonth) : undefined;
    milestones.push({
      id: 'debt-free',
      label: 'Debt-Free',
      targetValueCad: 0,
      reached: debtFreeMonth !== null,
      month: debtFreeMonth,
      year: debtFreePoint ? debtFreePoint.year : null,
      date: debtFreePoint ? debtFreePoint.date : null,
    });

    const firePoint =
      fireTargetCad > 0 ? points.find((p) => p.investedCad >= fireTargetCad) : undefined;
    const fireReachedMonth = firePoint ? firePoint.month : null;
    milestones.push({
      id: 'fire',
      label: 'FIRE Target',
      targetValueCad: fireTargetCad,
      reached: Boolean(firePoint),
      month: fireReachedMonth,
      year: firePoint ? firePoint.year : null,
      date: firePoint ? firePoint.date : null,
    });

    const lastPoint = points[points.length - 1];

    return {
      strategyId: this.id,
      inputs,
      points,
      milestones,
      debtFreeMonth,
      finalNetWorthCad: lastPoint.netWorthCad,
      finalRealNetWorthCad: lastPoint.realNetWorthCad,
      finalInvestedCad: lastPoint.investedCad,
      finalDebtCad: lastPoint.debtCad,
      totalContributionsCad: lastPoint.cumulativeContributionsCad,
      totalInvestmentGrowthCad: lastPoint.investmentGrowthCad,
      totalDebtInterestPaidCad: round2(totalDebtInterestPaid),
      fireTargetCad,
      fireReachedMonth,
    };
  }
}

export function runSimulation(
  inputs: SimulationInputs,
  strategy: SimulationStrategy = new DeterministicCompoundStrategy(),
): SimulationResult {
  return strategy.run(inputs);
}

export function compareDebtVsInvest(
  inputs: SimulationInputs,
  extraMonthlyAllocationCad?: number,
  strategy: SimulationStrategy = new DeterministicCompoundStrategy(),
): DebtVsInvestComparison {
  const normalized = normalizeInputs(inputs);
  const comparisonHorizon = Math.max(20, normalized.horizonYears);

  const inferredExtra = normalized.extraDebtPayment + normalized.extraMonthlySavings;
  const extraMonthlyCad =
    extraMonthlyAllocationCad !== undefined && Number.isFinite(extraMonthlyAllocationCad)
      ? Math.max(0, extraMonthlyAllocationCad)
      : inferredExtra > 0
        ? inferredExtra
        : 300;

  const hasDebt = normalized.currentDebtCad > 0;

  const payDebtInputs: SimulationInputs = {
    ...normalized,
    horizonYears: comparisonHorizon,
    extraDebtPayment: hasDebt ? extraMonthlyCad : 0,
    extraMonthlySavings: hasDebt ? 0 : extraMonthlyCad,
  };

  const investInputs: SimulationInputs = {
    ...normalized,
    horizonYears: comparisonHorizon,
    extraDebtPayment: 0,
    extraMonthlySavings: extraMonthlyCad,
  };

  const payDebtResult = strategy.run(payDebtInputs);
  const investResult = strategy.run(investInputs);

  const horizonYearsList: Array<5 | 10 | 20> = [5, 10, 20];
  const horizons: DebtVsInvestHorizonSnapshot[] = horizonYearsList.map((years) => {
    const targetMonth = years * 12;
    const payPoint =
      payDebtResult.points.find((p) => p.month === targetMonth) ??
      payDebtResult.points[payDebtResult.points.length - 1];
    const invPoint =
      investResult.points.find((p) => p.month === targetMonth) ??
      investResult.points[investResult.points.length - 1];

    const differenceCad = round2(payPoint.netWorthCad - invPoint.netWorthCad);
    const winner: 'pay_debt' | 'invest' | 'tie' =
      differenceCad > 1 ? 'pay_debt' : differenceCad < -1 ? 'invest' : 'tie';

    return {
      years,
      payDebtNetWorthCad: payPoint.netWorthCad,
      investNetWorthCad: invPoint.netWorthCad,
      differenceCad,
      winner,
    };
  });

  const interestSavedCad = round2(
    investResult.totalDebtInterestPaidCad - payDebtResult.totalDebtInterestPaidCad,
  );
  const twentyYear = horizons[horizons.length - 1];
  const recommendedStrategy = twentyYear.winner;

  let summary = '';
  if (normalized.currentDebtCad <= 0) {
    summary = 'No outstanding debt; both strategies direct the extra monthly allocation into investments.';
  } else if (recommendedStrategy === 'pay_debt') {
    summary = `Paying down ${normalized.debtAprPct.toFixed(2)}% APR debt with an extra $${round2(extraMonthlyCad).toFixed(0)}/mo saves $${interestSavedCad.toFixed(2)} in interest and yields +$${twentyYear.differenceCad.toFixed(2)} higher net worth over 20 years.`;
  } else if (recommendedStrategy === 'invest') {
    summary = `Investing the extra $${round2(extraMonthlyCad).toFixed(0)}/mo at ${normalized.expectedReturnPct.toFixed(2)}% outperforms paying ${normalized.debtAprPct.toFixed(2)}% APR debt by $${Math.abs(twentyYear.differenceCad).toFixed(2)} over 20 years.`;
  } else {
    summary = `Both strategies produce virtually identical 20-year net worth (within $1).`;
  }

  return {
    extraMonthlyCad: round2(extraMonthlyCad),
    debtAprPct: normalized.debtAprPct,
    expectedReturnPct: normalized.expectedReturnPct,
    payDebtResult,
    investResult,
    payDebtFreeMonth: payDebtResult.debtFreeMonth,
    investDebtFreeMonth: investResult.debtFreeMonth,
    payDebtTotalInterestCad: payDebtResult.totalDebtInterestPaidCad,
    investTotalInterestCad: investResult.totalDebtInterestPaidCad,
    interestSavedCad,
    horizons,
    recommendedStrategy,
    summary,
  };
}

export function scenarioToSimulationInputs(
  scenario: PlanningScenario,
  overrides?: Partial<SimulationInputs>,
): SimulationInputs {
  const currentCashCad = round2(
    scenario.currentNetWorth - scenario.currentInvested + scenario.currentDebt,
  );

  const base: SimulationInputs = {
    currentCashCad,
    currentInvestedCad: scenario.currentInvested,
    currentDebtCad: scenario.currentDebt,
    debtAprPct: scenario.debtApr,
    monthlyDebtPayment: scenario.monthlyDebtPayment,
    extraDebtPayment: scenario.extraDebtPayment,
    monthlyIncome: scenario.monthlyIncome,
    monthlyExpenses: scenario.monthlyExpenses,
    monthlyContribution: scenario.monthlyContribution,
    extraMonthlySavings: scenario.extraMonthlySavings,
    expectedReturnPct: scenario.expectedReturnPct,
    inflationPct: scenario.inflationPct,
    horizonYears: scenario.horizonYears,
    safeWithdrawalRatePct: 4.0,
    tfsaAnnualContribution: scenario.tfsaAnnualContribution,
    rrspAnnualContribution: scenario.rrspAnnualContribution,
    fhsaAnnualContribution: scenario.fhsaAnnualContribution,
    currentAge: scenario.currentAge,
    retirementAge: scenario.retirementAge,
  };

  return {
    ...base,
    ...overrides,
  };
}
