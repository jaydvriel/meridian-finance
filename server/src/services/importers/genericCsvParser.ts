import type { Currency } from '@shared/types/finance';

export interface ParsedTransactionRow {
  rowIndex: number;
  date: string;
  description: string;
  merchant: string;
  amount: number;
  currency: Currency;
  category?: string;
  externalId?: string | null;
}

export interface GenericCsvColumnMapping {
  dateColumn?: string | number;
  descriptionColumn?: string | number;
  merchantColumn?: string | number;
  amountColumn?: string | number;
  debitColumn?: string | number;
  creditColumn?: string | number;
  currencyColumn?: string | number;
  categoryColumn?: string | number;
  dateFormat?: 'auto' | 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY';
  invertAmount?: boolean;
}

export interface ParsedGenericCsvResult {
  formatLabel: string;
  rows: ParsedTransactionRow[];
  warnings: string[];
  headers: string[];
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function normalizeHeaderKey(header: string): string {
  return stripBom(header)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function countUnquotedDelimiter(line: string, delimiter: string): number {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      count += 1;
    }
  }
  return count;
}

export function detectDelimiter(
  content: string,
  candidates: readonly string[] = [';', ',', '\t', '|'],
): string {
  const clean = stripBom(content);
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 10);

  if (lines.length === 0) return ',';

  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => countUnquotedDelimiter(line, delim));
    const headerCount = counts[0] ?? 0;
    if (headerCount === 0) continue;

    // Reward delimiters that appear consistently across lines
    const matchingLines = counts.filter((c) => c === headerCount).length;
    const score = matchingLines * 100 + headerCount;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

export function parseDelimitedRows(content: string, delimiter?: string): {
  delimiter: string;
  rows: string[][];
} {
  const clean = stripBom(content).trim();
  if (!clean) {
    return { delimiter: delimiter ?? ',', rows: [] };
  }

  const resolvedDelimiter = delimiter ?? detectDelimiter(clean);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === resolvedDelimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell !== '')) {
    rows.push(currentRow);
  }

  return { delimiter: resolvedDelimiter, rows };
}

export function parseLocalizedNumber(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  let text = String(raw).trim();
  if (!text || text === '-' || text === '--' || text.toUpperCase() === 'N/A') {
    return null;
  }

  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (text.endsWith('-')) {
    negative = true;
    text = text.slice(0, -1).trim();
  }
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1).trim();
  } else if (text.startsWith('+')) {
    text = text.slice(1).trim();
  }

  // Strip currency codes & symbols
  text = text
    .replace(/\b(CAD|USD|CA|US)\b/gi, '')
    .replace(/[$€£]/g, '')
    .trim();

  const hadSpaceSeparator = /[\s\u00A0\u202F]/.test(text);
  text = text.replace(/[\s\u00A0\u202F]/g, '');
  if (!text) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');

  let normalized = text;
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European/French: 1.234,56
      normalized = text.replace(/\./g, '').replace(',', '.');
    } else {
      // English: 1,234.56
      normalized = text.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const commaCount = (text.match(/,/g) ?? []).length;
    if (commaCount > 1) {
      normalized = text.replace(/,/g, '');
    } else if (!hadSpaceSeparator && /^\d{1,3},\d{3}$/.test(text)) {
      normalized = text.replace(/,/g, '');
    } else {
      normalized = text.replace(',', '.');
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  const signed = negative ? -Math.abs(num) : num;
  return Object.is(signed, -0) ? 0 : signed;
}

export function detectSlashDateOrder(
  rawDates: string[],
  preferDmy: boolean,
): 'DMY' | 'MDY' {
  for (const raw of rawDates) {
    const m = raw.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s.*)?$/);
    if (!m) continue;
    const p1 = Number(m[1]);
    const p2 = Number(m[2]);
    if (p1 > 12) return 'DMY';
    if (p2 > 12) return 'MDY';
  }
  return preferDmy ? 'DMY' : 'MDY';
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function parseFlexibleDate(
  raw: string | null | undefined,
  slashOrder: 'DMY' | 'MDY' = 'DMY',
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // YYYY-MM-DD or YYYY/MM/DD (with optional time)
  const isoMatch = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (!isValidYmd(y, m, d)) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // Compact YYYYMMDD
  const compactMatch = trimmed.match(/^(\d{4})(\d{2})(\d{2})(?:\d{6}.*)?$/);
  if (compactMatch) {
    const y = Number(compactMatch[1]);
    const m = Number(compactMatch[2]);
    const d = Number(compactMatch[3]);
    if (!isValidYmd(y, m, d)) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // DD/MM/YYYY or MM/DD/YYYY (supports '-' or '/')
  const slashMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s.*)?$/);
  if (slashMatch) {
    const p1 = Number(slashMatch[1]);
    const p2 = Number(slashMatch[2]);
    let y = Number(slashMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;

    let month: number;
    let day: number;
    if (p1 > 12) {
      day = p1;
      month = p2;
    } else if (p2 > 12) {
      month = p1;
      day = p2;
    } else if (slashOrder === 'MDY') {
      month = p1;
      day = p2;
    } else {
      day = p1;
      month = p2;
    }

    if (!isValidYmd(y, month, day)) return null;
    return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Fallback native Date parse for textual dates (e.g. "Dec 05, 2026")
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }

  return null;
}

function findColumnIndex(
  normalizedHeaders: string[],
  explicit: string | number | undefined,
  aliases: string[],
): number {
  if (typeof explicit === 'number') {
    return explicit >= 0 && explicit < normalizedHeaders.length ? explicit : -1;
  }
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    const target = normalizeHeaderKey(explicit);
    const idx = normalizedHeaders.findIndex((h) => h === target);
    if (idx !== -1) return idx;
    const partial = normalizedHeaders.findIndex((h) => h.includes(target));
    if (partial !== -1) return partial;
  }
  for (const alias of aliases) {
    const exact = normalizedHeaders.findIndex((h) => h === alias);
    if (exact !== -1) return exact;
  }
  for (const alias of aliases) {
    const partial = normalizedHeaders.findIndex((h) => h.includes(alias));
    if (partial !== -1) return partial;
  }
  return -1;
}

export function cleanMerchantName(description: string): string {
  return description
    .replace(/\s+#\d+.*$/i, '')
    .replace(/\s+\d{4,}.*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64) || 'Imported Transaction';
}

export function parseGenericCsv(
  content: string,
  mapping?: GenericCsvColumnMapping,
): ParsedGenericCsvResult {
  const { delimiter, rows: rawRows } = parseDelimitedRows(content);
  const warnings: string[] = [];

  if (rawRows.length < 2) {
    return {
      formatLabel: 'Generic CSV',
      rows: [],
      warnings: ['CSV file has no data rows.'],
      headers: rawRows[0] ?? [],
    };
  }

  // Skip leading metadata lines if first row only has 1 cell while later rows have multiple
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(5, rawRows.length - 1); i += 1) {
    if (rawRows[i].length >= 3) {
      headerRowIdx = i;
      break;
    }
  }

  const headers = rawRows[headerRowIdx];
  const normalizedHeaders = headers.map(normalizeHeaderKey);
  const dataRows = rawRows.slice(headerRowIdx + 1);

  const dateCol = findColumnIndex(normalizedHeaders, mapping?.dateColumn, [
    'date',
    'transaction date',
    'posting date',
    'posted date',
    'date de transaction',
    'trade date',
  ]);
  const descCol = findColumnIndex(normalizedHeaders, mapping?.descriptionColumn, [
    'description',
    'memo',
    'details',
    'libelle',
    'name',
    'payee',
    'narrative',
  ]);
  const merchCol = findColumnIndex(normalizedHeaders, mapping?.merchantColumn, [
    'merchant',
    'payee',
    'commercant',
  ]);
  const amountCol = findColumnIndex(normalizedHeaders, mapping?.amountColumn, [
    'amount',
    'montant',
    'value',
    'net amount',
  ]);
  const debitCol = findColumnIndex(normalizedHeaders, mapping?.debitColumn, [
    'debit',
    'retrait',
    'withdrawal',
    'outflow',
  ]);
  const creditCol = findColumnIndex(normalizedHeaders, mapping?.creditColumn, [
    'credit',
    'depot',
    'deposit',
    'inflow',
  ]);
  const currencyCol = findColumnIndex(normalizedHeaders, mapping?.currencyColumn, [
    'currency',
    'devise',
  ]);
  const categoryCol = findColumnIndex(normalizedHeaders, mapping?.categoryColumn, [
    'category',
    'categorie',
  ]);

  if (dateCol === -1) {
    warnings.push('Could not auto-detect Date column.');
    return { formatLabel: `Generic CSV (${delimiter === '\t' ? 'TSV' : delimiter})`, rows: [], warnings, headers };
  }
  if (amountCol === -1 && debitCol === -1 && creditCol === -1) {
    warnings.push('Could not auto-detect Amount or Debit/Credit columns.');
    return { formatLabel: `Generic CSV (${delimiter === '\t' ? 'TSV' : delimiter})`, rows: [], warnings, headers };
  }

  const preferDmy =
    mapping?.dateFormat === 'DD/MM/YYYY'
      ? true
      : mapping?.dateFormat === 'MM/DD/YYYY'
        ? false
        : normalizedHeaders.some((h) => h.includes('montant') || h.includes('retrait') || h.includes('depot'));

  const slashOrder: 'DMY' | 'MDY' =
    mapping?.dateFormat === 'DD/MM/YYYY'
      ? 'DMY'
      : mapping?.dateFormat === 'MM/DD/YYYY'
        ? 'MDY'
        : detectSlashDateOrder(
            dataRows.map((r) => r[dateCol] ?? ''),
            preferDmy,
          );

  const parsed: ParsedTransactionRow[] = [];
  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i];
    const date = parseFlexibleDate(row[dateCol], slashOrder);
    if (!date) continue;

    let amount: number | null = null;
    if (amountCol !== -1) {
      amount = parseLocalizedNumber(row[amountCol]);
    } else {
      const debitVal = debitCol !== -1 ? parseLocalizedNumber(row[debitCol]) : null;
      const creditVal = creditCol !== -1 ? parseLocalizedNumber(row[creditCol]) : null;
      if (debitVal !== null || creditVal !== null) {
        amount = (creditVal !== null ? Math.abs(creditVal) : 0) - (debitVal !== null ? Math.abs(debitVal) : 0);
      }
    }

    if (amount === null || !Number.isFinite(amount)) continue;
    if (mapping?.invertAmount) amount = -amount;

    const description =
      (descCol !== -1 ? row[descCol] : '') ||
      (merchCol !== -1 ? row[merchCol] : '') ||
      'Imported Transaction';
    const merchant =
      (merchCol !== -1 && row[merchCol] ? row[merchCol] : '') ||
      cleanMerchantName(description);
    const rawCurr = currencyCol !== -1 ? (row[currencyCol] || '').toUpperCase() : 'CAD';
    const currency: Currency = rawCurr === 'USD' ? 'USD' : 'CAD';
    const category = categoryCol !== -1 && row[categoryCol] ? row[categoryCol].trim() : undefined;

    parsed.push({
      rowIndex: i + 1,
      date,
      description: description.trim(),
      merchant: merchant.trim(),
      amount: Math.round(amount * 100) / 100,
      currency,
      category,
    });
  }

  return {
    formatLabel: `Generic CSV (${delimiter === '\t' ? 'TSV' : delimiter})`,
    rows: parsed,
    warnings,
    headers,
  };
}
