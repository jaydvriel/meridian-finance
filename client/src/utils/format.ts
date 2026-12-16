import type {
  AccountClass,
  AccountSubtype,
  Currency,
  HoldingAssetClass,
  PayFrequency,
  RecurringCadence,
  TransactionBucket,
} from '@shared/types/finance';

export interface FormatCurrencyOptions {
  signed?: boolean;
  decimals?: number;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  showCurrencyCode?: boolean;
}

export function formatCurrency(
  amount: number,
  currency: Currency | string = 'CAD',
  options: FormatCurrencyOptions = {},
): string {
  if (!Number.isFinite(amount)) return '—';

  const clean = Math.abs(amount) < 0.000001 ? 0 : amount;
  const minDigits = options.decimals ?? options.minimumFractionDigits ?? 2;
  const maxDigits = options.decimals ?? options.maximumFractionDigits ?? 2;
  const code = (currency || 'CAD').toUpperCase();

  let formattedAbs: string;
  try {
    formattedAbs = new Intl.NumberFormat('en-CA', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    }).format(Math.abs(clean));
  } catch {
    formattedAbs = new Intl.NumberFormat('en-CA', {
      style: 'currency',
      currency: 'CAD',
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    }).format(Math.abs(clean));
  }

  let result = clean < 0 ? `-${formattedAbs}` : formattedAbs;
  if (options.signed && clean > 0) {
    result = `+${formattedAbs}`;
  }

  if (options.showCurrencyCode && !result.includes(code)) {
    result = `${result} ${code}`;
  }

  return result;
}

export function formatCompactCurrency(
  amount: number,
  currency: Currency | string = 'CAD',
): string {
  if (!Number.isFinite(amount)) return '—';

  const clean = Math.abs(amount) < 0.000001 ? 0 : amount;
  const code = (currency || 'CAD').toUpperCase();
  const abs = Math.abs(clean);

  if (abs < 1000) {
    return formatCurrency(clean, code, { decimals: 0 });
  }

  let formattedAbs: string;
  try {
    formattedAbs = new Intl.NumberFormat('en-CA', {
      style: 'currency',
      currency: code,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(abs);
  } catch {
    formattedAbs = new Intl.NumberFormat('en-CA', {
      style: 'currency',
      currency: 'CAD',
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(abs);
  }

  return clean < 0 ? `-${formattedAbs}` : formattedAbs;
}

export function formatPct(pct: number, signed = false, decimals = 2): string {
  if (!Number.isFinite(pct)) return '—';
  const clean = Math.abs(pct) < 1e-9 ? 0 : pct;
  const absFormatted = Math.abs(clean).toFixed(decimals);
  if (clean < 0) return `-${absFormatted}%`;
  if (signed && clean > 0) return `+${absFormatted}%`;
  return `${absFormatted}%`;
}

export function formatNumber(n: number, decimals?: number): string {
  if (!Number.isFinite(n)) return '—';
  const clean = Math.abs(n) < 1e-9 ? 0 : n;
  return new Intl.NumberFormat('en-CA', {
    minimumFractionDigits: decimals ?? 0,
    maximumFractionDigits: decimals ?? 2,
  }).format(clean);
}

export type DateFormatStyle = 'short' | 'medium' | 'long' | 'month' | 'iso';

export function formatDate(iso: string | null | undefined, style: DateFormatStyle = 'medium'): string {
  if (!iso) return '—';

  const trimmed = iso.trim();
  if (style === 'iso') {
    return trimmed.slice(0, 10);
  }

  // Handle YYYY-MM safely
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [year, month] = trimmed.split('-').map(Number);
    const d = new Date(Date.UTC(year, month - 1, 15));
    return new Intl.DateTimeFormat('en-CA', {
      month: style === 'short' ? 'short' : 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d);
  }

  // Handle YYYY-MM-DD safely without local timezone day shift
  let date: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  } else {
    date = new Date(trimmed);
  }

  if (Number.isNaN(date.getTime())) return iso;

  if (style === 'month') {
    return new Intl.DateTimeFormat('en-CA', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  if (style === 'short') {
    return new Intl.DateTimeFormat('en-CA', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  if (style === 'long') {
    return new Intl.DateTimeFormat('en-CA', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  return new Intl.DateTimeFormat('en-CA', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function extractIsoYear(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  const prefixMatch = /^(\d{4})/.exec(trimmed);
  if (prefixMatch) {
    return Number(prefixMatch[1]);
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d.getUTCFullYear();
}

export function seriesSpansMultipleYears(
  dates: readonly (string | null | undefined)[],
): boolean {
  let firstYear: number | null = null;
  for (const d of dates) {
    const yr = extractIsoYear(d);
    if (yr === null) continue;
    if (firstYear === null) {
      firstYear = yr;
    } else if (yr !== firstYear) {
      return true;
    }
  }
  return false;
}

export function formatChartAxisDate(
  iso: string | null | undefined,
  includeYear: boolean,
): string {
  return formatDate(iso, includeYear ? 'medium' : 'short');
}

const SUBTYPE_LABELS: Record<string, string> = {
  chequing: 'Chequing',
  savings: 'Savings',
  credit_card: 'Credit Card',
  tfsa: 'TFSA',
  rrsp: 'RRSP',
  fhsa: 'FHSA',
  non_reg: 'Non-Registered',
  resp: 'RESP',
  mortgage: 'Mortgage',
  loan: 'Loan',
  loc: 'Line of Credit',
  property: 'Property',
  other: 'Other',
  nbc: 'National Bank',
  nbdb: 'National Bank Direct Brokerage',
};

export function getSubtypeLabel(subtype: AccountSubtype | string): string {
  const key = subtype.trim().toLowerCase();
  if (SUBTYPE_LABELS[key]) return SUBTYPE_LABELS[key];
  return subtype
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const ACCOUNT_CLASS_LABELS: Record<AccountClass, string> = {
  banking: 'Banking',
  credit: 'Credit',
  investment: 'Investments',
  liability: 'Liabilities',
  asset: 'Assets',
};

export function getAccountClassLabel(cls: AccountClass | string): string {
  if (cls in ACCOUNT_CLASS_LABELS) {
    return ACCOUNT_CLASS_LABELS[cls as AccountClass];
  }
  return cls.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const BUCKET_LABELS: Record<TransactionBucket, string> = {
  needs: 'Needs',
  wants: 'Wants',
  savings: 'Savings',
  income: 'Income',
  transfer: 'Transfer',
};

export function getBucketLabel(bucket: TransactionBucket | string): string {
  if (bucket in BUCKET_LABELS) {
    return BUCKET_LABELS[bucket as TransactionBucket];
  }
  return bucket;
}

const ASSET_CLASS_LABELS: Record<HoldingAssetClass, string> = {
  equity: 'Equities',
  fixed_income: 'Fixed Income',
  cash_equiv: 'Cash & Equiv.',
  reit: 'Real Estate',
  crypto: 'Crypto',
  other: 'Other',
};

export function getAssetClassLabel(cls: HoldingAssetClass | string): string {
  if (cls in ASSET_CLASS_LABELS) {
    return ASSET_CLASS_LABELS[cls as HoldingAssetClass];
  }
  return cls;
}

const PAY_FREQUENCY_LABELS: Record<PayFrequency, string> = {
  weekly: 'Weekly (52/yr)',
  biweekly: 'Bi-weekly (26/yr)',
  semimonthly: 'Semi-monthly (24/yr)',
  monthly: 'Monthly (12/yr)',
};

export function getPayFrequencyLabel(freq: PayFrequency | string): string {
  if (freq in PAY_FREQUENCY_LABELS) {
    return PAY_FREQUENCY_LABELS[freq as PayFrequency];
  }
  return freq;
}

const CADENCE_LABELS: Record<RecurringCadence, string> = {
  weekly: 'Weekly',
  biweekly: 'Bi-weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Annual',
};

export function getCadenceLabel(cadence: RecurringCadence | string): string {
  if (cadence in CADENCE_LABELS) {
    return CADENCE_LABELS[cadence as RecurringCadence];
  }
  return cadence;
}
