import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { BudgetCategoryStatus } from '@shared/types/api';
import { ApiError, api } from '../../api/client';
import { Modal, MoneyText } from '../ui';

export interface MoveMoneyModalProps {
  open: boolean;
  month: string;
  readyToAssignCad: number;
  categories: BudgetCategoryStatus[];
  initialFromId?: string | 'ready_to_assign';
  initialToId?: string;
  initialAmount?: number;
  onClose: () => void;
  onSuccess: (message: string) => void | Promise<void>;
  onError: (message: string) => void;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function MoveMoneyModal({
  open,
  month,
  readyToAssignCad,
  categories,
  initialFromId = 'ready_to_assign',
  initialToId = '',
  initialAmount,
  onClose,
  onSuccess,
  onError,
}: MoveMoneyModalProps) {
  const [fromCategoryId, setFromCategoryId] = useState<string | 'ready_to_assign'>(initialFromId);
  const [toCategoryId, setToCategoryId] = useState<string>(initialToId);
  const [amount, setAmount] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);

  const assignableCategories = useMemo(
    () =>
      categories.filter(
        (c) => c.bucket === 'needs' || c.bucket === 'wants' || c.bucket === 'savings',
      ),
    [categories],
  );

  useEffect(() => {
    if (!open) return;
    const defaultTo =
      initialToId ||
      assignableCategories.find((c) => (c.availableCad ?? c.remainingCad) < 0)?.id ||
      assignableCategories[0]?.id ||
      '';
    setFromCategoryId(initialFromId || 'ready_to_assign');
    setToCategoryId(defaultTo);
    if (initialAmount !== undefined && initialAmount > 0) {
      setAmount(String(round2(initialAmount)));
    } else {
      const targetCat = assignableCategories.find((c) => c.id === defaultTo);
      const avail = targetCat ? (targetCat.availableCad ?? targetCat.remainingCad) : 0;
      setAmount(avail < 0 ? String(round2(Math.abs(avail))) : '50');
    }
  }, [open, initialFromId, initialToId, initialAmount, assignableCategories]);

  const selectedTo = useMemo(
    () => assignableCategories.find((c) => c.id === toCategoryId) ?? null,
    [assignableCategories, toCategoryId],
  );

  const selectedFrom = useMemo(
    () =>
      fromCategoryId === 'ready_to_assign'
        ? null
        : (assignableCategories.find((c) => c.id === fromCategoryId) ?? null),
    [assignableCategories, fromCategoryId],
  );

  const deficitCad = useMemo(() => {
    if (!selectedTo) return 0;
    const avail = selectedTo.availableCad ?? selectedTo.remainingCad;
    return avail < 0 ? round2(Math.abs(avail)) : 0;
  }, [selectedTo]);

  const sourceAvailableCad = useMemo(() => {
    if (fromCategoryId === 'ready_to_assign') {
      return Math.max(0, round2(readyToAssignCad));
    }
    if (!selectedFrom) return 0;
    return Math.max(0, round2(selectedFrom.availableCad ?? selectedFrom.remainingCad));
  }, [fromCategoryId, readyToAssignCad, selectedFrom]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const num = Number(amount);
    if (!toCategoryId) {
      onError('Select a destination category.');
      return;
    }
    if (fromCategoryId === toCategoryId) {
      onError('Source and destination categories must be different.');
      return;
    }
    if (!Number.isFinite(num) || num <= 0) {
      onError('Amount must be greater than zero.');
      return;
    }

    setSaving(true);
    try {
      const rounded = round2(num);
      await api.budget.moveMoney({
        month,
        fromCategoryId,
        toCategoryId,
        amount: rounded,
      });
      const fromLabel =
        fromCategoryId === 'ready_to_assign'
          ? 'Ready to Assign'
          : (selectedFrom?.name ?? 'Category');
      const toLabel = selectedTo?.name ?? 'Category';
      await onSuccess(`Moved $${rounded.toFixed(2)} from ${fromLabel} to ${toLabel}.`);
      onClose();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to move money');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Move Money"
      subtitle="Reallocate assigned funds from Ready to Assign or another category to cover overspending."
      size="sm"
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="move-money-form"
            className="btn btn-primary"
            disabled={saving}
          >
            {saving ? 'Moving…' : 'Move Money'}
          </button>
        </>
      }
    >
      <form id="move-money-form" className="stack-md" onSubmit={(e) => void handleSubmit(e)}>
        <div className="field">
          <label htmlFor="move-from" className="field-label">
            From
          </label>
          <select
            id="move-from"
            className="select"
            value={fromCategoryId}
            onChange={(e) => setFromCategoryId(e.target.value)}
          >
            <option value="ready_to_assign">
              Ready to Assign (${readyToAssignCad.toFixed(2)})
            </option>
            {assignableCategories.map((cat) => {
              const avail = cat.availableCad ?? cat.remainingCad;
              return (
                <option key={cat.id} value={cat.id} disabled={cat.id === toCategoryId}>
                  {cat.name} (Avail: ${avail.toFixed(2)})
                </option>
              );
            })}
          </select>
        </div>

        <div className="field">
          <label htmlFor="move-to" className="field-label">
            To Category
          </label>
          <select
            id="move-to"
            className="select"
            value={toCategoryId}
            onChange={(e) => setToCategoryId(e.target.value)}
          >
            {assignableCategories.map((cat) => {
              const avail = cat.availableCad ?? cat.remainingCad;
              const tag = avail < 0 ? ` — Overspent $${Math.abs(avail).toFixed(2)}` : '';
              return (
                <option key={cat.id} value={cat.id} disabled={cat.id === fromCategoryId}>
                  {cat.name}{tag}
                </option>
              );
            })}
          </select>
        </div>

        <div className="field">
          <label htmlFor="move-amount" className="field-label">
            Amount (CAD)
          </label>
          <div className="input-group">
            <span className="input-group-addon">$</span>
            <input
              id="move-amount"
              type="number"
              step="0.01"
              min="0.01"
              className="input tabular-nums"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          {(deficitCad > 0 || sourceAvailableCad > 0) ? (
            <div className="move-money-quick-chips">
              {deficitCad > 0 ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setAmount(String(deficitCad))}
                >
                  Cover deficit (<MoneyText amount={deficitCad} />)
                </button>
              ) : null}
              {sourceAvailableCad > 0 ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setAmount(String(sourceAvailableCad))}
                >
                  Max available (<MoneyText amount={sourceAvailableCad} />)
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
