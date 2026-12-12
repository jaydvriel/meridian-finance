import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import './DateRangePopover.css';

export interface MonthYearPopoverProps {
  /** Period string: 'YYYY-MM' (monthly), 'YYYY' (full year), or 'YYYY-YTD' (year-to-date) */
  value: string;
  onSelectPeriod: (nextPeriod: string) => void;
  /** Ongoing calendar year used for the YTD quick option (defaults to local current year) */
  currentYear?: number;
  ariaLabel?: string;
}

type PickerMode = 'months' | 'year';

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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getLocalCurrentYear(): number {
  return new Date().getFullYear();
}

function isYtdValue(value: string): boolean {
  return /^\d{4}-YTD$/i.test(value);
}

function isYearlyValue(value: string): boolean {
  return /^\d{4}$/.test(value);
}

function formatTriggerLabel(value: string): string {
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

export function MonthYearPopover({
  value,
  onSelectPeriod,
  currentYear,
  ariaLabel = 'Select budget month or year',
}: MonthYearPopoverProps) {
  const ongoingYear = currentYear ?? getLocalCurrentYear();
  const ytdSelected = isYtdValue(value);
  const yearlySelected = isYearlyValue(value);
  const isYearTabValue = ytdSelected || yearlySelected;

  const parsedYear = Number(value.slice(0, 4)) || ongoingYear;
  const parsedMonth = isYearTabValue ? null : Number(value.slice(5, 7)) || null;

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PickerMode>(isYearTabValue ? 'year' : 'months');
  const [browseYear, setBrowseYear] = useState<number>(parsedYear);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setBrowseYear(parsedYear);
    setMode(isYearTabValue ? 'year' : 'months');
  }, [open, parsedYear, isYearTabValue]);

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

  // Show a 12-year window aligned to 12-year blocks for quick year-by-year browsing
  const yearStart = Math.floor(browseYear / 12) * 12;
  const yearChoices = useMemo(
    () => Array.from({ length: 12 }, (_, idx) => yearStart + idx),
    [yearStart],
  );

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
            </div>
            <button
              type="button"
              className={`date-range-ytd-btn${isOngoingYtdActive ? ' is-active' : ''}`}
              onClick={() => {
                onSelectPeriod(ongoingYtdPeriod);
                setOpen(false);
              }}
              title={`View ${ongoingYear} year-to-date budget`}
            >
              YTD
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
          ) : (
            <div className="date-range-months-panel">
              <div className="date-range-year-bar">
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setBrowseYear((y) => y - 12)}
                  aria-label="Previous years"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="date-range-year-label tabular-nums">
                  {yearStart}–{yearStart + 11}
                </span>
                <button
                  type="button"
                  className="date-range-nav-btn"
                  onClick={() => setBrowseYear((y) => y + 12)}
                  aria-label="Next years"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <button
                type="button"
                className={`date-range-month-btn date-range-ytd-row${isOngoingYtdActive ? ' is-active' : ''}`}
                onClick={() => {
                  onSelectPeriod(ongoingYtdPeriod);
                  setOpen(false);
                }}
              >
                <span className="tabular-nums">{ongoingYear} YTD</span>
                <span className="date-range-ytd-sub">Year-to-date (Jan 1 – today)</span>
              </button>

              <div className="date-range-months-grid">
                {yearChoices.map((yr) => {
                  const isActive = yearlySelected && parsedYear === yr;
                  return (
                    <button
                      key={yr}
                      type="button"
                      className={`date-range-month-btn tabular-nums${isActive ? ' is-active' : ''}`}
                      onClick={() => {
                        onSelectPeriod(String(yr));
                        setOpen(false);
                      }}
                    >
                      {yr}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
