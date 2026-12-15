import { useMemo, useState } from 'react';
import { runPostRetirementMonteCarlo } from '@shared/simulation/monteCarlo';
import type { PostRetirementInputs } from '@shared/simulation/postRetirement';
import { VOLATILITY_PRESETS } from '@shared/simulation/random';
import { InfoTooltip, MoneyText } from '../ui';

function tone(pct: number): string {
  if (pct >= 85) return 'text-positive';
  if (pct >= 70) return 'text-warning';
  return 'text-negative';
}

export function RetirementRiskCard({ inputs }: { inputs: PostRetirementInputs }) {
  const [volatility, setVolatility] = useState<number>(VOLATILITY_PRESETS.balanced);

  const { base, crash } = useMemo(
    () => ({
      base: runPostRetirementMonteCarlo(inputs, { volatilityPct: volatility }),
      crash: runPostRetirementMonteCarlo(inputs, {
        volatilityPct: volatility,
        stress: 'early_crash',
      }),
    }),
    [inputs, volatility],
  );

  return (
    <section className="card" aria-label="Retirement risk analysis">
      <div className="card-header row-between row-wrap">
        <div>
          <h2 className="card-title">Risk Analysis (Monte Carlo)</h2>
          <p className="card-subtitle title-with-info">
            <span>
              {base.runs.toLocaleString()} simulated market paths, seeded for reproducibility.
            </span>
            <InfoTooltip
              ariaLabel="About Monte Carlo risk analysis"
              title="Monte Carlo Simulation"
              description="Runs 1,000 random year-by-year market return sequences around your expected return using the selected volatility. Because it uses a fixed seed, identical inputs always produce the same percentages."
              items={[
                {
                  label: 'Conservative 8% / Balanced 12% / Aggressive 16%',
                  description: 'Annual return swing (standard deviation). Higher volatility means bigger ups and downs.',
                },
                {
                  label: 'P10 / P50 / P90',
                  description: '10th percentile (bad luck), median (typical), and 90th percentile (good luck) outcomes.',
                },
              ]}
              align="left"
            />
          </p>
        </div>
        <div className="risk-vol-presets" role="group" aria-label="Return volatility">
          {(
            [
              ['Conservative', VOLATILITY_PRESETS.conservative],
              ['Balanced', VOLATILITY_PRESETS.balanced],
              ['Aggressive', VOLATILITY_PRESETS.aggressive],
            ] as const
          ).map(([label, v]) => (
            <button
              key={label}
              type="button"
              className={`btn btn-sm ${volatility === v ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setVolatility(v)}
            >
              {label} {v}%
            </button>
          ))}
        </div>
      </div>
      <div className="card-body risk-grid">
        <div className="risk-stat">
          <span className="micro-label title-with-info">
            <span>Plan success probability</span>
            <InfoTooltip
              ariaLabel="About plan success probability"
              title="Plan Success Probability"
              description={`Share of the ${base.runs.toLocaleString()} simulated market paths where your portfolio still has money left at age ${inputs.planUntilAge}. Higher is safer (85%+ is generally strong).`}
              align="left"
            />
          </span>
          <span className={`risk-stat-value tabular-nums ${tone(base.successProbabilityPct)}`}>
            {base.successProbabilityPct.toFixed(1)}%
          </span>
          <span className="text-muted">
            Lasts to age {inputs.planUntilAge} (volatility {volatility}%)
          </span>
        </div>
        <div className="risk-stat">
          <span className="micro-label title-with-info">
            <span>Early market crash (−30% × 3 yrs)</span>
            <InfoTooltip
              ariaLabel="About early market crash stress test"
              title="Sequence-of-Returns Stress Test"
              description="Tests what happens if markets drop 30% in total during the first 3 years of retirement while you are withdrawing spending money."
              align="center"
            />
          </span>
          <span className={`risk-stat-value tabular-nums ${tone(crash.successProbabilityPct)}`}>
            {crash.successProbabilityPct.toFixed(1)}%
          </span>
          <span className="text-muted">
            {(base.successProbabilityPct - crash.successProbabilityPct).toFixed(1)} pts lower than
            baseline
          </span>
        </div>
        <div className="risk-stat">
          <span className="micro-label title-with-info">
            <span>If it runs out, typical age</span>
            <InfoTooltip
              ariaLabel="About typical depletion age"
              title="Typical Depletion Age"
              description="Among only the failed runs where money runs out before your plan-until age, this shows the median (typical) age it hits $0, plus the worst 10% (P10) age."
              align="center"
            />
          </span>
          <span className="risk-stat-value tabular-nums">
            {base.depletionAgeP50 !== null ? base.depletionAgeP50 : '—'}
          </span>
          <span className="text-muted">
            {base.depletionAgeP10 !== null
              ? `Worst 10%: age ${base.depletionAgeP10}`
              : 'No simulated depletions'}
          </span>
        </div>
        <div className="risk-stat">
          <span className="micro-label title-with-info">
            <span>Ending balance (today&apos;s CAD)</span>
            <InfoTooltip
              ariaLabel="About ending balance"
              title="Ending Balance at Plan End"
              description={`The median portfolio balance left at age ${inputs.planUntilAge}, adjusted for inflation so it reflects today's buying power. P10 is a poor market path; P90 is a strong one.`}
              align="right"
            />
          </span>
          <span className="risk-stat-value tabular-nums">
            <MoneyText amount={base.endingRealP50} currency="CAD" compact />
          </span>
          <span className="text-muted">
            P10 <MoneyText amount={base.endingRealP10} currency="CAD" compact /> · P90{' '}
            <MoneyText amount={base.endingRealP90} currency="CAD" compact />
          </span>
        </div>
      </div>
    </section>
  );
}
