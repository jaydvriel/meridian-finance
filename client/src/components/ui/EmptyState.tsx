import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  compact = false,
  className = '',
}: EmptyStateProps) {
  const classes = ['empty-state', compact ? 'empty-state--compact' : '', className]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes}>
      {icon ? <div className="empty-state-icon">{icon}</div> : null}
      <h3 className="empty-state-title">{title}</h3>
      {description ? <p className="empty-state-desc">{description}</p> : null}
      {action || secondaryAction ? (
        <div className="empty-state-action">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}
