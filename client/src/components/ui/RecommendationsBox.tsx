import { useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import type { Transaction } from '@shared/types/finance';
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
  onAction?: () => void;
  relatedTransactions?: Transaction[];
  expandLabel?: string;
  renderExpanded?: () => ReactNode;
}

export interface RecommendationsBoxProps {
  title?: string;
  subtitle?: string;
  items: RecommendationItem[];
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

export function RecommendationsBox({
  title = 'Recommended Actions',
  subtitle = 'Concrete next steps based on your current numbers',
  items,
}: RecommendationsBoxProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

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
        <StatusBadge
          tone="neutral"
          label={`${items.length} ${items.length === 1 ? 'action' : 'actions'}`}
        />
      </div>

      <div className="recommendations-list">
        {items.map((item) => {
          const canExpand = Boolean(item.renderExpanded);
          const isExpanded = canExpand && expandedIds.has(item.id);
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
                  {item.actionLabel && item.onAction ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm recommendation-action"
                      onClick={item.onAction}
                    >
                      <span>{item.actionLabel}</span>
                      <ArrowRight size={13} />
                    </button>
                  ) : null}
                </div>
              </div>

              {isExpanded && item.renderExpanded ? (
                <div className="recommendation-expanded-panel">{item.renderExpanded()}</div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
