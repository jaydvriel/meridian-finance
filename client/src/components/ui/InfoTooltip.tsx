import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import type { BudgetSplitConfig } from '@shared/types/finance';
import { useOptionalApp } from '../../context/AppContext';
import { DEFAULT_BUDGET_SPLIT, formatSplitLabel } from '../../utils/budgetSplit';
import './InfoTooltip.css';

export interface InfoTooltipItem {
  label: string;
  description: string;
  dotColor?: string;
}

export function buildBucketTooltipItems(split: BudgetSplitConfig = DEFAULT_BUDGET_SPLIT): InfoTooltipItem[] {
  return [
    {
      label: `Needs (${split.needs}% target)`,
      dotColor: 'var(--benchmark)',
      description: 'Essential living costs like housing, groceries, utilities, transit, and healthcare.',
    },
    {
      label: `Wants (${split.wants}% target)`,
      dotColor: 'var(--warning)',
      description: 'Discretionary lifestyle spending such as dining out, travel, shopping, and entertainment.',
    },
    {
      label: `Savings (${split.savings}% target)`,
      dotColor: 'var(--positive)',
      description: 'Contributions to savings goals, emergency reserves, TFSA/RRSP/FHSA, and investments.',
    },
    {
      label: 'Income',
      dotColor: 'var(--accent-primary)',
      description: 'Paycheques, dividends, and other incoming cash flow.',
    },
    {
      label: 'Transfer',
      dotColor: 'var(--text-muted)',
      description: 'Internal money movement between your own accounts (excluded from spending & income).',
    },
  ];
}

export const BUCKET_TOOLTIP_ITEMS: InfoTooltipItem[] = buildBucketTooltipItems(DEFAULT_BUDGET_SPLIT);

export const TRANSFER_TOOLTIP_ITEMS: InfoTooltipItem[] = [
  {
    label: 'Paired',
    dotColor: 'var(--benchmark)',
    description:
      'Internal transfer automatically matched to its opposite leg in another account (e.g. chequing to TFSA or credit card payment).',
  },
  {
    label: 'Transfer',
    dotColor: 'var(--text-secondary)',
    description:
      'Manually marked internal transfer without a linked counterpart transaction. Excluded from spending & income.',
  },
  {
    label: 'Standard',
    dotColor: 'var(--positive)',
    description:
      'Regular income or expense transaction included in your budget, cash-flow, and 50/30/20 calculations.',
  },
];

export const AUDIT_TOOLTIP_ITEMS: InfoTooltipItem[] = [
  {
    label: 'Remove',
    dotColor: 'var(--negative)',
    description:
      'Flag charges or subscriptions you want to cancel or cut next month.',
  },
  {
    label: 'Review',
    dotColor: 'var(--warning)',
    description:
      'Mark purchases to double-check later (unexpected amount, unfamiliar merchant, or optional spend).',
  },
  {
    label: 'Okay',
    dotColor: 'var(--positive)',
    description:
      'Confirm the transaction is expected and approved with no action needed.',
  },
];

export interface InfoTooltipProps {
  /** Accessible label for the info icon button. */
  ariaLabel: string;
  /** Optional heading inside the popup. */
  title?: string;
  /** Structured key/value explanation items. */
  items?: InfoTooltipItem[];
  /** Optional free-form text/content. */
  description?: ReactNode;
  /** Horizontal alignment relative to the icon. */
  align?: 'left' | 'center' | 'right';
  /** Vertical placement relative to the icon. */
  placement?: 'top' | 'bottom';
}

export function InfoTooltip({
  ariaLabel,
  title,
  items,
  description,
  align = 'left',
  placement = 'bottom',
}: InfoTooltipProps) {
  const app = useOptionalApp();
  const budgetSplit = app?.budgetSplit ?? DEFAULT_BUDGET_SPLIT;

  const resolvedItems = useMemo(() => {
    if (!items || items.length === 0) return items;
    const dynamicBuckets = buildBucketTooltipItems(budgetSplit);
    const splitCompact = formatSplitLabel(budgetSplit).replace(/ \/ /g, '/');
    return items.map((item) => {
      if (item === BUCKET_TOOLTIP_ITEMS[0]) return dynamicBuckets[0];
      if (item === BUCKET_TOOLTIP_ITEMS[1]) return dynamicBuckets[1];
      if (item === BUCKET_TOOLTIP_ITEMS[2]) return dynamicBuckets[2];
      if (item === BUCKET_TOOLTIP_ITEMS[3]) return dynamicBuckets[3];
      if (item === BUCKET_TOOLTIP_ITEMS[4]) return dynamicBuckets[4];
      if (item === TRANSFER_TOOLTIP_ITEMS[2]) {
        return {
          ...item,
          description: `Regular income or expense transaction included in your budget, cash-flow, and ${splitCompact} calculations.`,
        };
      }
      return item;
    });
  }, [budgetSplit, items]);

  const [visible, setVisible] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openTooltip = useCallback(() => {
    clearCloseTimer();
    setVisible(true);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setVisible(false);
    }, 140);
  }, [clearCloseTimer]);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, [clearCloseTimer]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const nextTarget = event.relatedTarget as Node | null;
      if (
        nextTarget &&
        (triggerRef.current?.contains(nextTarget) || popupRef.current?.contains(nextTarget))
      ) {
        return;
      }
      scheduleClose();
    },
    [scheduleClose],
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const popup = popupRef.current;
    if (!trigger || !popup) return;

    const margin = 12;
    const gap = 8;
    const rect = trigger.getBoundingClientRect();
    const popWidth = popup.offsetWidth || Math.min(300, window.innerWidth - margin * 2);
    const popHeight = popup.offsetHeight || 120;

    let left: number;
    if (align === 'right') {
      left = rect.right - popWidth;
    } else if (align === 'center') {
      left = rect.left + rect.width / 2 - popWidth / 2;
    } else {
      left = rect.left;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - popWidth - margin));

    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let resolvedPlacement = placement;
    if (placement === 'bottom' && spaceBelow < popHeight + gap && spaceAbove > spaceBelow) {
      resolvedPlacement = 'top';
    } else if (placement === 'top' && spaceAbove < popHeight + gap && spaceBelow > spaceAbove) {
      resolvedPlacement = 'bottom';
    }

    let top =
      resolvedPlacement === 'top' ? rect.top - popHeight - gap : rect.bottom + gap;
    top = Math.max(margin, Math.min(top, window.innerHeight - popHeight - margin));

    setCoords({ top, left, ready: true });
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!visible) {
      setCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    updatePosition();
  }, [visible, updatePosition, title, description, resolvedItems]);

  useEffect(() => {
    if (!visible) return undefined;
    const handleScrollOrResize = () => updatePosition();
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (triggerRef.current?.contains(target) || popupRef.current?.contains(target))
      ) {
        return;
      }
      clearCloseTimer();
      setVisible(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearCloseTimer();
        setVisible(false);
      }
    };
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [visible, updatePosition, clearCloseTimer]);

  return (
    <span className="info-tooltip-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="info-tooltip-trigger"
        data-no-blur-gate="true"
        aria-label={ariaLabel}
        aria-expanded={visible}
        onClick={(e) => {
          e.stopPropagation();
          clearCloseTimer();
          setVisible((prev) => !prev);
        }}
        onMouseEnter={openTooltip}
        onMouseLeave={scheduleClose}
        onFocus={openTooltip}
        onBlur={handleBlur}
      >
        <Info size={14} />
      </button>

      {visible && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popupRef}
              className="info-tooltip-popup info-tooltip-popover"
              role="tooltip"
              style={{
                top: coords.top,
                left: coords.left,
                visibility: coords.ready ? 'visible' : 'hidden',
                pointerEvents: 'auto',
              }}
              onMouseEnter={openTooltip}
              onMouseLeave={scheduleClose}
              onBlur={handleBlur}
              onClick={(e) => e.stopPropagation()}
            >
              {title ? <div className="info-tooltip-title">{title}</div> : null}
              {description ? <div className="info-tooltip-item-desc">{description}</div> : null}
              {resolvedItems && resolvedItems.length > 0 ? (
                <div className="info-tooltip-list">
                  {resolvedItems.map((item) => (
                    <div key={item.label} className="info-tooltip-item">
                      <span className="info-tooltip-item-label">
                        {item.dotColor ? (
                          <span
                            className="info-tooltip-dot"
                            style={{ backgroundColor: item.dotColor }}
                          />
                        ) : null}
                        <span>{item.label}</span>
                      </span>
                      <span className="info-tooltip-item-desc">{item.description}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

