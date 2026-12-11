import type { Currency, InvestmentActivityType } from '@shared/types/finance';
import {
  detectDelimiter,
  detectSlashDateOrder,
  normalizeHeaderKey,
  parseDelimitedRows,
  parseFlexibleDate,
  parseLocalizedNumber,
  stripBom,
} from './genericCsvParser.js';

export interface ParsedNbdbRow {
  rowIndex: number;
  accountNumber: string;
  accountDescription: string;
  date: string;
  settlementDate: string | null;
  processingDate: string | null;
  market: string;
  symbol: string | null;
  description: string;
  operationRaw: string;
  activityType: InvestmentActivityType;
  quantity: number | null;
  price: number | null;
  fees: number;
  amount: number;
  currency: Currency;
  settlementBalance: number | null;
  currentBalance: number | null;
}

export interface ParsedNbdbResult {
  formatLabel: string;
  language: 'en' | 'fr';
  delimiter: string;
  rows: ParsedNbdbRow[];
  warnings: string[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isNbdbCsvContent(content: string): boolean {
  const clean = stripBom(content);
  const firstLines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 3);

  for (const line of firstLines) {
    const norm = normalizeHeaderKey(line);
    const isEn =
      (norm.includes('account number') || norm.includes('trade date')) &&
      norm.includes('operation') &&
      (norm.includes('net amount') || norm.includes('settlement date'));
    const isFr =
      (norm.includes('numero de compte') || norm.includes('date de transaction')) &&
      norm.includes('operation') &&
      (norm.includes('montant net') || norm.includes('date de reglement'));
    if (isEn || isFr) {
      return true;
    }
  }
  return false;
}

function mapNbdbOperation(
  rawOp: string,
  description: string,
  netAmount: number | null,
): InvestmentActivityType {
  const op = normalizeHeaderKey(rawOp);
  const desc = normalizeHeaderKey(description);

  if (
    op === 'buy' ||
    op.startsWith('buy ') ||
    op === 'bought' ||
    op === 'achat' ||
    op.startsWith('achat ')
  ) {
    return 'buy';
  }
  if (
    op === 'sell' ||
    op.startsWith('sell ') ||
    op === 'sold' ||
    op === 'vente' ||
    op.startsWith('vente ')
  ) {
    return 'sell';
  }
  if (
    op.includes('dividend') ||
    op.includes('distribution') ||
    op.includes('drip') ||
    op.includes('reinvest')
  ) {
    return 'dividend';
  }
  if (
    op.includes('deposit') ||
    op.includes('depot') ||
    op.includes('contribution') ||
    op.includes('cotisation') ||
    op.includes('transfer in') ||
    op.includes('transfert entrant') ||
    op.includes('virement entrant')
  ) {
    return 'deposit';
  }
  if (
    op.includes('withdrawal') ||
    op.includes('retrait') ||
    op.includes('transfer out') ||
    op.includes('transfert sortant') ||
    op.includes('virement sortant')
  ) {
    return 'withdrawal';
  }
  if (op.includes('fee') || op.includes('frais') || op.includes('commission')) {
    return 'fee';
  }
  if (op.includes('interest') || op.includes('interet')) {
    return 'interest';
  }
  if (op.includes('split') || op.includes('fractionnement')) {
    return 'split';
  }
  if (op.includes('transfer') || op.includes('virement')) {
    if (desc.includes('retrait') || desc.includes('withdrawal')) return 'withdrawal';
    return netAmount !== null && netAmount < 0 ? 'withdrawal' : 'deposit';
  }

  // Secondary check against description if Operation is ambiguous
  if (desc.includes('dividend')) return 'dividend';
  if (desc.includes('interet') || desc.includes('interest')) return 'interest';

  return netAmount !== null && netAmount < 0 ? 'withdrawal' : 'deposit';
}

const CANADIAN_MARKETS = new Set([
  'CA',
  'CAD',
  'CDN',
  'CANADA',
  'CAN',
  'TSX',
  'TSE',
  'TSXV',
  'VENTURE',
  'NEO',
  'XTSE',
  'XTSX',
  'CSE',
  'CN',
  'ALPHA',
]);

const US_MARKETS = new Set([
  'US',
  'USA',
  'USD',
  'NYSE',
  'NASDAQ',
  'AMEX',
  'ARCA',
  'BATS',
  'OTC',
  'OPRA',
  'XNYS',
  'XNAS',
]);

function isCanadianMarket(market: string): boolean {
  const m = market.trim().toUpperCase();
  if (!m) return false;
  if (CANADIAN_MARKETS.has(m)) return true;
  return /\b(TSX|TSXV|CDN|CANADA|NEO|TSE)\b/.test(m);
}

function isUsMarket(market: string): boolean {
  const m = market.trim().toUpperCase();
  if (!m) return false;
  if (US_MARKETS.has(m)) return true;
  return /\b(US|USA|USD|NYSE|NASDAQ|AMEX|ARCA)\b/.test(m);
}

export function normalizeNbdbSymbol(rawSymbol: string | undefined, market: string): string | null {
  if (!rawSymbol) return null;
  let sym = rawSymbol.trim().toUpperCase();
  if (!sym || sym === '-' || sym === '--' || sym === 'N/A') {
    return null;
  }

  // Handle common broker dash notation (e.g. XEQT-T -> XEQT.TO)
  if (sym.endsWith('-T') && !sym.includes('.')) {
    sym = `${sym.slice(0, -2)}.TO`;
  }

  if (isCanadianMarket(market) && !sym.includes('.')) {
    sym = `${sym}.TO`;
  }

  return sym;
}

export function detectNbdbCurrency(market: string, accountDescription: string): Currency {
  if (isUsMarket(market)) return 'USD';
  if (isCanadianMarket(market)) return 'CAD';

  const acctUpper = accountDescription.toUpperCase();
  if (/\b(USD|US)\b|\$US|\(US\)|U\.S\./.test(acctUpper)) {
    return 'USD';
  }
  return 'CAD';
}

export function parseNbdbCsv(content: string): ParsedNbdbResult {
  const clean = stripBom(content);
  const delimiter = detectDelimiter(clean, ['|', ';', ',', '\t']);
  const { rows: rawRows } = parseDelimitedRows(clean, delimiter);
  const warnings: string[] = [];

  if (rawRows.length < 2) {
    return {
      formatLabel: `NBDB 15-Column CSV (${delimiter})`,
      language: 'en',
      delimiter,
      rows: [],
      warnings: ['NBDB CSV file contains no transaction rows.'],
    };
  }

  let headerIdx = 0;
  for (let i = 0; i < Math.min(5, rawRows.length - 1); i += 1) {
    const joined = rawRows[i].map(normalizeHeaderKey).join(' ');
    if (
      (joined.includes('account number') || joined.includes('numero de compte')) &&
      (joined.includes('operation') || joined.includes('symbol') || joined.includes('symbole'))
    ) {
      headerIdx = i;
      break;
    }
  }

  const headers = rawRows[headerIdx].map(normalizeHeaderKey);
  const dataRows = rawRows.slice(headerIdx + 1);

  const isFrench = headers.some((h) =>
    [
      'numero de compte',
      'description du compte',
      'date de transaction',
      'date de reglement',
      'marche',
      'symbole',
      'quantite',
      'montant net',
      'solde courant',
    ].includes(h),
  );

  const findCol = (aliases: string[], fallbackIndex: number): number => {
    for (const alias of aliases) {
      const idx = headers.findIndex((h) => h === alias);
      if (idx !== -1) return idx;
    }
    for (const alias of aliases) {
      const idx = headers.findIndex((h) => h.includes(alias));
      if (idx !== -1) return idx;
    }
    return headers.length >= 15 ? fallbackIndex : -1;
  };

  const col = {
    accountNumber: findCol(['account number', 'numero de compte'], 0),
    accountDescription: findCol(['account description', 'description du compte'], 1),
    tradeDate: findCol(['trade date', 'date de transaction'], 2),
    settlementDate: findCol(['settlement date', 'date de reglement'], 3),
    processingDate: findCol(['processing date', 'date de traitement'], 4),
    market: findCol(['market', 'marche'], 5),
    symbol: findCol(['symbol', 'symbole'], 6),
    description: findCol(['description'], 7),
    operation: findCol(['operation'], 8),
    quantity: findCol(['quantity', 'quantite'], 9),
    price: findCol(['price', 'prix'], 10),
    commission: findCol(['commission'], 11),
    netAmount: findCol(['net amount', 'montant net'], 12),
    settlementBalance: findCol(['balance as at settlement date', 'solde a la date de reglement'], 13),
    currentBalance: findCol(['current balance', 'solde courant'], 14),
  };

  if (col.tradeDate === -1 || col.operation === -1 || col.netAmount === -1) {
    warnings.push('Could not locate required NBDB columns (Trade date, Operation, Net amount).');
    return {
      formatLabel: `NBDB 15-Column CSV (${isFrench ? 'FR' : 'EN'}, ${delimiter})`,
      language: isFrench ? 'fr' : 'en',
      delimiter,
      rows: [],
      warnings,
    };
  }

  const slashOrder = detectSlashDateOrder(
    dataRows.map((r) => r[col.tradeDate] ?? ''),
    isFrench,
  );

  const parsed: ParsedNbdbRow[] = [];
  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i];
    const tradeDate =
      parseFlexibleDate(row[col.tradeDate], slashOrder) ??
      (col.settlementDate !== -1 ? parseFlexibleDate(row[col.settlementDate], slashOrder) : null) ??
      (col.processingDate !== -1 ? parseFlexibleDate(row[col.processingDate], slashOrder) : null);

    if (!tradeDate) continue;

    const accountNumber = col.accountNumber !== -1 ? (row[col.accountNumber] ?? '').trim() : '';
    const accountDescription =
      col.accountDescription !== -1 ? (row[col.accountDescription] ?? '').trim() : '';
    const market = col.market !== -1 ? (row[col.market] ?? '').trim() : '';
    const rawSymbol = col.symbol !== -1 ? (row[col.symbol] ?? '').trim() : '';
    const description =
      col.description !== -1 ? (row[col.description] ?? '').trim() : '';
    const operationRaw = col.operation !== -1 ? (row[col.operation] ?? '').trim() : '';

    const rawQty = col.quantity !== -1 ? parseLocalizedNumber(row[col.quantity]) : null;
    const rawPrice = col.price !== -1 ? parseLocalizedNumber(row[col.price]) : null;
    const rawCommission = col.commission !== -1 ? parseLocalizedNumber(row[col.commission]) : null;
    const rawNet = col.netAmount !== -1 ? parseLocalizedNumber(row[col.netAmount]) : null;
    const settlementBalance =
      col.settlementBalance !== -1 ? parseLocalizedNumber(row[col.settlementBalance]) : null;
    const currentBalance =
      col.currentBalance !== -1 ? parseLocalizedNumber(row[col.currentBalance]) : null;

    const activityType = mapNbdbOperation(operationRaw, description, rawNet);
    const currency = detectNbdbCurrency(market, accountDescription);
    const symbol = normalizeNbdbSymbol(rawSymbol, market);
    const fees = rawCommission !== null ? round2(Math.abs(rawCommission)) : 0;
    const quantity = rawQty !== null && rawQty !== 0 ? Math.abs(rawQty) : null;
    const price = rawPrice !== null && rawPrice !== 0 ? Math.abs(rawPrice) : null;

    let amount: number;
    if (activityType === 'buy') {
      amount =
        rawNet !== null
          ? round2(-Math.abs(rawNet))
          : quantity !== null && price !== null
            ? round2(-(quantity * price + fees))
            : 0;
    } else if (activityType === 'sell') {
      amount =
        rawNet !== null
          ? round2(Math.abs(rawNet))
          : quantity !== null && price !== null
            ? round2(quantity * price - fees)
            : 0;
    } else if (activityType === 'dividend' || activityType === 'deposit' || activityType === 'interest') {
      amount = rawNet !== null ? round2(Math.abs(rawNet)) : 0;
    } else if (activityType === 'withdrawal' || activityType === 'fee') {
      amount = rawNet !== null ? round2(-Math.abs(rawNet)) : 0;
    } else {
      amount = rawNet !== null ? round2(rawNet) : 0;
    }

    parsed.push({
      rowIndex: i + 1,
      accountNumber,
      accountDescription,
      date: tradeDate,
      settlementDate:
        col.settlementDate !== -1 ? parseFlexibleDate(row[col.settlementDate], slashOrder) : null,
      processingDate:
        col.processingDate !== -1 ? parseFlexibleDate(row[col.processingDate], slashOrder) : null,
      market,
      symbol,
      description: description || `${operationRaw}${symbol ? ` ${symbol}` : ''}`.trim() || 'NBDB Activity',
      operationRaw,
      activityType,
      quantity,
      price,
      fees,
      amount,
      currency,
      settlementBalance,
      currentBalance,
    });
  }

  return {
    formatLabel: `NBDB 15-Column CSV (${isFrench ? 'FR' : 'EN'}, ${delimiter === '\t' ? 'TSV' : delimiter})`,
    language: isFrench ? 'fr' : 'en',
    delimiter,
    rows: parsed,
    warnings,
  };
}
