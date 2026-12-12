import { ArrowRight, Sparkles } from 'lucide-react';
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
  if (items.length === 0) {
    return null;
  }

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
        {items.map((item) => (
          <div key={item.id} className="recommendation-row">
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
        ))}
      </div>
    </section>
  );
}
