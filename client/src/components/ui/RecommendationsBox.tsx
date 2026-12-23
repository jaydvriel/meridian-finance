import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, ChevronUp, RotateCcw, Send, Sparkles } from 'lucide-react';
import type { AdvisorChatMessage, AdvisorQuestionResponse } from '@shared/types/api';
import type { Transaction } from '@shared/types/finance';
import { api } from '../../api/client';
import { useOptionalApp } from '../../context/AppContext';
import {
  appendAdvisorTurn,
  clearAdvisorHistory,
  loadAdvisorHistory,
  subscribeAdvisorHistory,
} from '../../utils/advisorSession';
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
  enableAdvisorQa?: boolean;
}

const QUICK_ADVISOR_QUESTIONS = [
  'Should I withdraw RRSP or Non-Reg first?',
  'Where should I invest my next $5,000?',
  'Will my retirement portfolio last?',
];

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
  enableAdvisorQa = true,
}: RecommendationsBoxProps) {
  const app = useOptionalApp();
  const userScope = app?.currentUser?.id ?? 'local';
  const workspaceScope = app?.workspace ?? 'demo';
  const baseKey = storageKey ?? title.toLowerCase().replace(/\s+/g, '-');
  const resolvedKey = `meridian-recs-done:${userScope}:${workspaceScope}:${baseKey}`;

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => loadDismissedIds(resolvedKey));
  const [advisorQuery, setAdvisorQuery] = useState('');
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorError, setAdvisorError] = useState<string | null>(null);
  const [advisorResult, setAdvisorResult] = useState<AdvisorQuestionResponse | null>(null);
  const [advisorHistory, setAdvisorHistory] = useState<AdvisorChatMessage[]>(() =>
    loadAdvisorHistory(),
  );

  useEffect(() => {
    return subscribeAdvisorHistory(setAdvisorHistory);
  }, []);

  const submitAdvisorQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || advisorLoading) return;
    setAdvisorQuery('');
    setAdvisorLoading(true);
    setAdvisorError(null);
    try {
      const historyPayload = loadAdvisorHistory().slice(-8);
      const res = await api.system.askAdvisor({
        question: trimmed,
        history: historyPayload,
      });
      setAdvisorResult(res);
      setAdvisorHistory(appendAdvisorTurn(trimmed, res.answer));
    } catch (err) {
      setAdvisorError(err instanceof Error ? err.message : 'Unable to analyze your situation right now.');
    } finally {
      setAdvisorLoading(false);
    }
  };

  const handleNewAdvisorChat = () => {
    clearAdvisorHistory();
    setAdvisorHistory([]);
    setAdvisorResult(null);
    setAdvisorError(null);
    setAdvisorQuery('');
  };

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

  if (items.length === 0 && !enableAdvisorQa) {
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

      {enableAdvisorQa ? (
        <div className="recommendation-qa-panel">
          <form
            className="recommendation-qa-form"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void submitAdvisorQuestion(advisorQuery);
            }}
          >
            <input
              type="text"
              className="input input-sm recommendation-qa-input"
              placeholder="Ask a question about your situation (e.g. Should I draw RRSP or Non-Reg first?)…"
              value={advisorQuery}
              onChange={(e) => setAdvisorQuery(e.target.value)}
              disabled={advisorLoading}
              aria-label="Ask Meridian Advisor about your financial situation"
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={advisorLoading || !advisorQuery.trim()}
            >
              <Send size={13} />
              <span>{advisorLoading ? 'Analyzing…' : 'Analyze'}</span>
            </button>
          </form>

          <div className="recommendation-qa-chips">
            {QUICK_ADVISOR_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="recommendation-qa-chip"
                onClick={() => void submitAdvisorQuestion(q)}
                disabled={advisorLoading}
              >
                {q}
              </button>
            ))}
            {advisorHistory.length > 0 || advisorResult ? (
              <button
                type="button"
                className="recommendation-qa-chip recommendation-qa-chip--clear"
                onClick={handleNewAdvisorChat}
                disabled={advisorLoading}
                title="Clear advisor conversation history"
              >
                New chat
              </button>
            ) : null}
          </div>

          {advisorHistory.length > (advisorResult ? 2 : 0) ? (
            <div className="recommendation-qa-trail" aria-label="Recent advisor conversation">
              {(advisorResult ? advisorHistory.slice(0, -2) : advisorHistory)
                .slice(-6)
                .map((msg, idx) => (
                  <div
                    key={`${msg.role}-${idx}`}
                    className={`recommendation-qa-turn recommendation-qa-turn--${msg.role}`}
                  >
                    <span className="recommendation-qa-turn-role">
                      {msg.role === 'user' ? 'You' : 'Advisor'}
                    </span>
                    <span className="recommendation-qa-turn-text">{msg.content}</span>
                  </div>
                ))}
            </div>
          ) : null}

          {advisorError ? (
            <p className="recommendation-qa-error">{advisorError}</p>
          ) : null}

          {advisorResult ? (
            <div className="recommendation-qa-result">
              <div className="recommendation-qa-result-head">
                <StatusBadge
                  tone={advisorResult.engine === 'gemini' ? 'positive' : 'benchmark'}
                  dot={advisorResult.engine === 'gemini'}
                  label={advisorResult.engine === 'gemini' ? 'Gemini AI' : 'Local Engine'}
                />
                {advisorResult.usedFallback ? (
                  <span className="recommendation-qa-fallback-note">
                    Gemini unavailable — local CFP fallback
                  </span>
                ) : null}
              </div>
              <div className="recommendation-qa-answer">{advisorResult.answer}</div>
              <div className="recommendation-qa-context">{advisorResult.contextSummary}</div>
              <div className="recommendation-qa-recs">
                {advisorResult.recommendations.map((rec, idx) => (
                  <div key={`${rec.title}-${idx}`} className="recommendation-qa-rec-item">
                    <div className="recommendation-qa-rec-head">
                      <StatusBadge tone={priorityToBadgeTone(rec.priority)} label={rec.priority} />
                      <strong>{rec.title}</strong>
                    </div>
                    <p>{rec.detail}</p>
                    {rec.actionLabel && rec.actionTo ? (
                      <Link to={rec.actionTo} className="btn btn-ghost btn-sm recommendation-action">
                        <span>{rec.actionLabel}</span>
                        <ArrowRight size={13} />
                      </Link>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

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

