import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  computeDonutSlices,
  getSlicePopOffset,
  type ComputedDonutSlice,
  type DonutSliceInput,
  type SliceVisualState,
} from '../../utils/donutGeometry';
import { formatPct } from '../../utils/format';
import { MoneyText } from '../ui';
import './AllocationDonut.css';

export interface AllocationDonutProps {
  slices: readonly DonutSliceInput[];
  totalCad: number;
  angleKey: string;
  selectedKey: string | null;
  hoveredKey: string | null;
  onHoverKeyChange: (key: string | null) => void;
  onSelectKey: (key: string) => void;
}

interface RipplePulse {
  id: number;
  x: number;
  y: number;
  color: string;
}

export function AllocationDonut({
  slices,
  totalCad,
  angleKey,
  selectedKey,
  hoveredKey,
  onHoverKeyChange,
  onSelectKey,
}: AllocationDonutProps) {
  const [ripple, setRipple] = useState<RipplePulse | null>(null);
  const rippleSeqRef = useRef(0);

  const computedSlices = useMemo(() => computeDonutSlices(slices), [slices]);

  const hasSelection = selectedKey !== null;
  const selectedSlice = useMemo(
    () => (selectedKey ? computedSlices.find((s) => s.key === selectedKey) ?? null : null),
    [computedSlices, selectedKey],
  );
  const hoveredSlice = useMemo(
    () => (hoveredKey ? computedSlices.find((s) => s.key === hoveredKey) ?? null : null),
    [computedSlices, hoveredKey],
  );

  const activeCenterSlice = hoveredSlice ?? selectedSlice;

  const handleActivateSlice = (slice: ComputedDonutSlice) => {
    const willSelect = selectedKey !== slice.key;
    if (willSelect) {
      const pop = getSlicePopOffset(slice, 'selected');
      setRipple({
        id: ++rippleSeqRef.current,
        x: slice.centroidX + pop.x * 0.6,
        y: slice.centroidY + pop.y * 0.6,
        color: slice.color,
      });
    }
    onSelectKey(slice.key);
  };

  const handleWedgeKeyDown = (e: KeyboardEvent<SVGGElement>, slice: ComputedDonutSlice) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleActivateSlice(slice);
    }
  };

  return (
    <div className="alloc-donut-root">
      <svg
        className="alloc-donut-svg"
        viewBox="0 0 220 220"
        role="img"
        aria-label="Portfolio allocation donut chart"
      >
        <g key={angleKey} className="alloc-donut-ring">
          {computedSlices.map((slice) => {
            const isSelected = selectedKey === slice.key;
            const isHovered = hoveredKey === slice.key;

            let visualState: SliceVisualState = 'idle';
            if (isSelected) visualState = 'selected';
            else if (isHovered) visualState = 'hover';
            else if (hasSelection) visualState = 'dimmed';

            const offset = getSlicePopOffset(slice, visualState);
            const stateClass = isSelected
              ? ' is-selected'
              : isHovered
                ? hasSelection
                  ? ' is-hovered is-hovered-over-dim'
                  : ' is-hovered'
                : hasSelection
                  ? ' is-dimmed'
                  : '';

            const styleVars = {
              '--wedge-x': `${offset.x}px`,
              '--wedge-y': `${offset.y}px`,
              '--wedge-scale': String(offset.scale),
              '--slice-color': slice.color,
            } as CSSProperties;

            return (
              <g
                key={slice.key}
                className={`alloc-donut-wedge${stateClass}`}
                style={styleVars}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={`${slice.label}: ${formatPct(slice.pct, false, 1)}${
                  slice.detail ? ` (${slice.detail})` : ''
                }`}
                onClick={() => handleActivateSlice(slice)}
                onKeyDown={(e) => handleWedgeKeyDown(e, slice)}
                onMouseEnter={() => onHoverKeyChange(slice.key)}
                onMouseLeave={() => onHoverKeyChange(null)}
                onFocus={() => onHoverKeyChange(slice.key)}
                onBlur={() => onHoverKeyChange(null)}
              >
                <path d={slice.pathD} fill={slice.color} className="alloc-donut-path" />
              </g>
            );
          })}

          {ripple ? (
            <circle
              key={ripple.id}
              cx={ripple.x}
              cy={ripple.y}
              r={10}
              className="alloc-donut-ripple"
              style={{ '--slice-color': ripple.color } as CSSProperties}
              pointerEvents="none"
              onAnimationEnd={() => {
                setRipple((cur) => (cur?.id === ripple.id ? null : cur));
              }}
            />
          ) : null}
        </g>
      </svg>

      <div className="allocation-donut-center">
        <div
          key={activeCenterSlice ? activeCenterSlice.key : '__total__'}
          className="alloc-center-content"
        >
          {activeCenterSlice ? (
            <>
              <span
                className="alloc-center-slice-label"
                style={{ color: activeCenterSlice.color }}
                title={activeCenterSlice.label}
              >
                {activeCenterSlice.label}
              </span>
              <span className="alloc-center-pct tabular-nums">
                {formatPct(activeCenterSlice.pct, false, 1)}
              </span>
              <span className="alloc-center-subval">
                <MoneyText amount={activeCenterSlice.valueCad} currency="CAD" compact />
              </span>
            </>
          ) : (
            <>
              <span className="allocation-center-label">Total</span>
              <span className="allocation-center-value">
                <MoneyText amount={totalCad} currency="CAD" compact />
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
