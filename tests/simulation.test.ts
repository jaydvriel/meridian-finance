import { describe, expect, it } from 'vitest';
import {
  DeterministicCompoundStrategy,
  compareDebtVsInvest,
  runSimulation,
  scenarioToSimulationInputs,
  type SimulationInputs,
  type SimulationResult,
  type SimulationStrategy,
} from '@shared/index';
import type { PlanningScenario } from '@shared/types/finance';

function makeInputs(overrides: Partial<SimulationInputs> = {}): SimulationInputs {
  return {
    currentCashCad: 20000,
    currentInvestedCad: 100000,
    currentDebtCad: 0,
    debtAprPct: 0,
    monthlyDebtPayment: 0,
    extraDebtPayment: 0,
    monthlyIncome: 5000,
    monthlyExpenses: 3500,
    monthlyContribution: 1000,
    extraMonthlySavings: 0,
    expectedReturnPct: 7,
    inflationPct: 2,
    horizonYears: 10,
    safeWithdrawalRatePct: 4,
    startDate: '2026-12-11',
    ...overrides,
  };
}

describe('Simulation Engine', () => {
  it('implements SimulationStrategy cleanly and supports custom strategies (e.g. Monte Carlo)', () => {
    const strategy = new DeterministicCompoundStrategy();
    expect(strategy.id).toBe('deterministic');

    const inputs = makeInputs({ horizonYears: 5 });
    const result = runSimulation(inputs, strategy);
    expect(result.strategyId).toBe('deterministic');
    expect(result.points).toHaveLength(61); // month 0 .. 60

    // Custom future Monte Carlo strategy compliance check
    const mockMonteCarlo: SimulationStrategy = {
      id: 'monte-carlo',
      run(simInputs: SimulationInputs): SimulationResult {
        const base = strategy.run(simInputs);
        return {
          ...base,
          strategyId: 'monte-carlo',
          points: base.points.map((p) => ({
            ...p,
            p10NetWorthCad: Math.round(p.netWorthCad * 0.8 * 100) / 100,
            p90NetWorthCad: Math.round(p.netWorthCad * 1.25 * 100) / 100,
          })),
        };
      },
    };

    const mcResult = runSimulation(inputs, mockMonteCarlo);
    expect(mcResult.strategyId).toBe('monte-carlo');
    expect(mcResult.points[60].p10NetWorthCad).toBeLessThan(mcResult.points[60].netWorthCad);
    expect(mcResult.points[60].p90NetWorthCad).toBeGreaterThan(mcResult.points[60].netWorthCad);
  });

  it('compounds investments accurately and preserves accounting invariants across every month', () => {
    const inputs = makeInputs({
      currentCashCad: 10000,
      currentInvestedCad: 100000,
      currentDebtCad: 0,
      monthlyIncome: 0,
      monthlyExpenses: 0,
      monthlyContribution: 0,
      expectedReturnPct: 7,
      inflationPct: 2,
      horizonYears: 10,
    });

    const result = runSimulation(inputs);

    // Month 0 exact baseline
    expect(result.points[0].netWorthCad).toBe(110000);
    expect(result.points[0].realNetWorthCad).toBe(110000);
    expect(result.points[0].cumulativeContributionsCad).toBe(100000);
    expect(result.points[0].investmentGrowthCad).toBe(0);

    // Year 1 exact 7% annual growth
    expect(result.points[12].investedCad).toBeCloseTo(107000, 1);

    // Year 10 exact 1.07^10 growth
    const expectedYear10Invested = 100000 * Math.pow(1.07, 10);
    expect(result.finalInvestedCad).toBeCloseTo(expectedYear10Invested, 1);
    expect(result.finalNetWorthCad).toBeCloseTo(10000 + expectedYear10Invested, 1);

    // Inflation discounting check: real = nominal / (1.02^10)
    const expectedRealYear10 = (10000 + expectedYear10Invested) / Math.pow(1.02, 10);
    expect(result.finalRealNetWorthCad).toBeCloseTo(expectedRealYear10, 1);
    expect(result.finalRealNetWorthCad).toBeLessThan(result.finalNetWorthCad);

    // Invariants at every month
    for (const p of result.points) {
      expect(p.investedCad).toBeCloseTo(p.cumulativeContributionsCad + p.investmentGrowthCad, 2);
      expect(p.netWorthCad).toBeCloseTo(p.cashCad + p.investedCad - p.debtCad, 2);
    }

    // Zero inflation keeps real == nominal
    const zeroInf = runSimulation(makeInputs({ ...inputs, inflationPct: 0 }));
    expect(zeroInf.finalRealNetWorthCad).toBe(zeroInf.finalNetWorthCad);
  });

  it('amortizes debt and rolls freed debt payment into investments once debt hits $0', () => {
    // Compare scenario with debt that gets paid off early vs identical scenario without rollover expectation
    const withDebt = makeInputs({
      currentCashCad: 0,
      currentInvestedCad: 0,
      currentDebtCad: 5000,
      debtAprPct: 6, // 0.5% / mo
      monthlyDebtPayment: 500,
      extraDebtPayment: 500, // 1000/mo total -> pays off 5k in ~6 months!
      monthlyIncome: 0,
      monthlyExpenses: 0,
      monthlyContribution: 500,
      extraMonthlySavings: 0,
      expectedReturnPct: 0, // Zero return so contributions are exact arithmetic!
      inflationPct: 0,
      horizonYears: 1, // 12 months
    });

    const result = runSimulation(withDebt);
    expect(result.debtFreeMonth).toBe(6);
    expect(result.finalDebtCad).toBe(0);

    // Total budget spent across 12 months = 12 * (500 base contrib + 1000 debt budget) = 18,000.
    // Total debt repaid = 5000 + interest. Remainder went straight into investedCad!
    const totalOutflow = 12 * (500 + 1000);
    expect(result.finalInvestedCad + 5000 + result.totalDebtInterestPaidCad).toBeCloseTo(totalOutflow, 1);
    // Specifically, months 7..12 contributed 1500/mo = 9000 + month 6 rollover + months 1..6 base 3000
    expect(result.finalInvestedCad).toBeGreaterThan(12000);

    // Debt-Free milestone reached at month 6
    const debtMilestone = result.milestones.find((m) => m.id === 'debt-free')!;
    expect(debtMilestone.reached).toBe(true);
    expect(debtMilestone.month).toBe(6);

    // If currentDebtCad is 0 initially, leftover monthlyDebtPayment must NOT create phantom investment contributions
    const zeroDebt = makeInputs({
      currentCashCad: 0,
      currentInvestedCad: 0,
      currentDebtCad: 0,
      monthlyDebtPayment: 500,
      monthlyIncome: 0,
      monthlyExpenses: 0,
      monthlyContribution: 1000,
      expectedReturnPct: 0,
      horizonYears: 1,
    });
    const zeroDebtRes = runSimulation(zeroDebt);
    expect(zeroDebtRes.debtFreeMonth).toBe(0);
    expect(zeroDebtRes.finalInvestedCad).toBe(12000);

    // Unpayable debt (payment < monthly interest) never marks debtFreeMonth
    const unpayable = runSimulation(
      makeInputs({
        currentDebtCad: 50000,
        debtAprPct: 24, // $1000/mo interest
        monthlyDebtPayment: 200,
        horizonYears: 2,
      }),
    );
    expect(unpayable.debtFreeMonth).toBeNull();
    expect(unpayable.milestones.find((m) => m.id === 'debt-free')?.reached).toBe(false);
  });

  it('tracks net worth milestones ($100k..$1M) and FIRE target (25x annual expenses / SWR)', () => {
    const inputs = makeInputs({
      currentCashCad: 20000,
      currentInvestedCad: 120000,
      currentDebtCad: 0,
      monthlyIncome: 5000,
      monthlyExpenses: 3000, // 36,000/yr => FIRE target at 4% SWR = 900,000
      monthlyContribution: 2000,
      expectedReturnPct: 8,
      inflationPct: 2,
      horizonYears: 25,
    });

    const result = runSimulation(inputs);
    expect(result.fireTargetCad).toBe(900000);

    const m100k = result.milestones.find((m) => m.id === 'nw-100k')!;
    const m250k = result.milestones.find((m) => m.id === 'nw-250k')!;
    const m500k = result.milestones.find((m) => m.id === 'nw-500k')!;
    const m1m = result.milestones.find((m) => m.id === 'nw-1m')!;
    const mFire = result.milestones.find((m) => m.id === 'fire')!;

    expect(m100k.reached).toBe(true);
    expect(m100k.month).toBe(0); // Already > $100k at start

    expect(m250k.reached).toBe(true);
    expect(m500k.reached).toBe(true);
    expect(m1m.reached).toBe(true);
    expect(mFire.reached).toBe(true);
    expect(m250k.month!).toBeLessThan(m500k.month!);
    expect(m500k.month!).toBeLessThan(mFire.month!);
    expect(mFire.month!).toBeLessThan(m1m.month!);

    // Custom SWR 3.5%
    const conservativeFire = runSimulation(
      makeInputs({ ...inputs, safeWithdrawalRatePct: 3.5 }),
    );
    expect(conservativeFire.fireTargetCad).toBeCloseTo(36000 / 0.035, 2);
  });

  it('compareDebtVsInvest produces 5/10/20-year comparisons favoring pay_debt on high APR and invest on low APR', () => {
    // High APR credit card (20.99%) vs 7% return -> pay_debt wins decisively
    const highAprInputs = makeInputs({
      currentCashCad: 5000,
      currentInvestedCad: 20000,
      currentDebtCad: 12000,
      debtAprPct: 20.99,
      monthlyDebtPayment: 300,
      expectedReturnPct: 7,
      horizonYears: 20,
    });
    const highCmp = compareDebtVsInvest(highAprInputs, 400);
    expect(highCmp.horizons.map((h) => h.years)).toEqual([5, 10, 20]);
    expect(highCmp.recommendedStrategy).toBe('pay_debt');
    expect(highCmp.interestSavedCad).toBeGreaterThan(2000);
    expect(highCmp.payDebtFreeMonth!).toBeLessThan(highCmp.investDebtFreeMonth!);
    expect(highCmp.horizons[2].winner).toBe('pay_debt');
    expect(highCmp.horizons[2].differenceCad).toBeGreaterThan(0);

    // Low APR loan (2.5%) vs 8.5% return -> invest wins over 10 & 20 years
    const lowAprInputs = makeInputs({
      currentCashCad: 5000,
      currentInvestedCad: 20000,
      currentDebtCad: 25000,
      debtAprPct: 2.5,
      monthlyDebtPayment: 400,
      expectedReturnPct: 8.5,
      horizonYears: 20,
    });
    const lowCmp = compareDebtVsInvest(lowAprInputs, 400);
    expect(lowCmp.recommendedStrategy).toBe('invest');
    expect(lowCmp.horizons[2].winner).toBe('invest');
    expect(lowCmp.horizons[2].differenceCad).toBeLessThan(0);

    // Zero debt -> tie
    const noDebtCmp = compareDebtVsInvest(makeInputs({ currentDebtCad: 0 }), 300);
    expect(noDebtCmp.recommendedStrategy).toBe('tie');
    expect(noDebtCmp.interestSavedCad).toBe(0);
  });

  it('scenarioToSimulationInputs converts PlanningScenario accurately and clamps horizons 1..40', () => {
    const scenario: PlanningScenario = {
      id: 'scen-1',
      workspace: 'demo',
      name: 'Current Path',
      description: 'Baseline',
      monthlyIncome: 4893,
      monthlyExpenses: 3450,
      monthlyContribution: 800,
      currentNetWorth: 140795.58,
      currentInvested: 122715.58,
      currentDebt: 12840,
      debtApr: 7.47,
      monthlyDebtPayment: 435,
      expectedReturnPct: 7.0,
      inflationPct: 2.1,
      horizonYears: 20,
      extraMonthlySavings: 0,
      extraDebtPayment: 0,
      tfsaAnnualContribution: 5400,
      rrspAnnualContribution: 6800,
      fhsaAnnualContribution: 4200,
      retirementAge: 60,
      currentAge: 31,
      createdAt: '2026-12-11T17:00:00.000Z',
      updatedAt: '2026-12-11T17:00:00.000Z',
    };

    const inputs = scenarioToSimulationInputs(scenario, { extraMonthlySavings: 250 });
    expect(inputs.currentCashCad).toBeCloseTo(30920, 2);
    expect(inputs.currentInvestedCad).toBe(122715.58);
    expect(inputs.currentDebtCad).toBe(12840);
    expect(inputs.debtAprPct).toBe(7.47);
    expect(inputs.extraMonthlySavings).toBe(250);

    const sim = runSimulation(inputs);
    expect(sim.points[0].netWorthCad).toBeCloseTo(140795.58, 2);
    expect(sim.points).toHaveLength(241);

    // Clamp horizonYears 0..40
    expect(runSimulation(makeInputs({ horizonYears: 0 })).points).toHaveLength(1);
    expect(runSimulation(makeInputs({ horizonYears: -5 })).points).toHaveLength(1);
    expect(runSimulation(makeInputs({ horizonYears: 99 })).points).toHaveLength(481);
  });
});
