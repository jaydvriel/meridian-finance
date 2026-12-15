import { useMemo, useState } from 'react';
import { runPostRetirementMonteCarlo } from '@shared/simulation/monteCarlo';
import type { PostRetirementInputs } from '@shared/simulation/postRetirement';
import { VOLATILITY_PRESETS } from '@shared/simulation/random';
import { MoneyText } from '../ui';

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
          <p className="card-subtitle">
            {base.runs.toLocaleString()} simulated market paths, seeded for reproducibility.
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
          <span className="micro-label">Plan success probability</span>
          <span className={`risk-stat-value tabular-nums ${tone(base.successProbabilityPct)}`}>
            {base.successProbabilityPct.toFixed(1)}%
          </span>
          <span className="text-muted">
            Lasts to age {inputs.planUntilAge} (volatility {volatility}%)
          </span>
        </div>
        <div className="risk-stat">
          <span className="micro-label">Early market crash (−30% × 3 yrs)</span>
          <span className={`risk-stat-value tabular-nums ${tone(crash.successProbabilityPct)}`}>
            {crash.successProbabilityPct.toFixed(1)}%
          </span>
          <span className="text-muted">
            {(base.successProbabilityPct - crash.successProbabilityPct).toFixed(1)} pts lower than
            baseline
          </span>
        </div>
        <div className="risk-stat">
          <span className="micro-label">If it runs out, typical age</span>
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
          <span className="micro-label">Ending balance (today&apos;s CAD)</span>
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
