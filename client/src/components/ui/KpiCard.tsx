import type { ReactNode } from 'react';
import type { Currency } from '@shared/types/finance';
import { formatPct } from '../../utils/format';
import { MoneyText } from './MoneyText';

export interface KpiCardProps {
  label: string;
  value?: ReactNode;
  amount?: number;
  currency?: Currency | string;
  compact?: boolean;
  delta?: string | number;
  deltaPct?: number;
  deltaTone?: 'positive' | 'negative' | 'warning' | 'neutral';
  deltaLabel?: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
  onClick?: () => void;
}

export function KpiCard({
  label,
  value,
  amount,
  currency = 'CAD',
  compact = false,
  delta,
  deltaPct,
  deltaTone,
  deltaLabel,
  subtitle,
  action,
  className = '',
  onClick,
}: KpiCardProps) {
  let renderedDelta: ReactNode = null;
  let resolvedTone = deltaTone;

  if (delta !== undefined) {
    if (typeof delta === 'number') {
      renderedDelta = formatPct(delta, true);
      if (!resolvedTone) {
        resolvedTone = delta > 0 ? 'positive' : delta < 0 ? 'negative' : 'neutral';
      }
    } else {
      renderedDelta = delta;
    }
  } else if (deltaPct !== undefined) {
    renderedDelta = formatPct(deltaPct, true);
    if (!resolvedTone) {
      resolvedTone = deltaPct > 0 ? 'positive' : deltaPct < 0 ? 'negative' : 'neutral';
    }
  }

  const classes = ['kpi-card', onClick ? 'is-clickable' : '', className]
    .filter(Boolean)
    .join(' ');

  const displayValue =
    value !== undefined ? (
      value
    ) : amount !== undefined ? (
      <MoneyText amount={amount} currency={currency} compact={compact} />
    ) : (
      '—'
    );

  return (
    <div
      className={classes}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      <div className="kpi-card-top">
        <span className="kpi-card-label">{label}</span>
        {action ? <div>{action}</div> : null}
      </div>

      <div className="kpi-card-value">{displayValue}</div>

      {renderedDelta !== null || subtitle || deltaLabel ? (
        <div className="kpi-card-meta">
          {renderedDelta !== null ? (
            <span className={`kpi-delta kpi-delta--${resolvedTone ?? 'neutral'}`}>
              <span>{renderedDelta}</span>
              {deltaLabel ? (
                <span className="kpi-subtitle" style={{ fontWeight: 400 }}>
                  {deltaLabel}
                </span>
              ) : null}
            </span>
          ) : null}
          {subtitle ? <span className="kpi-subtitle">{subtitle}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
