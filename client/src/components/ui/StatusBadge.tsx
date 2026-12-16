import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type StatusTone = 'positive' | 'warning' | 'negative' | 'benchmark' | 'neutral';

export interface StatusBadgeProps {
  tone?: StatusTone;
  label?: string;
  children?: ReactNode;
  dot?: boolean;
  className?: string;
  to?: string;
  onClick?: (e: MouseEvent) => void;
  title?: string;
  ariaLabel?: string;
}

export function StatusBadge({
  tone = 'neutral',
  label,
  children,
  dot = false,
  className = '',
  to,
  onClick,
  title,
  ariaLabel,
}: StatusBadgeProps) {
  const isInteractive = Boolean(to || onClick);
  const classes = [
    'status-badge',
    `status-badge--${tone}`,
    isInteractive ? 'status-badge--interactive' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const inner = (
    <>
      {dot ? <span className={`dot-indicator dot-indicator--${tone}`} aria-hidden="true" /> : null}
      <span>{label ?? children}</span>
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={classes}
        title={title}
        aria-label={ariaLabel}
        onClick={onClick}
      >
        {inner}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        onClick={onClick}
        title={title}
        aria-label={ariaLabel}
      >
        {inner}
      </button>
    );
  }

  return (
    <span className={classes} title={title} aria-label={ariaLabel}>
      {inner}
    </span>
  );
}
