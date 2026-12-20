import { ArrowRightLeft, ShieldAlert } from 'lucide-react';
import type { BudgetCategoryStatus } from '@shared/types/api';
import { MoneyText } from '../ui';

export interface ReadyToAssignBarProps {
  readyToAssignCad: number;
  totalAssignedCad: number;
  monthlyNetIncomeCad: number;
  totalRolloverInCad?: number;
  overspentCategories: BudgetCategoryStatus[];
  onOpenMoveMoney: () => void;
  onCoverOverspending: (category: BudgetCategoryStatus) => void;
}

export function ReadyToAssignBar({
  readyToAssignCad,
  totalAssignedCad,
  monthlyNetIncomeCad,
  totalRolloverInCad = 0,
  overspentCategories,
  onOpenMoveMoney,
  onCoverOverspending,
}: ReadyToAssignBarProps) {
  const isOverAssigned = readyToAssignCad < -0.005;
  const isAllAssigned = Math.abs(readyToAssignCad) <= 0.005;
  const toneClass = isOverAssigned
    ? 'is-negative'
    : isAllAssigned
      ? 'is-neutral'
      : 'is-positive';

  const firstOverspent = overspentCategories[0] ?? null;
  const overspentCount = overspentCategories.length;

  return (
    <section
      className={`ready-to-assign-bar ${toneClass}`}
      aria-label="Ready to Assign budget summary"
    >
      <div className="ready-to-assign-main">
        <div className="ready-to-assign-amount-wrap">
          <span className="ready-to-assign-eyebrow">Ready to Assign</span>
          <div className="ready-to-assign-value-row">
            <span className={`ready-to-assign-amount tabular-nums ${toneClass}`}>
              <MoneyText amount={readyToAssignCad} signed={isOverAssigned} />
            </span>
            <span className="ready-to-assign-status-label">
              {isOverAssigned
                ? 'Over-assigned — trim limits or move money'
                : isAllAssigned
                  ? 'Every dollar has a job'
                  : 'Available to assign to categories'}
            </span>
          </div>
        </div>

        <div className="ready-to-assign-meta tabular-nums">
          <span>
            Assigned: <strong><MoneyText amount={totalAssignedCad} /></strong>
            {monthlyNetIncomeCad > 0 ? (
              <span className="text-muted"> of <MoneyText amount={monthlyNetIncomeCad} /></span>
            ) : null}
          </span>
          {totalRolloverInCad > 0 ? (
            <span className="rollover-in-pill">
              +<MoneyText amount={totalRolloverInCad} /> rolled in
            </span>
          ) : null}
        </div>
      </div>

      <div className="ready-to-assign-actions">
        {firstOverspent ? (
          <button
            type="button"
            className="btn btn-sm ready-to-assign-cover-btn"
            onClick={() => onCoverOverspending(firstOverspent)}
            title={`Cover ${firstOverspent.name} overspending`}
          >
            <ShieldAlert size={14} aria-hidden="true" />
            <span>
              Cover Overspending{overspentCount > 1 ? ` (${overspentCount})` : ''}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onOpenMoveMoney}
        >
          <ArrowRightLeft size={14} aria-hidden="true" />
          <span>Move Money</span>
        </button>
      </div>
    </section>
  );
}
