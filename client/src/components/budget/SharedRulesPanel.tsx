import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { CreateRuleRequest } from '@shared/types/api';
import type { CategorizationRule, TransactionBucket } from '@shared/types/finance';
import { ApiError, api } from '../../api/client';
import { EmptyState, Modal, StatusBadge } from '../ui';
import { getBucketLabel } from '../../utils/format';

export interface SharedRulesPanelProps {
  categories: string[];
  onAppliedExisting: () => void | Promise<void>;
  notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface RuleModalState {
  open: boolean;
  editingId: string | null;
  pattern: string;
  matchType: CategorizationRule['matchType'];
  category: string;
  bucket: TransactionBucket;
  cleanPayee: string;
  isShared: boolean;
  splitPct: string;
  sharedLabel: string;
  priority: string;
  enabled: boolean;
}

export function SharedRulesPanel({
  categories,
  onAppliedExisting,
  notify,
}: SharedRulesPanelProps) {
  const [rules, setRules] = useState<CategorizationRule[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [applying, setApplying] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [modal, setModal] = useState<RuleModalState>({
    open: false,
    editingId: null,
    pattern: '',
    matchType: 'contains',
    category: categories[0] ?? 'Groceries',
    bucket: 'needs',
    cleanPayee: '',
    isShared: false,
    splitPct: '50',
    sharedLabel: '',
    priority: '1',
    enabled: true,
  });

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.budget.listRules();
      const sorted = [...res.rules].sort(
        (a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.pattern.localeCompare(b.pattern),
      );
      setRules(sorted);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to load categorization rules', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const openCreateModal = () => {
    setModal({
      open: true,
      editingId: null,
      pattern: '',
      matchType: 'contains',
      category: categories[0] ?? 'Groceries',
      bucket: 'needs',
      cleanPayee: '',
      isShared: false,
      splitPct: '50',
      sharedLabel: '',
      priority: String(rules.length + 1),
      enabled: true,
    });
  };

  const openEditModal = (rule: CategorizationRule) => {
    setModal({
      open: true,
      editingId: rule.id,
      pattern: rule.pattern,
      matchType: rule.matchType,
      category: rule.category,
      bucket: rule.bucket,
      cleanPayee: rule.cleanPayee ?? rule.merchantOverride ?? '',
      isShared: Boolean(rule.isShared || (rule.splitPct !== null && rule.splitPct !== undefined)),
      splitPct:
        rule.splitPct !== null && rule.splitPct !== undefined ? String(rule.splitPct) : '50',
      sharedLabel: rule.sharedLabel ?? '',
      priority: String(rule.priority ?? 0),
      enabled: rule.enabled,
    });
  };

  const handleSaveRule = async (e: FormEvent) => {
    e.preventDefault();
    const pattern = modal.pattern.trim();
    const category = modal.category.trim();
    if (!pattern || !category) {
      notify('Pattern and category are required.', 'error');
      return;
    }

    const parsedSplit = modal.isShared ? Number(modal.splitPct) : null;
    if (modal.isShared && (!Number.isFinite(parsedSplit) || parsedSplit! <= 0 || parsedSplit! > 100)) {
      notify('Split % must be between 1 and 100.', 'error');
      return;
    }

    const priorityNum = Math.max(0, Math.round(Number(modal.priority) || 0));
    const cleanPayeeVal = modal.cleanPayee.trim() || null;

    const payload: CreateRuleRequest = {
      pattern,
      matchType: modal.matchType,
      category,
      bucket: modal.bucket,
      cleanPayee: cleanPayeeVal,
      merchantOverride: cleanPayeeVal,
      isShared: modal.isShared,
      splitPct: modal.isShared ? parsedSplit : null,
      sharedLabel: modal.isShared ? modal.sharedLabel.trim() || null : null,
      priority: priorityNum,
      enabled: modal.enabled,
    };

    setSaving(true);
    try {
      if (modal.editingId) {
        await api.budget.updateRule(modal.editingId, payload);
        notify(`Updated rule "${pattern}".`, 'success');
      } else {
        await api.budget.createRule(payload);
        notify(`Created rule "${pattern}".`, 'success');
      }
      setModal((prev) => ({ ...prev, open: false }));
      await loadRules();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to save rule', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleMovePriority = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    const current = rules[index]!;
    const neighbor = rules[targetIdx]!;
    const currentPrio = current.priority ?? index;
    const neighborPrio = neighbor.priority ?? targetIdx;
    const nextCurrentPrio = currentPrio === neighborPrio ? targetIdx : neighborPrio;
    const nextNeighborPrio = currentPrio === neighborPrio ? index : currentPrio;

    try {
      await Promise.all([
        api.budget.updateRule(current.id, { priority: nextCurrentPrio }),
        api.budget.updateRule(neighbor.id, { priority: nextNeighborPrio }),
      ]);
      await loadRules();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to reorder rule', 'error');
    }
  };

  const handleToggleEnabled = async (rule: CategorizationRule) => {
    try {
      await api.budget.updateRule(rule.id, { enabled: !rule.enabled });
      await loadRules();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to toggle rule', 'error');
    }
  };

  const handleDeleteRule = async (rule: CategorizationRule) => {
    try {
      await api.budget.deleteRule(rule.id);
      notify(`Deleted rule "${rule.pattern}".`, 'info');
      await loadRules();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Unable to delete rule', 'error');
    }
  };

  const handleApplyExisting = async () => {
    setApplying(true);
    try {
      const res = await api.budget.applyExistingRules();
      notify(
        `Applied rules to existing transactions (${res.updatedCount} updated).`,
        'success',
      );
      await onAppliedExisting();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Failed to apply rules', 'error');
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="card" aria-labelledby="shared-rules-heading">
      <div className="card-header">
        <div>
          <h2 id="shared-rules-heading" className="card-title">
            Shared Rules &amp; Splits
          </h2>
          <p className="card-subtitle">
            Priority-ordered auto-rules for clean payees, category assignment, and shared expense splits.
          </p>
        </div>
        <div className="row-sm row-wrap">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleApplyExisting()}
            disabled={applying || rules.length === 0}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>{applying ? 'Applying…' : 'Apply to Existing'}</span>
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={openCreateModal}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add Rule</span>
          </button>
        </div>
      </div>

      <div className="card-body">
        {loading ? (
          <div className="stack-sm">
            <div className="skeleton-block" style={{ height: 44, width: '100%' }} />
            <div className="skeleton-block" style={{ height: 44, width: '100%' }} />
          </div>
        ) : rules.length === 0 ? (
          <EmptyState
            compact
            title="No categorization or split rules yet"
            description="Create ordered rules to normalize payees (e.g., COSTCO → Costco Wholesale) or split shared bills by percentage."
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={openCreateModal}
              >
                <Plus size={14} />
                <span>Add First Rule</span>
              </button>
            }
          />
        ) : (
          <div className="shared-rules-list">
            {rules.map((rule, idx) => {
              const clean = rule.cleanPayee || rule.merchantOverride;
              const isShared = Boolean(
                rule.isShared || (rule.splitPct !== null && rule.splitPct !== undefined),
              );
              return (
                <div
                  key={rule.id}
                  className={`shared-rule-row${rule.enabled ? '' : ' is-disabled'}`}
                >
                  <div className="shared-rule-order">
                    <span className="shared-rule-prio tabular-nums">#{idx + 1}</span>
                    <div className="shared-rule-reorder-btns">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        disabled={idx === 0}
                        onClick={() => void handleMovePriority(idx, -1)}
                        aria-label={`Move ${rule.pattern} up`}
                        title="Move priority up"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        disabled={idx === rules.length - 1}
                        onClick={() => void handleMovePriority(idx, 1)}
                        aria-label={`Move ${rule.pattern} down`}
                        title="Move priority down"
                      >
                        <ArrowDown size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="shared-rule-main">
                    <div className="shared-rule-top">
                      <code className="shared-rule-pattern">{rule.pattern}</code>
                      <span className="shared-rule-match-pill">{rule.matchType}</span>
                      {clean ? (
                        <span className="shared-rule-clean">
                          → <strong>{clean}</strong>
                        </span>
                      ) : null}
                    </div>
                    <div className="shared-rule-meta">
                      <StatusBadge
                        tone="neutral"
                        label={`${rule.category} · ${getBucketLabel(rule.bucket)}`}
                      />
                      {isShared ? (
                        <StatusBadge
                          tone="benchmark"
                          label={`Shared ${rule.splitPct ?? 50}%${rule.sharedLabel ? ` · ${rule.sharedLabel}` : ''}`}
                        />
                      ) : null}
                    </div>
                  </div>

                  <div className="shared-rule-actions">
                    <button
                      type="button"
                      className={`recurring-toggle-btn${rule.enabled ? ' is-active' : ''}`}
                      onClick={() => void handleToggleEnabled(rule)}
                      aria-pressed={rule.enabled}
                    >
                      <span>{rule.enabled ? 'Active' : 'Paused'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => openEditModal(rule)}
                      aria-label={`Edit rule ${rule.pattern}`}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm text-negative"
                      onClick={() => void handleDeleteRule(rule)}
                      aria-label={`Delete rule ${rule.pattern}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={modal.open}
        onClose={() => setModal((prev) => ({ ...prev, open: false }))}
        title={modal.editingId ? 'Edit Auto-Rule' : 'Add Auto-Rule'}
        subtitle="Rules run in priority order to categorize, clean payees, and split shared expenses."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setModal((prev) => ({ ...prev, open: false }))}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="shared-rule-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? 'Saving…' : modal.editingId ? 'Save Rule' : 'Create Rule'}
            </button>
          </>
        }
      >
        <form id="shared-rule-form" className="stack-md" onSubmit={(e) => void handleSaveRule(e)}>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="rule-pattern" className="field-label">
                Match Pattern
              </label>
              <input
                id="rule-pattern"
                type="text"
                className="input"
                placeholder="e.g., HYDRO QUEBEC"
                value={modal.pattern}
                onChange={(e) => setModal({ ...modal, pattern: e.target.value })}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="rule-match-type" className="field-label">
                Match Type
              </label>
              <select
                id="rule-match-type"
                className="select"
                value={modal.matchType}
                onChange={(e) =>
                  setModal({
                    ...modal,
                    matchType: e.target.value as CategorizationRule['matchType'],
                  })
                }
              >
                <option value="contains">Contains</option>
                <option value="exact">Exact</option>
                <option value="regex">Regex</option>
              </select>
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="rule-category" className="field-label">
                Category
              </label>
              <input
                id="rule-category"
                type="text"
                list="shared-rule-categories"
                className="input"
                value={modal.category}
                onChange={(e) => setModal({ ...modal, category: e.target.value })}
                required
              />
              <datalist id="shared-rule-categories">
                {categories.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            <div className="field">
              <label htmlFor="rule-bucket" className="field-label">
                Bucket
              </label>
              <select
                id="rule-bucket"
                className="select"
                value={modal.bucket}
                onChange={(e) =>
                  setModal({ ...modal, bucket: e.target.value as TransactionBucket })
                }
              >
                <option value="needs">Needs</option>
                <option value="wants">Wants</option>
                <option value="savings">Savings</option>
                <option value="income">Income</option>
                <option value="transfer">Transfer</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="rule-priority" className="field-label">
                Priority Order
              </label>
              <input
                id="rule-priority"
                type="number"
                min="0"
                className="input tabular-nums"
                value={modal.priority}
                onChange={(e) => setModal({ ...modal, priority: e.target.value })}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="rule-clean-payee" className="field-label">
              Clean Payee Name (optional)
            </label>
            <input
              id="rule-clean-payee"
              type="text"
              className="input"
              placeholder="e.g., Hydro-Québec"
              value={modal.cleanPayee}
              onChange={(e) => setModal({ ...modal, cleanPayee: e.target.value })}
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={modal.isShared}
              onChange={(e) => setModal({ ...modal, isShared: e.target.checked })}
            />
            <span>Shared expense split (apply % to your budget share)</span>
          </label>

          {modal.isShared ? (
            <div className="grid-2">
              <div className="field">
                <label htmlFor="rule-split-pct" className="field-label">
                  Your Share (%)
                </label>
                <input
                  id="rule-split-pct"
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  className="input tabular-nums"
                  value={modal.splitPct}
                  onChange={(e) => setModal({ ...modal, splitPct: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="rule-shared-label" className="field-label">
                  Shared With Label
                </label>
                <input
                  id="rule-shared-label"
                  type="text"
                  className="input"
                  placeholder="e.g., Split 50/50 w/ Partner"
                  value={modal.sharedLabel}
                  onChange={(e) => setModal({ ...modal, sharedLabel: e.target.value })}
                />
              </div>
            </div>
          ) : null}

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={modal.enabled}
              onChange={(e) => setModal({ ...modal, enabled: e.target.checked })}
            />
            <span>Rule enabled</span>
          </label>
        </form>
      </Modal>
    </section>
  );
}
