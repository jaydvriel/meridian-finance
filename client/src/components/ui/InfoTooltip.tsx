import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import './InfoTooltip.css';

export interface InfoTooltipItem {
  label: string;
  description: string;
  dotColor?: string;
}

export const BUCKET_TOOLTIP_ITEMS: InfoTooltipItem[] = [
  {
    label: 'Needs (50% target)',
    dotColor: 'var(--benchmark)',
    description: 'Essential living costs like housing, groceries, utilities, transit, and healthcare.',
  },
  {
    label: 'Wants (30% target)',
    dotColor: 'var(--warning)',
    description: 'Discretionary lifestyle spending such as dining out, travel, shopping, and entertainment.',
  },
  {
    label: 'Savings (20% target)',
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
  const [visible, setVisible] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });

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
  }, [visible, updatePosition, title, description, items]);

  useEffect(() => {
    if (!visible) return;
    const handleScrollOrResize = () => updatePosition();
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [visible, updatePosition]);

  return (
    <span className="info-tooltip-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="info-tooltip-trigger"
        aria-label={ariaLabel}
        aria-expanded={visible}
        onClick={(e) => {
          e.stopPropagation();
          setVisible((prev) => !prev);
        }}
        onMouseEnter={() => setVisible(true)}
        onMouseLeave={() => setVisible(false)}
        onFocus={() => setVisible(true)}
        onBlur={() => setVisible(false)}
      >
        <Info size={14} />
      </button>

      {visible && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popupRef}
              className="info-tooltip-popup"
              role="tooltip"
              style={{
                top: coords.top,
                left: coords.left,
                visibility: coords.ready ? 'visible' : 'hidden',
              }}
            >
              {title ? <div className="info-tooltip-title">{title}</div> : null}
              {description ? <div className="info-tooltip-item-desc">{description}</div> : null}
              {items && items.length > 0 ? (
                <div className="info-tooltip-list">
                  {items.map((item) => (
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
