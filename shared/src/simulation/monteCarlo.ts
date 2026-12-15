import {
  DeterministicCompoundStrategy,
  normalizeInputs,
  type SimulationInputs,
  type SimulationResult,
  type SimulationStrategy,
} from './engine';
import {
  createNormalSampler,
  createRng,
  percentile,
  sampleReturns,
} from './random';
import {
  runPostRetirementSimulation,
  type PostRetirementInputs,
} from './postRetirement';

export interface MonteCarloOptions {
  volatilityPct?: number;
  runs?: number;
  seed?: number;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export class MonteCarloStrategy implements SimulationStrategy {
  readonly id = 'monte-carlo' as const;
  private readonly options: MonteCarloOptions;

  constructor(options: MonteCarloOptions = {}) {
    this.options = options;
  }

  run(rawInputs: SimulationInputs): SimulationResult {
    const inputs = normalizeInputs(rawInputs);
    const volatility = this.options.volatilityPct ?? inputs.volatilityPct ?? 12;
    const runs = Math.max(1, Math.round(this.options.runs ?? 1000));
    const seed = this.options.seed ?? 12345;
    const months = inputs.horizonYears * 12;
    const det = new DeterministicCompoundStrategy();
    const baseline = det.run(inputs);

    const normal = createNormalSampler(createRng(seed));
    const perMonth: Float64Array[] = [];
    for (let m = 0; m <= months; m += 1) perMonth.push(new Float64Array(runs));

    for (let r = 0; r < runs; r += 1) {
      const rates = sampleReturns(months, inputs.expectedReturnPct, volatility, 12, normal);
      const path = det.run(inputs, rates);
      for (let m = 0; m <= months; m += 1) perMonth[m][r] = path.points[m].netWorthCad;
    }

    const points = baseline.points.map((pt, m) => {
      const sorted = perMonth[m].slice().sort();
      return {
        ...pt,
        p10NetWorthCad: round2(percentile(sorted, 10)),
        p50NetWorthCad: round2(percentile(sorted, 50)),
        p90NetWorthCad: round2(percentile(sorted, 90)),
      };
    });

    return { ...baseline, strategyId: this.id, inputs: { ...inputs, volatilityPct: volatility }, points };
  }
}

export type PostRetirementStress = 'none' | 'early_crash';

export interface PostRetirementMonteCarloResult {
  runs: number;
  volatilityPct: number;
  successProbabilityPct: number;
  /** Ages at which the portfolio hits zero, for runs that depleted (null if none). */
  depletionAgeP10: number | null;
  depletionAgeP50: number | null;
  depletionAgeP90: number | null;
  endingRealP10: number;
  endingRealP50: number;
  endingRealP90: number;
}

export function runPostRetirementMonteCarlo(
  inputs: PostRetirementInputs,
  options: MonteCarloOptions & { stress?: PostRetirementStress } = {},
): PostRetirementMonteCarloResult {
  const volatility = options.volatilityPct ?? 12;
  const runs = Math.max(1, Math.round(options.runs ?? 1000));
  const normal = createNormalSampler(createRng(options.seed ?? 12345));
  const years = Math.max(1, Math.round(inputs.planUntilAge) - Math.round(inputs.retirementAge)) + 1;

  let successes = 0;
  const depletionAges: number[] = [];
  const endings: number[] = [];

  for (let r = 0; r < runs; r += 1) {
    const returns = sampleReturns(years, inputs.expectedReturnPct, volatility, 1, normal);
    if (options.stress === 'early_crash') {
      for (let y = 1; y <= 3 && y < years; y += 1) returns[y] = -0.3;
    }
    const res = runPostRetirementSimulation(inputs, { investReturnByYear: returns });
    if (res.depletedAge === null) successes += 1;
    else depletionAges.push(res.depletedAge);
    endings.push(res.endingTotalReal);
  }

  depletionAges.sort((a, b) => a - b);
  endings.sort((a, b) => a - b);
  const dep = (p: number) => (depletionAges.length ? percentile(depletionAges, p) : null);

  return {
    runs,
    volatilityPct: volatility,
    successProbabilityPct: round2((successes / runs) * 100),
    depletionAgeP10: dep(10),
    depletionAgeP50: dep(50),
    depletionAgeP90: dep(90),
    endingRealP10: round2(percentile(endings, 10)),
    endingRealP50: round2(percentile(endings, 50)),
    endingRealP90: round2(percentile(endings, 90)),
  };
}
