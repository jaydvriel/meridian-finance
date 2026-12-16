import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, ChevronUp, RotateCcw, Sparkles } from 'lucide-react';
import type { Transaction } from '@shared/types/finance';
import { useOptionalApp } from '../../context/AppContext';
import { StatusBadge, type StatusTone } from './StatusBadge';
import './RecommendationsBox.css';

export type RecommendationPriority = 'high' | 'medium' | 'opportunity' | 'positive';

export interface RecommendationItem {
  id: string;
  priority: RecommendationPriority;
  badgeLabel: string;
  title: string;
  detail: string;
  actionLabel?: string;
  actionTo?: string;
  onAction?: () => void;
  secondaryActionLabel?: string;
  secondaryActionTo?: string;
  onSecondaryAction?: () => void;
  relatedTransactions?: Transaction[];
  expandLabel?: string;
  renderExpanded?: () => ReactNode;
}

export interface RecommendationsBoxProps {
  title?: string;
  subtitle?: string;
  items: RecommendationItem[];
  maxVisible?: number;
  storageKey?: string;
}

function priorityToBadgeTone(priority: RecommendationPriority): StatusTone {
  switch (priority) {
    case 'high':
      return 'negative';
    case 'medium':
      return 'warning';
    case 'opportunity':
      return 'benchmark';
    case 'positive':
      return 'positive';
  }
}

function loadDismissedIds(key: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is string => typeof v === 'string'));
    }
  } catch {
    // Ignore storage errors
  }
  return new Set();
}

export function RecommendationsBox({
  title = 'Recommended Actions',
  subtitle = 'Concrete next steps based on your current numbers',
  items,
  maxVisible = 4,
  storageKey,
}: RecommendationsBoxProps) {
  const app = useOptionalApp();
  const userScope = app?.currentUser?.id ?? 'local';
  const workspaceScope = app?.workspace ?? 'demo';
  const baseKey = storageKey ?? title.toLowerCase().replace(/\s+/g, '-');
  const resolvedKey = `meridian-recs-done:${userScope}:${workspaceScope}:${baseKey}`;

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => loadDismissedIds(resolvedKey));

  useEffect(() => {
    setDismissedIds(loadDismissedIds(resolvedKey));
  }, [resolvedKey]);

  const persistDismissed = (next: Set<string>) => {
    setDismissedIds(next);
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(resolvedKey, JSON.stringify(Array.from(next)));
    } catch {
      // Ignore storage errors
    }
  };

  const remainingItems = useMemo(
    () => items.filter((item) => !dismissedIds.has(item.id)),
    [items, dismissedIds],
  );

  const visibleItems = remainingItems.slice(0, maxVisible);
  const dismissedInCurrentCount = items.length - remainingItems.length;

  if (items.length === 0) {
    return null;
  }

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const markDone = (id: string) => {
    const next = new Set(dismissedIds);
    next.add(id);
    persistDismissed(next);
    setExpandedIds((prev) => {
      if (!prev.has(id)) return prev;
      const copy = new Set(prev);
      copy.delete(id);
      return copy;
    });
  };

  const restoreAll = () => {
    persistDismissed(new Set());
  };

  return (
    <section className="recommendations-card" aria-label={title}>
      <div className="recommendations-header">
        <div className="recommendations-header-left">
          <span className="recommendations-icon-badge" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <div>
            <h2 className="recommendations-title">{title}</h2>
            <p className="recommendations-subtitle">{subtitle}</p>
          </div>
        </div>
        <div className="recommendations-header-right">
          {dismissedInCurrentCount > 0 ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm recommendation-restore-btn"
              onClick={restoreAll}
            >
              <RotateCcw size={13} />
              <span>Restore ({dismissedInCurrentCount})</span>
            </button>
          ) : null}
          <StatusBadge
            tone="neutral"
            label={
              remainingItems.length > visibleItems.length
                ? `${visibleItems.length} of ${remainingItems.length} left`
                : `${remainingItems.length} ${remainingItems.length === 1 ? 'action' : 'actions'}`
            }
          />
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="recommendation-empty-done">
          <span>All recommendations marked done.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={restoreAll}>
            <RotateCcw size={13} />
            <span>Show again</span>
          </button>
        </div>
      ) : (
        <div className="recommendations-list">
          {visibleItems.map((item) => {
            const canExpand = Boolean(item.renderExpanded);
            const isExpanded = canExpand && expandedIds.has(item.id);
            const hasPrimary = Boolean(item.actionLabel && (item.actionTo || item.onAction));
            const hasSecondary = Boolean(
              item.secondaryActionLabel && (item.secondaryActionTo || item.onSecondaryAction),
            );
            return (
              <div key={item.id} className="recommendation-item">
                <div className="recommendation-row">
                  <div className="recommendation-main">
                    <span
                      className={`recommendation-tone-bar recommendation-tone-bar--${item.priority}`}
                      aria-hidden="true"
                    />
                    <div className="recommendation-copy">
                      <div className="recommendation-headline-row">
                        <span className="recommendation-title">{item.title}</span>
                        <StatusBadge
                          tone={priorityToBadgeTone(item.priority)}
                          label={item.badgeLabel}
                        />
                      </div>
                      <p className="recommendation-detail">{item.detail}</p>
                    </div>
                  </div>

                  <div className="recommendation-actions-group">
                    {canExpand ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm recommendation-expand-btn"
                        onClick={() => toggleExpanded(item.id)}
                        aria-expanded={isExpanded}
                      >
                        <span>{item.expandLabel ?? 'View transactions'}</span>
                        {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                    ) : null}
                    {hasSecondary && item.secondaryActionTo ? (
                      <Link
                        to={item.secondaryActionTo}
                        className="btn btn-ghost btn-sm recommendation-secondary-action"
                        onClick={item.onSecondaryAction ? () => item.onSecondaryAction?.() : undefined}
                      >
                        <span>{item.secondaryActionLabel}</span>
                      </Link>
                    ) : hasSecondary && item.onSecondaryAction ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm recommendation-secondary-action"
                        onClick={item.onSecondaryAction}
                      >
                        <span>{item.secondaryActionLabel}</span>
                      </button>
                    ) : null}
                    {hasPrimary && item.actionTo ? (
                      <Link
                        to={item.actionTo}
                        className="btn btn-secondary btn-sm recommendation-action"
                        onClick={item.onAction ? () => item.onAction?.() : undefined}
                      >
                        <span>{item.actionLabel}</span>
                        <ArrowRight size={13} />
                      </Link>
                    ) : hasPrimary && item.onAction ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm recommendation-action"
                        onClick={item.onAction}
                      >
                        <span>{item.actionLabel}</span>
                        <ArrowRight size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm recommendation-done-btn"
                      onClick={() => markDone(item.id)}
                      aria-label={`Mark "${item.title}" as done`}
                      title="Mark as done"
                    >
                      <Check size={14} />
                      <span>Done</span>
                    </button>
                  </div>
                </div>

                {isExpanded && item.renderExpanded ? (
                  <div className="recommendation-expanded-panel">{item.renderExpanded()}</div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

