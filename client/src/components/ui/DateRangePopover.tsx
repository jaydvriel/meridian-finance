import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import './DateRangePopover.css';

export interface DateRangePopoverProps {
  fromDate: string;
  toDate: string;
  onChangeRange: (fromDate: string, toDate: string) => void;
  defaultYear?: number;
  ariaLabel?: string;
  variant?: 'default' | 'primary';
}

type PopoverTab = 'months' | 'year' | 'range';

const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

const SHORT_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getMonthBounds(year: number, month1to12: number): { from: string; to: string } {
  const daysInMonth = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  const ym = `${year}-${pad2(month1to12)}`;
  return {
    from: `${ym}-01`,
    to: `${ym}-${pad2(daysInMonth)}`,
  };
}

function detectFullMonth(
  fromDate: string,
  toDate: string,
): { year: number; month: number } | null {
  if (!fromDate || !toDate) return null;
  const [yStr, mStr, dStr] = fromDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || day !== 1) return null;
  const bounds = getMonthBounds(year, month);
  return bounds.from === fromDate && bounds.to === toDate ? { year, month } : null;
}

function detectFullYear(fromDate: string, toDate: string): number | null {
  if (!fromDate || !toDate) return null;
  const match = /^(\d{4})-01-01$/.exec(fromDate);
  if (!match) return null;
  const year = Number(match[1]);
  return toDate === `${year}-12-31` ? year : null;
}

function computeYearPageOffset(targetYear: number, ongoingYear: number): number {
  if (targetYear > ongoingYear) {
    return Math.floor((targetYear - ongoingYear - 1) / 12) + 1;
  }
  if (targetYear < ongoingYear - 10) {
    return -Math.floor((ongoingYear - 11 - targetYear) / 12) - 1;
  }
  return 0;
}

type YearGridCell =
  | { kind: 'year'; year: number; key: string }
  | { kind: 'ytd'; year: number; key: string };

function formatTriggerLabel(fromDate: string, toDate: string, todayIso: string): string {
  if (!fromDate && !toDate) return 'All Dates';
  const ongoingYear = Number(todayIso.slice(0, 4));
  if (fromDate === `${ongoingYear}-01-01` && toDate === todayIso) {
    return `${ongoingYear} YTD`;
  }
  const fullYear = detectFullYear(fromDate, toDate);
  if (fullYear !== null) {
    return `${fullYear} (Full Year)`;
  }
  const fullMonth = detectFullMonth(fromDate, toDate);
  if (fullMonth) {
    return `${FULL_MONTHS[fullMonth.month - 1]} ${fullMonth.year}`;
  }
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    return SHORT_DATE_FMT.format(new Date(Date.UTC(y, m - 1, d)));
  };
  if (fromDate && toDate) {
    return fromDate === toDate ? fmt(fromDate) : `${fmt(fromDate)} – ${fmt(toDate)}`;
  }
  if (fromDate) return `From ${fmt(fromDate)}`;
  return `Until ${fmt(toDate)}`;
}

function getTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function DateRangePopover({
  fromDate,
  toDate,
  onChangeRange,
  defaultYear,
  ariaLabel = 'Select date range',
  variant = 'default',
}: DateRangePopoverProps) {
  const todayIso = useMemo(() => getTodayIso(), []);
  const currentYear = defaultYear ?? Number(todayIso.slice(0, 4));
  const currentMonth = Number(todayIso.slice(5, 7));

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PopoverTab>('months');
  const [monthYear, setMonthYear] = useState<number>(() => {
    if (fromDate) return Number(fromDate.slice(0, 4)) || currentYear;
    return currentYear;
  });
  const [yearPageOffset, setYearPageOffset] = useState<number>(() => {
    const y = fromDate ? Number(fromDate.slice(0, 4)) || currentYear : currentYear;
    return computeYearPageOffset(y, currentYear);
  });
  const [calYear, setCalYear] = useState<number>(() => {
    if (fromDate) return Number(fromDate.slice(0, 4)) || currentYear;
    return currentYear;
  });
  const [calMonth, setCalMonth] = useState<number>(() => {
    if (fromDate) return Number(fromDate.slice(5, 7)) || currentMonth;
    return currentMonth;
  });
  const [pickingStart, setPickingStart] = useState<string | null>(null);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(false);

  const activeFullMonth = useMemo(
    () => detectFullMonth(fromDate, toDate),
    [fromDate, toDate],
  );
  const activeFullYear = useMemo(
    () => detectFullYear(fromDate, toDate),
    [fromDate, toDate],
  );
  const isOngoingYtdActive =
    fromDate === `${currentYear}-01-01` && toDate === todayIso;
  const isTodayActive =
    activeFullMonth?.year === currentYear && activeFullMonth?.month === currentMonth;

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    if (fromDate) {
      const y = Number(fromDate.slice(0, 4));
      const m = Number(fromDate.slice(5, 7));
      if (Number.isFinite(y) && y > 1900) {
        setMonthYear(y);
        setYearPageOffset(computeYearPageOffset(y, currentYear));
        setCalYear(y);
      }
      if (Number.isFinite(m) && m >= 1 && m <= 12) {
        setCalMonth(m);
      }
    } else {
      setYearPageOffset(0);
    }
    if (activeFullYear !== null || isOngoingYtdActive) {
      setTab('year');
    } else if (!fromDate && !toDate) {
      setTab('months');
    } else if (activeFullMonth) {
      setTab('months');
    } else {
      setTab('range');
    }
    setPickingStart(null);
  }, [open, fromDate, toDate, currentYear, activeFullYear, activeFullMonth, isOngoingYtdActive]);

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

  // Chronological year grid matching MonthYearPopover:
  // Page 0 ends with [currentYear - 1, YTD, currentYear].
  const { yearRangeLabel, yearCells } = useMemo(() => {
    if (yearPageOffset === 0) {
      const start = currentYear - 10;
      const cells: YearGridCell[] = [];
      for (let yr = start; yr <= currentYear - 1; yr += 1) {
        cells.push({ kind: 'year', year: yr, key: `y-${yr}` });
      }
      cells.push({ kind: 'ytd', year: currentYear, key: `ytd-${currentYear}` });
      cells.push({ kind: 'year', year: currentYear, key: `y-${currentYear}` });
      return { yearRangeLabel: `${start}–${currentYear}`, yearCells: cells };
    }
    if (yearPageOffset < 0) {
      const end = currentYear - 11 + (yearPageOffset + 1) * 12;
      const start = end - 11;
      const cells: YearGridCell[] = Array.from({ length: 12 }, (_, idx) => {
        const yr = start + idx;
        return { kind: 'year', year: yr, key: `y-${yr}` };
      });
      return { yearRangeLabel: `${start}–${end}`, yearCells: cells };
    }
    const start = currentYear + 1 + (yearPageOffset - 1) * 12;
    const end = start + 11;
    const cells: YearGridCell[] = Array.from({ length: 12 }, (_, idx) => {
      const yr = start + idx;
      return { kind: 'year', year: yr, key: `y-${yr}` };
    });
    return { yearRangeLabel: `${start}–${end}`, yearCells: cells };
  }, [yearPageOffset, currentYear]);

  const calendarGrid = useMemo(() => {
    const firstDay = new Date(Date.UTC(calYear, calMonth - 1, 1));
    const leadingBlanks = firstDay.getUTCDay();
    const daysInMonth = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
    const ym = `${calYear}-${pad2(calMonth)}`;
    const days: Array<{ day: number; iso: string }> = [];
    for (let d = 1; d <= daysInMonth; d += 1) {
      days.push({ day: d, iso: `${ym}-${pad2(d)}` });
    }
    return { leadingBlanks, days };
  }, [calYear, calMonth]);

  const handleSelectFullMonth = (month1to12: number) => {
    const { from, to } = getMonthBounds(monthYear, month1to12);
    onChangeRange(from, to);
    setOpen(false);
  };

  const handleCalendarDayClick = (iso: string) => {
    if (!pickingStart) {
      setPickingStart(iso);
      onChangeRange(iso, '');
      return;
    }
    if (iso < pickingStart) {
      onChangeRange(iso, pickingStart);
    } else {
      onChangeRange(pickingStart, iso);
    }
    setPickingStart(null);
    setOpen(false);
  };

  const stepCalMonth = (delta: number) => {
    const total = calYear * 12 + (calMonth - 1) + delta;
    setCalYear(Math.floor(total / 12));
    setCalMonth((((total % 12) + 12) % 12) + 1);
  };

  const hasValue = Boolean(fromDate || toDate);

  return (
    <div
      className={`date-range-anchor${variant === 'primary' ? ' is-primary' : ''}`}
      ref={anchorRef}
    >
      <button
        type="button"
        className={
          variant === 'primary'
            ? `btn btn-primary date-range-trigger date-range-trigger--primary${open ? ' is-open' : ''}${hasValue ? ' has-value' : ''}`
            : `input input-sm date-range-trigger${open ? ' is-open' : ''}${hasValue ? ' has-value' : ''}`
        }
        onClick={() => setOpen((prev) => !prev)}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <Calendar size={14} className="date-range-trigger-icon" aria-hidden="true" />
        <span className="date-range-trigger-label">
          {formatTriggerLabel(fromDate, toDate, todayIso)}
        </span>
      </button>
      {hasValue ? (
        <button
          type="button"
          className="date-range-clear-chip"
          aria-label="Clear dates"
          onClick={(e) => {
            e.stopPropagation();
            setPickingStart(null);
            onChangeRange('', '');
          }}
        >
          <X size={12} />
        </button>
      ) : null}

      {open ? (
        <div className="date-range-popover" role="dialog" aria-label="Date range picker">
          <div className="date-range-popover-top">
            <div className="date-range-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'months'}
                className={`date-range-tab${tab === 'months' ? ' is-active' : ''}`}
                onClick={() => setTab('months')}
              >
                Months
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'year'}
                className={`date-range-tab${tab === 'year' ? ' is-active' : ''}`}
                onClick={() => setTab('year')}
              >
                Year
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'range'}
                className={`date-range-tab${tab === 'range' ? ' is-active' : ''}`}
                onClick={() => setTab('range')}
              >
                Range
              </button>
            </div>
            <button
              type="button"
              className={`date-range-ytd-btn${isTodayActive ? ' is-active' : ''}`}
              onClick={() => {
                const { from, to } = getMonthBounds(currentYear, currentMonth);
                setPickingStart(null);
                onChangeRange(from, to);
                setOpen(false);
              }}
              title="View transactions for the current month"
            >
              Today
            </button>
          </div>

          {tab === 'months' ? (
            <div className="date-range-months-panel">
              <div className="date-range-year-bar">
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setMonthYear((y) => y - 1)}
                  aria-label="Previous year"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="date-range-year-label tabular-nums">{monthYear}</span>
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setMonthYear((y) => y + 1)}
                  aria-label="Next year"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <div className="date-range-months-grid">
                {FULL_MONTHS.map((name, idx) => {
                  const monthNum = idx + 1;
                  const isActive =
                    activeFullMonth?.year === monthYear &&
                    activeFullMonth?.month === monthNum;
                  return (
                    <button
                      key={name}
                      type="button"
                      className={`date-range-month-btn${isActive ? ' is-active' : ''}`}
                      onClick={() => handleSelectFullMonth(monthNum)}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : tab === 'year' ? (
            <div className="date-range-months-panel">
              <div className="date-range-year-bar">
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setYearPageOffset((o) => o - 1)}
                  aria-label="Previous years"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="date-range-year-label tabular-nums">{yearRangeLabel}</span>
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setYearPageOffset((o) => o + 1)}
                  aria-label="Next years"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <div className="date-range-months-grid">
                {yearCells.map((cell) => {
                  if (cell.kind === 'ytd') {
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        className={`date-range-month-btn${isOngoingYtdActive ? ' is-active' : ''}`}
                        onClick={() => {
                          setPickingStart(null);
                          onChangeRange(`${cell.year}-01-01`, todayIso);
                          setOpen(false);
                        }}
                        title={`${cell.year} year-to-date`}
                      >
                        YTD
                      </button>
                    );
                  }
                  const isActive = activeFullYear === cell.year;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      className={`date-range-month-btn tabular-nums${isActive ? ' is-active' : ''}`}
                      onClick={() => {
                        setPickingStart(null);
                        onChangeRange(`${cell.year}-01-01`, `${cell.year}-12-31`);
                        setOpen(false);
                      }}
                    >
                      {cell.year}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="date-range-calendar-panel">
              <div className="date-range-year-bar">
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => stepCalMonth(-1)}
                  aria-label="Previous month"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="date-range-year-label">
                  {FULL_MONTHS[calMonth - 1]} {calYear}
                </span>
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => stepCalMonth(1)}
                  aria-label="Next month"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <div className="date-range-hint">
                {pickingStart
                  ? `Start: ${pickingStart}, click an end date`
                  : 'Click a start date, then an end date'}
              </div>

              <div className="date-range-weekdays">
                {WEEKDAYS.map((wd) => (
                  <span key={wd} className="date-range-weekday">
                    {wd}
                  </span>
                ))}
              </div>

              <div className="date-range-days">
                {Array.from({ length: calendarGrid.leadingBlanks }).map((_, i) => (
                  <span key={`blank-${i}`} className="date-range-day-empty" />
                ))}
                {calendarGrid.days.map((d) => {
                  const isStart = d.iso === fromDate;
                  const isEnd = d.iso === toDate;
                  const isSelected = isStart || isEnd || d.iso === pickingStart;
                  const isInRange =
                    Boolean(fromDate && toDate) &&
                    d.iso > fromDate &&
                    d.iso < toDate;
                  const isToday = d.iso === todayIso;
                  return (
                    <button
                      key={d.iso}
                      type="button"
                      className={[
                        'date-range-day',
                        isToday ? 'is-today' : '',
                        isInRange ? 'is-in-range' : '',
                        isSelected ? 'is-selected' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => handleCalendarDayClick(d.iso)}
                    >
                      {d.day}
                    </button>
                  );
                })}
              </div>

              <div className="date-range-manual-inputs">
                <label className="date-range-manual-field">
                  <span>From</span>
                  <input
                    type="date"
                    className="input input-sm tabular-nums"
                    value={fromDate}
                    onChange={(e) => {
                      setPickingStart(null);
                      onChangeRange(e.target.value, toDate);
                    }}
                  />
                </label>
                <label className="date-range-manual-field">
                  <span>To</span>
                  <input
                    type="date"
                    className="input input-sm tabular-nums"
                    value={toDate}
                    onChange={(e) => {
                      setPickingStart(null);
                      onChangeRange(fromDate, e.target.value);
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          {hasValue ? (
            <div className="date-range-footer">
              <button
                type="button"
                className="date-range-clear-btn"
                onClick={() => {
                  setPickingStart(null);
                  onChangeRange('', '');
                  setOpen(false);
                }}
              >
                Clear (All Dates)
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
