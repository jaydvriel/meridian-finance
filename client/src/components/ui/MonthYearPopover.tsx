import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import './DateRangePopover.css';

export interface MonthYearPopoverProps {
  /** Period string: either 'YYYY-MM' (monthly) or 'YYYY' (whole year) */
  value: string;
  onSelectPeriod: (nextPeriod: string) => void;
  ariaLabel?: string;
}

type PickerMode = 'monthly' | 'yearly';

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

function getCurrentYearMonth(): { year: number; month: number } {
  const now = new Date();
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  };
}

function formatTriggerLabel(value: string): string {
  if (/^\d{4}$/.test(value)) {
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
  ariaLabel = 'Select budget month or year',
}: MonthYearPopoverProps) {
  const isYearlyValue = /^\d{4}$/.test(value);
  const parsedYear = Number(value.slice(0, 4)) || getCurrentYearMonth().year;
  const parsedMonth = isYearlyValue ? null : Number(value.slice(5, 7)) || null;

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PickerMode>(isYearlyValue ? 'yearly' : 'monthly');
  const [browseYear, setBrowseYear] = useState<number>(parsedYear);

  const anchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setBrowseYear(parsedYear);
    setMode(isYearlyValue ? 'yearly' : 'monthly');
  }, [open, parsedYear, isYearlyValue]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const triggerLabel = useMemo(() => formatTriggerLabel(value), [value]);

  // Show a 12-year window centered around browseYear for quick yearly selection
  const yearStart = Math.floor(browseYear / 12) * 12;
  const yearChoices = useMemo(
    () => Array.from({ length: 12 }, (_, idx) => yearStart + idx),
    [yearStart],
  );

  return (
    <div ref={anchorRef} className="date-range-popover-anchor">
      <button
        type="button"
        className={`date-range-trigger${open ? ' is-open' : ''}`}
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
          <div className="date-range-popover-head">
            <div className="date-range-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'monthly'}
                className={`date-range-tab${mode === 'monthly' ? ' is-active' : ''}`}
                onClick={() => setMode('monthly')}
              >
                Monthly
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'yearly'}
                className={`date-range-tab${mode === 'yearly' ? ' is-active' : ''}`}
                onClick={() => setMode('yearly')}
              >
                Yearly
              </button>
            </div>
            <button
              type="button"
              className="date-range-clear-btn"
              onClick={() => {
                onSelectPeriod(String(browseYear));
                setOpen(false);
              }}
              title={`View full year ${browseYear} budget`}
            >
              Whole {browseYear}
            </button>
          </div>

          {mode === 'monthly' ? (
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
                    !isYearlyValue &&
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

              <div className="date-range-months-grid">
                {yearChoices.map((yr) => {
                  const isActive = isYearlyValue && parsedYear === yr;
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
