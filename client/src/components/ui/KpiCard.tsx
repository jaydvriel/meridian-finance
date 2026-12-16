import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { Currency } from '@shared/types/finance';
import { formatPct } from '../../utils/format';
import { MoneyText } from './MoneyText';

export interface KpiCardProps {
  label: ReactNode;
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
  to?: string;
  onClick?: () => void;
  ariaLabel?: string;
  title?: string;
  showArrow?: boolean;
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
  to,
  onClick,
  ariaLabel,
  title,
  showArrow,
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

  const isInteractive = Boolean(to || onClick);
  const shouldShowArrow = isInteractive && showArrow !== false;

  const classes = ['kpi-card', isInteractive ? 'is-clickable' : '', className]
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

  const content = (
    <>
      <div className="kpi-card-top">
        <span
          className="kpi-card-label"
          onClickCapture={(e) => {
            if (
              to &&
              e.target instanceof Element &&
              e.target.closest('button, [role="button"], .info-tooltip-trigger')
            ) {
              e.preventDefault();
            }
          }}
        >
          {label}
        </span>
        {action || shouldShowArrow ? (
          <div className="kpi-card-top-right">
            {action ? (
              <div
                className="kpi-card-action"
                onClick={(e) => {
                  e.stopPropagation();
                  if (to && !(e.target instanceof Element && e.target.closest('a[href]'))) {
                    e.preventDefault();
                  }
                }}
                onClickCapture={(e) => {
                  if (
                    to &&
                    e.target instanceof Element &&
                    e.target.closest('button, [role="button"], .info-tooltip-trigger')
                  ) {
                    e.preventDefault();
                  }
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                {action}
              </div>
            ) : null}
            {shouldShowArrow ? (
              <ChevronRight size={14} className="kpi-card-chevron" aria-hidden="true" />
            ) : null}
          </div>
        ) : null}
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
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={classes}
        aria-label={ariaLabel}
        title={title}
        onClick={onClick ? () => onClick() : undefined}
      >
        {content}
      </Link>
    );
  }

  if (onClick) {
    return (
      <div
        className={classes}
        onClick={onClick}
        role="button"
        tabIndex={0}
        aria-label={ariaLabel}
        title={title}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClick();
          }
        }}
      >
        {content}
      </div>
    );
  }

  return (
    <div className={classes} aria-label={ariaLabel} title={title}>
      {content}
    </div>
  );
}
