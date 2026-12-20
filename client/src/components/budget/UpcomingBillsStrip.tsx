import { CalendarClock, Check } from 'lucide-react';
import type { RecurringBill } from '@shared/types/api';
import { MoneyText, StatusBadge } from '../ui';
import { formatDate } from '../../utils/format';

export interface UpcomingBillsStripProps {
  items: RecurringBill[];
  totalCad: number;
  markingPaidId: string | null;
  onMarkPaid: (bill: RecurringBill) => void;
}

export function UpcomingBillsStrip({
  items,
  totalCad,
  markingPaidId,
  onMarkPaid,
}: UpcomingBillsStripProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section
      className="card upcoming-14d-section"
      aria-label="Upcoming bills in the next 14 days"
    >
      <div className="card-header">
        <div>
          <h2 className="card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <CalendarClock size={17} aria-hidden="true" />
            <span>Upcoming 14 Days</span>
          </h2>
          <p className="card-subtitle">
            {items.length} {items.length === 1 ? 'bill' : 'bills'} due soon · Total{' '}
            <strong className="tabular-nums">
              <MoneyText amount={totalCad} />
            </strong>
          </p>
        </div>
      </div>

      <div className="card-body">
        <div className="upcoming-14d-strip">
          {items.map((bill) => {
            const days = bill.daysUntilDue ?? 0;
            const isOverdue = Boolean(bill.isOverdue || days < 0);
            const isToday = days === 0;
            const dueBadgeLabel = isOverdue
              ? `Overdue ${Math.abs(days)}d`
              : isToday
                ? 'Due today'
                : `In ${days}d`;
            const isBusy = markingPaidId === bill.id;

            return (
              <div
                key={bill.id}
                className={`upcoming-14d-card${isOverdue ? ' is-overdue' : ''}`}
              >
                <div className="upcoming-14d-card-top">
                  <div className="stack-xs" style={{ minWidth: 0 }}>
                    <span className="upcoming-14d-name">{bill.name}</span>
                    <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                      {formatDate(bill.nextDueDate, 'medium')}
                    </span>
                  </div>
                  <StatusBadge
                    tone={isOverdue ? 'negative' : isToday ? 'warning' : 'neutral'}
                    label={dueBadgeLabel}
                  />
                </div>

                <div className="upcoming-14d-card-bottom">
                  <span className="upcoming-14d-amount tabular-nums">
                    <MoneyText amount={Math.abs(bill.amount)} />
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isBusy}
                    onClick={() => onMarkPaid(bill)}
                    title={`Mark ${bill.name} as paid and advance next due date`}
                  >
                    <Check size={13} aria-hidden="true" />
                    <span>{isBusy ? 'Saving…' : 'Mark Paid'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
