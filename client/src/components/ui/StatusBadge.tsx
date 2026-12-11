import type { ReactNode } from 'react';

export type StatusTone = 'positive' | 'warning' | 'negative' | 'benchmark' | 'neutral';

export interface StatusBadgeProps {
  tone?: StatusTone;
  label?: string;
  children?: ReactNode;
  dot?: boolean;
  className?: string;
}

export function StatusBadge({
  tone = 'neutral',
  label,
  children,
  dot = false,
  className = '',
}: StatusBadgeProps) {
  const classes = ['status-badge', `status-badge--${tone}`, className]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes}>
      {dot ? <span className={`dot-indicator dot-indicator--${tone}`} aria-hidden="true" /> : null}
      <span>{label ?? children}</span>
    </span>
  );
}
