import { useState } from 'react';
import type { BudgetSixMonthTrendPoint } from '@shared/types/api';
import { MoneyText } from '../ui';
import { formatCompactCurrency } from '../../utils/format';

export interface BudgetSixMonthChartProps {
  data: BudgetSixMonthTrendPoint[];
  activeMonth?: string;
  onSelectMonth?: (month: string) => void;
  id?: string;
  className?: string;
}

function getShortMonthLabel(label: string): string {
  const first = label.trim().split(/\s+/)[0];
  return first || label;
}

export function BudgetSixMonthChart({
  data,
  activeMonth,
  onSelectMonth,
  id,
  className = '',
}: BudgetSixMonthChartProps) {
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);

  if (!data || data.length === 0) return null;

  const isInteractive = Boolean(onSelectMonth);
  const selectedPoint =
    (activeMonth ? data.find((pt) => pt.month === activeMonth) : undefined) ??
    data[data.length - 1];
  const selectedDelta = selectedPoint ? selectedPoint.spentCad - selectedPoint.budgetedCad : 0;
  const selectedOver = Boolean(selectedPoint && selectedPoint.budgetedCad > 0 && selectedDelta > 0);
  const selectedNoLimit = Boolean(selectedPoint && selectedPoint.budgetedCad <= 0);

  const maxVal = Math.max(
    1,
    ...data.flatMap((pt) => [pt.budgetedCad || 0, pt.spentCad || 0]),
  );

  return (
    <section
      id={id}
      className={['card', 'budget-six-month-chart', className].filter(Boolean).join(' ')}
      aria-label="6-month spending vs budget trend"
    >
      <div className="card-header">
        <div>
          <h2 className="card-title budget-trend-title-row">
            <span className="budget-trend-title-dot" aria-hidden="true" />
            <span>6-Month Trend</span>
          </h2>
          <p className="card-subtitle">
            Monthly spending vs. saved category limits
            {isInteractive ? ' · Click any bar or month to switch' : ''}
          </p>
        </div>
        {selectedPoint ? (
          <div
            key={selectedPoint.month}
            className={`budget-trend-kpi-pill${selectedOver ? ' is-over' : selectedNoLimit ? ' is-neutral' : ''}`}
            aria-live="polite"
            title={
              selectedPoint.budgetedCad > 0
                ? `${selectedPoint.label}: ${formatCompactCurrency(selectedPoint.spentCad, 'CAD')} spent of ${formatCompactCurrency(selectedPoint.budgetedCad, 'CAD')} budgeted`
                : undefined
            }
          >
            <span>{getShortMonthLabel(selectedPoint.label)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatCompactCurrency(selectedPoint.spentCad, 'CAD')}</span>
          </div>
        ) : null}
      </div>

      <div className="card-body">
        <div
          className="budget-6m-stage"
          style={{ ['--budget-6m-cols' as string]: data.length }}
        >
          <div className="budget-6m-gridlines" aria-hidden="true">
            <span className="budget-6m-gridline" />
            <span className="budget-6m-gridline" />
            <span className="budget-6m-gridline" />
          </div>

          <div className="budget-6m-cols" role="group" aria-label="Select month from 6-month trend">
            {data.map((entry) => {
              const isSelected = activeMonth ? entry.month === activeMonth : entry.month === selectedPoint?.month;
              const isHovered = hoveredMonth === entry.month;
              const isOver = entry.budgetedCad > 0 && entry.spentCad > entry.budgetedCad;
              const budPct =
                entry.budgetedCad > 0 ? Math.max(6, Math.round((entry.budgetedCad / maxVal) * 100)) : 0;
              const spentPct =
                entry.spentCad > 0 ? Math.max(6, Math.round((entry.spentCad / maxVal) * 100)) : 0;
              const shortLabel = getShortMonthLabel(entry.label);

              return (
                <button
                  key={entry.month}
                  type="button"
                  className={`budget-6m-col${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${isInteractive ? ' is-interactive' : ''}`}
                  aria-pressed={isSelected}
                  aria-label={`${entry.label}: Spent ${formatCompactCurrency(entry.spentCad, 'CAD')}${
                    entry.budgetedCad > 0
                      ? ` of ${formatCompactCurrency(entry.budgetedCad, 'CAD')} budgeted`
                      : ''
                  }`}
                  onClick={() => onSelectMonth?.(entry.month)}
                  onMouseEnter={() => setHoveredMonth(entry.month)}
                  onMouseLeave={() => setHoveredMonth((cur) => (cur === entry.month ? null : cur))}
                  onFocus={() => setHoveredMonth(entry.month)}
                  onBlur={() => setHoveredMonth((cur) => (cur === entry.month ? null : cur))}
                >
                  {isHovered ? (
                    <div className="budget-6m-tooltip" role="tooltip">
                      <div className="budget-6m-tooltip-head">
                        <span>{entry.label}</span>
                        <span className={isOver ? 'text-negative' : 'text-positive'}>
                          {entry.budgetedCad > 0
                            ? isOver
                              ? 'Over budget'
                              : 'Within budget'
                            : 'No limit'}
                        </span>
                      </div>
                      <div className="budget-6m-tooltip-row">
                        <span className="budget-6m-tooltip-label">
                          <span
                            className="budget-6m-tooltip-swatch"
                            style={{ backgroundColor: 'var(--border-strong)' }}
                          />
                          Budgeted
                        </span>
                        <span className="tabular-nums">
                          <MoneyText amount={entry.budgetedCad} currency="CAD" />
                        </span>
                      </div>
                      <div className="budget-6m-tooltip-row">
                        <span className="budget-6m-tooltip-label">
                          <span
                            className="budget-6m-tooltip-swatch"
                            style={{
                              backgroundColor: isOver ? 'var(--negative)' : 'var(--accent-primary)',
                            }}
                          />
                          Spent
                        </span>
                        <span className="tabular-nums">
                          <MoneyText amount={entry.spentCad} currency="CAD" />
                        </span>
                      </div>
                    </div>
                  ) : null}

                  <div className="budget-6m-bars">
                    <span
                      className="budget-6m-bar budget-6m-bar--bud"
                      style={{ height: `${budPct}%` }}
                    />
                    <span
                      className={`budget-6m-bar budget-6m-bar--spent${isOver ? ' is-over' : ''}`}
                      style={{ height: `${spentPct}%` }}
                    />
                  </div>

                  <span className={`budget-6m-pill${isSelected ? ' is-active' : ''}`}>
                    {shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
