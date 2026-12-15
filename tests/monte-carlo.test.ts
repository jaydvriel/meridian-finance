import { describe, expect, it } from 'vitest';
import {
  DeterministicCompoundStrategy,
  MonteCarloStrategy,
  runPostRetirementMonteCarlo,
  type PostRetirementInputs,
  type SimulationInputs,
} from '@shared/index';

const base: SimulationInputs = {
  currentCashCad: 10000,
  currentInvestedCad: 100000,
  currentDebtCad: 0,
  debtAprPct: 0,
  monthlyDebtPayment: 0,
  extraDebtPayment: 0,
  monthlyIncome: 6000,
  monthlyExpenses: 4000,
  monthlyContribution: 1000,
  extraMonthlySavings: 0,
  expectedReturnPct: 7,
  inflationPct: 2,
  horizonYears: 20,
  startDate: '2026-01-01',
};

const retire = (over: Partial<PostRetirementInputs> = {}): PostRetirementInputs => ({
  startingBalances: { tfsa: 200000, rrsp: 300000, nonReg: 100000, cash: 20000 },
  retirementAge: 60,
  planUntilAge: 90,
  monthlySpendingCad: 3500,
  slowGoAge: 75,
  slowGoPct: 85,
  noGoAge: 85,
  noGoPct: 70,
  noGoHealthcareMonthly: 0,
  qppMonthly: 1000,
  qppStartAge: 65,
  oasMonthly: 700,
  oasStartAge: 65,
  pensionMonthly: 0,
  pensionStartAge: 65,
  expectedReturnPct: 6,
  cashReturnPct: 2,
  inflationPct: 2,
  withdrawalOrder: 'balanced',
  taxMode: 'custom_flat',
  customTaxRatePct: 20,
  nonRegInclusionPct: 50,
  startCalendarYear: 2026,
  ...over,
});

describe('MonteCarloStrategy', () => {
  it('is reproducible with the same seed', () => {
    const a = new MonteCarloStrategy({ runs: 200, seed: 7 }).run(base);
    const b = new MonteCarloStrategy({ runs: 200, seed: 7 }).run(base);
    expect(a.points.at(-1)?.p10NetWorthCad).toBe(b.points.at(-1)?.p10NetWorthCad);
  });

  it('matches deterministic at zero volatility', () => {
    const det = new DeterministicCompoundStrategy().run(base);
    const mc = new MonteCarloStrategy({ runs: 20, volatilityPct: 0 }).run(base);
    const last = mc.points.at(-1)!;
    expect(last.p50NetWorthCad).toBeCloseTo(det.finalNetWorthCad, 1);
    expect(last.p10NetWorthCad).toBeCloseTo(det.finalNetWorthCad, 1);
  });

  it('orders bands and widens with volatility', () => {
    const lo = new MonteCarloStrategy({ runs: 300, volatilityPct: 8 }).run(base).points.at(-1)!;
    const hi = new MonteCarloStrategy({ runs: 300, volatilityPct: 16 }).run(base).points.at(-1)!;
    expect(hi.p10NetWorthCad!).toBeLessThanOrEqual(hi.p50NetWorthCad!);
    expect(hi.p50NetWorthCad!).toBeLessThanOrEqual(hi.p90NetWorthCad!);
    expect(hi.p90NetWorthCad! - hi.p10NetWorthCad!).toBeGreaterThan(
      lo.p90NetWorthCad! - lo.p10NetWorthCad!,
    );
  });
});

describe('runPostRetirementMonteCarlo', () => {
  it('is ~100% for an over-funded plan and ~0% for an under-funded one', () => {
    const rich = runPostRetirementMonteCarlo(
      retire({ startingBalances: { tfsa: 2e6, rrsp: 2e6, nonReg: 1e6, cash: 1e5 } }),
      { runs: 200 },
    );
    const poor = runPostRetirementMonteCarlo(
      retire({ startingBalances: { tfsa: 20000, rrsp: 20000, nonReg: 0, cash: 0 } }),
      { runs: 200 },
    );
    expect(rich.successProbabilityPct).toBeGreaterThanOrEqual(99);
    expect(poor.successProbabilityPct).toBeLessThanOrEqual(5);
  });

  it('early crash success is not higher than baseline', () => {
    const inp = retire();
    const baseRes = runPostRetirementMonteCarlo(inp, { runs: 300 });
    const crash = runPostRetirementMonteCarlo(inp, { runs: 300, stress: 'early_crash' });
    expect(crash.successProbabilityPct).toBeLessThanOrEqual(baseRes.successProbabilityPct);
  });
});
