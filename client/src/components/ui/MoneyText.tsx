import type { Currency } from '@shared/types/finance';
import { formatCompactCurrency, formatCurrency } from '../../utils/format';

export interface MoneyTextProps {
  amount: number;
  currency?: Currency | string;
  compact?: boolean;
  signed?: boolean;
  decimals?: number;
  showCurrencyCode?: boolean;
  colorize?: boolean;
  className?: string;
}

export function MoneyText({
  amount,
  currency = 'CAD',
  compact = false,
  signed = false,
  decimals,
  showCurrencyCode = false,
  colorize = false,
  className = '',
}: MoneyTextProps) {
  const formatted = compact
    ? `${signed && amount > 0.000001 ? '+' : ''}${formatCompactCurrency(amount, currency)}`
    : formatCurrency(amount, currency, {
        signed,
        decimals,
        showCurrencyCode,
      });

  const colorClass = colorize
    ? amount > 0.000001
      ? 'text-positive'
      : amount < -0.000001
        ? 'text-negative'
        : ''
    : '';

  const classes = ['money-value', 'tabular-nums', colorClass, className]
    .filter(Boolean)
    .join(' ');

  return <span className={classes}>{formatted}</span>;
}
