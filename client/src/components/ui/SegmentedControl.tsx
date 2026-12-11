import type { ReactNode } from 'react';

export type SegmentDotTone = 'warning' | 'positive' | 'negative' | 'benchmark' | 'neutral';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  badge?: ReactNode;
  dotTone?: SegmentDotTone;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  size = 'md',
  ariaLabel,
  className = '',
}: SegmentedControlProps<T>) {
  const classes = [
    'segmented-control',
    size === 'sm' ? 'segmented-control--sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} role="tablist" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            className={`segmented-option ${active ? 'is-active' : ''}`}
            onClick={() => {
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
          >
            {opt.dotTone ? (
              <span
                className={`dot-indicator dot-indicator--${opt.dotTone}`}
                aria-hidden="true"
              />
            ) : null}
            <span>{opt.label}</span>
            {opt.badge ? <span>{opt.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
