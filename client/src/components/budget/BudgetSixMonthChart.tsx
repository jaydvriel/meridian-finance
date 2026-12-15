import {
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BudgetSixMonthTrendPoint } from '@shared/types/api';
import { MoneyText } from '../ui';
import { formatCompactCurrency } from '../../utils/format';

interface TrendTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: BudgetSixMonthTrendPoint }>;
}

function SixMonthTooltip({ active, payload }: TrendTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;
  const delta = point.spentCad - point.budgetedCad;
  const isOver = point.budgetedCad > 0 && delta > 0;

  return (
    <div className="planner-tooltip">
      <div className="planner-tooltip-header">
        <span>{point.label}</span>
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
      </div>
    </div>
  );
}

export function BudgetSixMonthChart({ data }: { data: BudgetSixMonthTrendPoint[] }) {
  if (!data || data.length === 0) return null;

  return (
    <section className="card" aria-label="6-month spending vs budget trend">
      <div className="card-header">
        <div>
          <h2 className="card-title">6-Month Spending vs Budget</h2>
          <p className="card-subtitle">
            Each month reflects its own saved category limits
          </p>
        </div>
      </div>
      <div className="card-body">
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 2 }}>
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
              <Tooltip content={<SixMonthTooltip />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar
                dataKey="budgetedCad"
                name="Budgeted"
                fill="var(--border-strong)"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
              <Bar
                dataKey="spentCad"
                name="Spent"
                fill="var(--accent-primary)"
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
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
      </div>
    </section>
  );
}
