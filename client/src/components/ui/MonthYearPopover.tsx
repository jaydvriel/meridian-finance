import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import './DateRangePopover.css';

export interface MonthYearPopoverProps {
  /** Period string: 'YYYY-MM', 'YYYY', 'YYYY-YTD', or 'YYYY-MM-DD..YYYY-MM-DD' */
  value: string;
  onSelectPeriod: (nextPeriod: string) => void;
  /** Ongoing calendar year used for YTD and the Year tab (defaults to local current year) */
  currentYear?: number;
  /** Current month ('YYYY-MM') selected by the Today button (defaults to local current month) */
  currentMonth?: string;
  ariaLabel?: string;
}

type PickerMode = 'months' | 'year' | 'range';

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

function getTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function isYtdValue(value: string): boolean {
  return /^\d{4}-YTD$/i.test(value);
}

function isYearlyValue(value: string): boolean {
  return /^\d{4}$/.test(value);
}

function parseRangeValue(value: string): { from: string; to: string } | null {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (!match) return null;
  return { from: match[1]!, to: match[2]! };
}

function formatIsoShort(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return SHORT_DATE_FMT.format(new Date(Date.UTC(y, m - 1, d)));
}

function formatTriggerLabel(value: string): string {
  const range = parseRangeValue(value);
  if (range) {
    return range.from === range.to
      ? formatIsoShort(range.from)
      : `${formatIsoShort(range.from)} – ${formatIsoShort(range.to)}`;
  }
  if (isYtdValue(value)) {
    return `${value.slice(0, 4)} YTD`;
  }
  if (isYearlyValue(value)) {
    return `${value} (Full Year)`;
  }
  if (/^\d{4}-\d{2}$/.test(value)) {
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(5, 7));
    if (Number.isFinite(year) && month >= 1 && month <= 12) {
      return `${FULL_MONTHS[month - 1]} ${year}`;
    }
  }
  return value;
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

export function MonthYearPopover({
  value,
  onSelectPeriod,
  currentYear,
  currentMonth: currentMonthProp,
  ariaLabel = 'Select budget period',
}: MonthYearPopoverProps) {
  const todayIso = useMemo(() => getTodayIso(), []);
  const ongoingYear = currentYear ?? Number(todayIso.slice(0, 4));
  const localCurrentMonth = Number(todayIso.slice(5, 7));
  const todayMonthPeriod = currentMonthProp ?? `${ongoingYear}-${pad2(localCurrentMonth)}`;

  const parsedRange = useMemo(() => parseRangeValue(value), [value]);
  const ytdSelected = isYtdValue(value);
  const yearlySelected = isYearlyValue(value);
  const isYearTabValue = ytdSelected || yearlySelected;

  const parsedYear = Number(value.slice(0, 4)) || ongoingYear;
  const parsedMonth = isYearTabValue ? null : Number(value.slice(5, 7)) || null;

  const initialMode: PickerMode = parsedRange ? 'range' : isYearTabValue ? 'year' : 'months';
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PickerMode>(initialMode);
  const [browseYear, setBrowseYear] = useState<number>(parsedYear);
  const [yearPageOffset, setYearPageOffset] = useState<number>(() =>
    computeYearPageOffset(parsedYear, ongoingYear),
  );

  // Calendar range picker state
  const [calYear, setCalYear] = useState<number>(() =>
    parsedRange ? Number(parsedRange.from.slice(0, 4)) || ongoingYear : parsedYear,
  );
  const [calMonth, setCalMonth] = useState<number>(() =>
    parsedRange
      ? Number(parsedRange.from.slice(5, 7)) || localCurrentMonth
      : parsedMonth ?? localCurrentMonth,
  );
  const [pickingStart, setPickingStart] = useState<string | null>(null);
  const [draftFrom, setDraftFrom] = useState<string>(parsedRange?.from ?? '');
  const [draftTo, setDraftTo] = useState<string>(parsedRange?.to ?? '');

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setBrowseYear(parsedYear);
    setYearPageOffset(computeYearPageOffset(parsedYear, ongoingYear));
    setMode(parsedRange ? 'range' : isYearTabValue ? 'year' : 'months');
    setPickingStart(null);
    if (parsedRange) {
      setDraftFrom(parsedRange.from);
      setDraftTo(parsedRange.to);
      const y = Number(parsedRange.from.slice(0, 4));
      const m = Number(parsedRange.from.slice(5, 7));
      if (Number.isFinite(y) && y > 1900) setCalYear(y);
      if (Number.isFinite(m) && m >= 1 && m <= 12) setCalMonth(m);
    } else {
      setDraftFrom('');
      setDraftTo('');
      setCalYear(parsedYear);
      setCalMonth(parsedMonth ?? localCurrentMonth);
    }
  }, [open, parsedYear, parsedMonth, parsedRange, isYearTabValue, localCurrentMonth, ongoingYear]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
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

  const triggerLabel = useMemo(() => formatTriggerLabel(value), [value]);
  const ongoingYtdPeriod = `${ongoingYear}-YTD`;
  const isOngoingYtdActive = ytdSelected && parsedYear === ongoingYear;
  const isTodayActive = value === todayMonthPeriod;

  // Chronological year grid:
  // Page 0 ends with [ongoingYear - 1, YTD, ongoingYear] (the past, this year so far, whole year).
  const { yearRangeLabel, yearCells } = useMemo(() => {
    if (yearPageOffset === 0) {
      const start = ongoingYear - 10;
      const cells: YearGridCell[] = [];
      for (let yr = start; yr <= ongoingYear - 1; yr += 1) {
        cells.push({ kind: 'year', year: yr, key: `y-${yr}` });
      }
      cells.push({ kind: 'ytd', year: ongoingYear, key: `ytd-${ongoingYear}` });
      cells.push({ kind: 'year', year: ongoingYear, key: `y-${ongoingYear}` });
      return { yearRangeLabel: `${start}–${ongoingYear}`, yearCells: cells };
    }
    if (yearPageOffset < 0) {
      const end = ongoingYear - 11 + (yearPageOffset + 1) * 12;
      const start = end - 11;
      const cells: YearGridCell[] = Array.from({ length: 12 }, (_, idx) => {
        const yr = start + idx;
        return { kind: 'year', year: yr, key: `y-${yr}` };
      });
      return { yearRangeLabel: `${start}–${end}`, yearCells: cells };
    }
    const start = ongoingYear + 1 + (yearPageOffset - 1) * 12;
    const end = start + 11;
    const cells: YearGridCell[] = Array.from({ length: 12 }, (_, idx) => {
      const yr = start + idx;
      return { kind: 'year', year: yr, key: `y-${yr}` };
    });
    return { yearRangeLabel: `${start}–${end}`, yearCells: cells };
  }, [yearPageOffset, ongoingYear]);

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

  const stepCalMonth = (delta: number) => {
    const total = calYear * 12 + (calMonth - 1) + delta;
    setCalYear(Math.floor(total / 12));
    setCalMonth((((total % 12) + 12) % 12) + 1);
  };

  const applyRange = (from: string, to: string) => {
    if (!from || !to) return;
    const [orderedFrom, orderedTo] = from <= to ? [from, to] : [to, from];
    onSelectPeriod(`${orderedFrom}..${orderedTo}`);
    setOpen(false);
  };

  const handleCalendarDayClick = (iso: string) => {
    if (!pickingStart) {
      setPickingStart(iso);
      setDraftFrom(iso);
      setDraftTo('');
      return;
    }
    const [orderedFrom, orderedTo] = iso < pickingStart ? [iso, pickingStart] : [pickingStart, iso];
    setDraftFrom(orderedFrom);
    setDraftTo(orderedTo);
    setPickingStart(null);
    applyRange(orderedFrom, orderedTo);
  };

  const activeFrom = draftFrom || parsedRange?.from || '';
  const activeTo = draftTo || parsedRange?.to || '';

  return (
    <div ref={anchorRef} className="date-range-anchor month-year-anchor">
      <button
        type="button"
        className={`input input-sm date-range-trigger has-value${open ? ' is-open' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <Calendar size={14} className="date-range-trigger-icon" aria-hidden="true" />
        <span className="date-range-trigger-label">{triggerLabel}</span>
      </button>

      {open ? (
        <div
          className="date-range-popover"
          role="dialog"
          aria-label="Budget period picker"
        >
          <div className="date-range-popover-top">
            <div className="date-range-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'months'}
                className={`date-range-tab${mode === 'months' ? ' is-active' : ''}`}
                onClick={() => setMode('months')}
              >
                Months
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'year'}
                className={`date-range-tab${mode === 'year' ? ' is-active' : ''}`}
                onClick={() => setMode('year')}
              >
                Year
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'range'}
                className={`date-range-tab${mode === 'range' ? ' is-active' : ''}`}
                onClick={() => setMode('range')}
              >
                Range
              </button>
            </div>
            <button
              type="button"
              className={`date-range-ytd-btn${isTodayActive ? ' is-active' : ''}`}
              onClick={() => {
                onSelectPeriod(todayMonthPeriod);
                setOpen(false);
              }}
              title="View budget for the current month"
            >
              Today
            </button>
          </div>

          {mode === 'months' ? (
            <div className="date-range-months-panel">
              <div className="date-range-year-bar">
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setBrowseYear((y) => y - 1)}
                  aria-label="Previous year"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="date-range-year-label tabular-nums">{browseYear}</span>
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setBrowseYear((y) => y + 1)}
                  aria-label="Next year"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <div className="date-range-months-grid">
                {FULL_MONTHS.map((name, idx) => {
                  const monthNum = idx + 1;
                  const isActive =
                    !isYearTabValue &&
                    !parsedRange &&
                    parsedYear === browseYear &&
                    parsedMonth === monthNum;
                  return (
                    <button
                      key={name}
                      type="button"
                      className={`date-range-month-btn${isActive ? ' is-active' : ''}`}
                      onClick={() => {
                        onSelectPeriod(`${browseYear}-${pad2(monthNum)}`);
                        setOpen(false);
                      }}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : mode === 'year' ? (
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
                          onSelectPeriod(ongoingYtdPeriod);
                          setOpen(false);
                        }}
                        title={`${cell.year} year-to-date`}
                      >
                        YTD
                      </button>
                    );
                  }
                  const isActive = yearlySelected && parsedYear === cell.year;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      className={`date-range-month-btn tabular-nums${isActive ? ' is-active' : ''}`}
                      onClick={() => {
                        onSelectPeriod(String(cell.year));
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
                  const isStart = d.iso === activeFrom;
                  const isEnd = d.iso === activeTo;
                  const isSelected = isStart || isEnd || d.iso === pickingStart;
                  const isInRange =
                    Boolean(activeFrom && activeTo) &&
                    d.iso > activeFrom &&
                    d.iso < activeTo;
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
                    value={activeFrom}
                    onChange={(e) => {
                      const nextFrom = e.target.value;
                      setPickingStart(null);
                      setDraftFrom(nextFrom);
                      if (nextFrom && activeTo && nextFrom <= activeTo) {
                        applyRange(nextFrom, activeTo);
                      }
                    }}
                  />
                </label>
                <label className="date-range-manual-field">
                  <span>To</span>
                  <input
                    type="date"
                    className="input input-sm tabular-nums"
                    value={activeTo}
                    onChange={(e) => {
                      const nextTo = e.target.value;
                      setPickingStart(null);
                      setDraftTo(nextTo);
                      if (activeFrom && nextTo && activeFrom <= nextTo) {
                        applyRange(activeFrom, nextTo);
                      }
                    }}
                  />
                </label>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
