import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import './ScrollCalendarPopover.css';

export interface ScrollCalendarPopoverProps {
  /** Selected date in YYYY-MM-DD format. */
  selectedDate: string;
  /** Reference "today" date in YYYY-MM-DD format. */
  todayDate?: string;
  /** Called when the user clicks a day cell. */
  onSelectDate: (isoDate: string) => void;
  /** Optional accessible label for the calendar trigger button. */
  ariaLabel?: string;
}

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const SELECTED_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

interface MonthModel {
  ym: string;
  year: number;
  month: number;
  label: string;
  leadingBlanks: number;
  days: Array<{ day: number; iso: string; isWeekend: boolean }>;
}

function parseYM(ym: string): { year: number; month: number } {
  const [yStr, mStr] = ym.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
    return { year, month };
  }
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

function buildMonthModel(year: number, month: number): MonthModel {
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const leadingBlanks = firstDay.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days: MonthModel['days'] = [];

  for (let d = 1; d <= daysInMonth; d += 1) {
    const weekday = (leadingBlanks + d - 1) % 7;
    const iso = `${ym}-${String(d).padStart(2, '0')}`;
    days.push({
      day: d,
      iso,
      isWeekend: weekday === 0 || weekday === 6,
    });
  }

  return {
    ym,
    year,
    month,
    label: MONTH_FORMATTER.format(firstDay),
    leadingBlanks,
    days,
  };
}

function formatSelectedHeader(isoDate: string): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return isoDate;
  }
  return SELECTED_FORMATTER.format(new Date(Date.UTC(y, m - 1, d)));
}

export function ScrollCalendarPopover({
  selectedDate,
  todayDate,
  onSelectDate,
  ariaLabel = 'Open calendar',
}: ScrollCalendarPopoverProps) {
  const [open, setOpen] = useState(false);
  const [pastMonths, setPastMonths] = useState(12);
  const [futureMonths, setFutureMonths] = useState(12);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeMonthRef = useRef<HTMLDivElement | null>(null);

  const selectedYM = selectedDate.slice(0, 7);

  // Anchor the rendered range around the selected month when opened
  const [anchorYM, setAnchorYM] = useState(selectedYM);

  useEffect(() => {
    if (open) {
      setAnchorYM(selectedYM);
      setPastMonths(12);
      setFutureMonths(12);
    }
  }, [open, selectedYM]);

  const months = useMemo(() => {
    const base = parseYM(anchorYM);
    const list: MonthModel[] = [];
    for (let offset = -pastMonths; offset <= futureMonths; offset += 1) {
      const { year, month } = addMonths(base.year, base.month, offset);
      list.push(buildMonthModel(year, month));
    }
    return list;
  }, [anchorYM, pastMonths, futureMonths]);

  // Scroll the selected month into view whenever the popover opens
  useEffect(() => {
    if (!open) return;
    const container = scrollRef.current;
    const target = activeMonthRef.current;
    if (container && target) {
      container.scrollTop = Math.max(0, target.offsetTop - 6);
    }
  }, [open, anchorYM]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelectDay = (iso: string) => {
    onSelectDate(iso);
    setOpen(false);
  };

  return (
    <div className="scroll-calendar-anchor" ref={anchorRef}>
      <button
        type="button"
        className={`btn btn-secondary btn-sm btn-icon scroll-calendar-trigger${open ? ' is-open' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Select day (${selectedDate})`}
      >
        <Calendar size={15} />
      </button>

      {open ? (
        <div className="scroll-calendar-popover" role="dialog" aria-label="Calendar day picker">
          <div className="scroll-calendar-header">
            <span className="scroll-calendar-selected-label">
              {formatSelectedHeader(selectedDate)}
            </span>
            {todayDate ? (
              <button
                type="button"
                className="scroll-calendar-today-btn"
                onClick={() => handleSelectDay(todayDate)}
              >
                Today
              </button>
            ) : null}
          </div>

          <div className="scroll-calendar-weekdays" aria-hidden="true">
            {WEEKDAYS.map((wd) => (
              <span key={wd} className="scroll-calendar-weekday">
                {wd}
              </span>
            ))}
          </div>

          <div className="scroll-calendar-scroll" ref={scrollRef}>
            <button
              type="button"
              className="scroll-calendar-range-btn"
              onClick={() => setPastMonths((n) => n + 12)}
            >
              Load earlier months
            </button>

            {months.map((m) => {
              const isActiveMonth = m.ym === selectedYM;
              return (
                <div
                  key={m.ym}
                  className="scroll-calendar-month"
                  ref={isActiveMonth ? activeMonthRef : undefined}
                >
                  <div
                    className={`scroll-calendar-month-title${isActiveMonth ? ' is-active-month' : ''}`}
                  >
                    <span>{m.label}</span>
                  </div>

                  <div className="scroll-calendar-days">
                    {Array.from({ length: m.leadingBlanks }).map((_, idx) => (
                      <span key={`blank-${m.ym}-${idx}`} className="scroll-calendar-day-empty" />
                    ))}

                    {m.days.map((d) => {
                      const isSelected = d.iso === selectedDate;
                      const isToday = todayDate ? d.iso === todayDate : false;
                      return (
                        <button
                          key={d.iso}
                          type="button"
                          className={[
                            'scroll-calendar-day',
                            d.isWeekend ? 'is-weekend' : '',
                            isToday ? 'is-today' : '',
                            isSelected ? 'is-selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => handleSelectDay(d.iso)}
                          aria-label={d.iso}
                          aria-pressed={isSelected}
                        >
                          {d.day}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              className="scroll-calendar-range-btn"
              onClick={() => setFutureMonths((n) => n + 12)}
            >
              Load later months
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
