import { useRef } from 'react';
import {
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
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

interface TrendTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: BudgetSixMonthTrendPoint }>;
  activeMonth?: string;
  interactive?: boolean;
}

function SixMonthTooltip({ active, payload, activeMonth, interactive }: TrendTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;
  const delta = point.spentCad - point.budgetedCad;
  const isOver = point.budgetedCad > 0 && delta > 0;
  const isActive = Boolean(activeMonth && point.month === activeMonth);

  return (
    <div className="planner-tooltip">
      <div className="planner-tooltip-header">
        <span>
          {point.label}
          {isActive ? ' · Active' : ''}
        </span>
        <span className={isOver ? 'text-negative' : 'text-positive'}>
          {point.budgetedCad > 0
            ? isOver
              ? 'Over budget'
              : 'Within budget'
            : 'No limit'}
        </span>
      </div>
      <div className="planner-tooltip-list">
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--border-strong)' }} />
            Budgeted
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={point.budgetedCad} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--accent-primary)' }} />
            Spent
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={point.spentCad} currency="CAD" />
          </span>
        </div>
        {interactive && !isActive ? (
          <div className="text-muted" style={{ fontSize: '0.72rem', marginTop: 2 }}>
            Click bar to switch to {point.label}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function BudgetSixMonthChart({
  data,
  activeMonth,
  onSelectMonth,
  id,
  className = '',
}: BudgetSixMonthChartProps) {
  const brushClickRef = useRef(false);

  if (!data || data.length === 0) return null;

  const isInteractive = Boolean(onSelectMonth);

  return (
    <section
      id={id}
      className={['card', className].filter(Boolean).join(' ')}
      aria-label="6-month spending vs budget trend"
    >
      <div className="card-header">
        <div>
          <h2 className="card-title">6-Month Spending vs Budget</h2>
          <p className="card-subtitle">
            Each month reflects its own saved category limits
            {isInteractive ? ' · Click any month bar to inspect' : ''}
          </p>
        </div>
      </div>
      <div className="card-body">
        <div
          style={{ width: '100%', height: 240, cursor: isInteractive ? 'pointer' : undefined }}
          onMouseDownCapture={(e) => {
            brushClickRef.current = Boolean(
              (e.target as Element | null)?.closest?.('.recharts-brush'),
            );
          }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              margin={{ top: 8, right: 12, left: 4, bottom: 2 }}
              onClick={(state) => {
                if (!onSelectMonth || brushClickRef.current) return;
                const label = state?.activeLabel;
                if (label === undefined || label === null) return;
                const matched = data.find(
                  (pt) => pt.label === String(label) || pt.month === String(label),
                );
                if (matched) {
                  onSelectMonth(matched.month);
                }
              }}
            >
              <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(v: number) => formatCompactCurrency(v, 'CAD')}
                tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                axisLine={false}
                tickLine={false}
                width={60}
              />
              <Tooltip
                content={
                  <SixMonthTooltip activeMonth={activeMonth} interactive={isInteractive} />
                }
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar
                dataKey="budgetedCad"
                name="Budgeted"
                fill="var(--border-strong)"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              >
                {data.map((entry) => {
                  const isActive = !activeMonth || entry.month === activeMonth;
                  return (
                    <Cell
                      key={`bud-${entry.month}`}
                      fill="var(--border-strong)"
                      fillOpacity={isActive ? 1 : 0.45}
                      cursor={isInteractive ? 'pointer' : undefined}
                    />
                  );
                })}
              </Bar>
              <Bar
                dataKey="spentCad"
                name="Spent"
                fill="var(--accent-primary)"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              >
                {data.map((entry) => {
                  const isActive = !activeMonth || entry.month === activeMonth;
                  const isOver = entry.budgetedCad > 0 && entry.spentCad > entry.budgetedCad;
                  return (
                    <Cell
                      key={`spent-${entry.month}`}
                      fill={isOver ? 'var(--negative)' : 'var(--accent-primary)'}
                      fillOpacity={isActive ? 1 : 0.45}
                      stroke={activeMonth && entry.month === activeMonth ? 'var(--text-primary)' : undefined}
                      strokeWidth={activeMonth && entry.month === activeMonth ? 1.5 : 0}
                      cursor={isInteractive ? 'pointer' : undefined}
                    />
                  );
                })}
              </Bar>
              <Brush
                dataKey="label"
                height={20}
                travellerWidth={8}
                stroke="var(--accent-primary)"
                fill="var(--bg-subtle)"
              />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {onSelectMonth ? (
          <div className="budget-trend-month-pills" role="group" aria-label="Select month from 6-month trend">
            {data.map((pt) => {
              const isActive = activeMonth === pt.month;
              return (
                <button
                  key={pt.month}
                  type="button"
                  className={`budget-trend-month-pill${isActive ? ' is-active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => onSelectMonth(pt.month)}
                >
                  {pt.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}

