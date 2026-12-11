import crypto from 'node:crypto';
import type { Currency, ImportSourceType } from '@shared/types/finance';
import {
  cleanMerchantName,
  detectSlashDateOrder,
  normalizeHeaderKey,
  parseDelimitedRows,
  parseFlexibleDate,
  parseLocalizedNumber,
  stripBom,
  type ParsedTransactionRow,
} from './genericCsvParser.js';

export interface ParsedNbcResult {
  sourceType: Extract<ImportSourceType, 'nbc_csv' | 'nbc_ofx'>;
  formatLabel: string;
  currency: Currency;
  accountInfo?: {
    bankId?: string;
    accountId?: string;
    accountType?: string;
  };
  rows: ParsedTransactionRow[];
  warnings: string[];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

function extractTagValue(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}>([^<]*)`, 'i');
  const match = block.match(re);
  if (!match) return null;
  const decoded = decodeXmlEntities(match[1]).replace(/\s+/g, ' ').trim();
  return decoded.length > 0 ? decoded : null;
}

export function isOfxContent(content: string): boolean {
  const head = stripBom(content).slice(0, 2000).toUpperCase();
  return (
    head.includes('OFXHEADER:') ||
    head.includes('<OFX>') ||
    head.includes('<STMTTRN>') ||
    head.includes('<BANKMSGSRSV1>') ||
    head.includes('<CREDITCARDMSGSRSV1>')
  );
}

export function parseNbcOfx(content: string): ParsedNbcResult {
  const clean = stripBom(content);
  const warnings: string[] = [];

  const curdef = extractTagValue(clean, 'CURDEF');
  const currency: Currency = curdef?.toUpperCase() === 'USD' ? 'USD' : 'CAD';

  const bankAcctBlock =
    clean.match(/<BANKACCTFROM>([\s\S]*?)(?:<\/BANKACCTFROM>|<BANKTRANLIST>)/i)?.[1] ??
    clean.match(/<CCACCTFROM>([\s\S]*?)(?:<\/CCACCTFROM>|<BANKTRANLIST>)/i)?.[1] ??
    '';

  const bankId = extractTagValue(bankAcctBlock, 'BANKID') ?? undefined;
  const accountId = extractTagValue(bankAcctBlock, 'ACCTID') ?? undefined;
  const accountType = extractTagValue(bankAcctBlock, 'ACCTTYPE') ?? undefined;

  const blockRegex =
    /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|<\/CCSTMTRS>|$)/gi;
  const rows: ParsedTransactionRow[] = [];
  const seenFitIds = new Set<string>();

  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = blockRegex.exec(clean)) !== null) {
    idx += 1;
    const block = match[1];
    const dtRaw = extractTagValue(block, 'DTPOSTED') ?? extractTagValue(block, 'DTUSER');
    const amtRaw = extractTagValue(block, 'TRNAMT');
    const trnType = extractTagValue(block, 'TRNTYPE');
    const fitIdRaw = extractTagValue(block, 'FITID');
    const nameRaw = extractTagValue(block, 'NAME');
    const memoRaw = extractTagValue(block, 'MEMO');

    const date = parseFlexibleDate(dtRaw, 'DMY');
    const amount = parseLocalizedNumber(amtRaw);
    if (!date || amount === null) {
      warnings.push(`Skipped OFX transaction block #${idx}: invalid date or amount.`);
      continue;
    }

    const name = nameRaw ?? '';
    const memo = memoRaw ?? '';
    let description = name;
    if (memo && !name.toLowerCase().includes(memo.toLowerCase())) {
      description = name ? `${name} - ${memo}` : memo;
    }
    if (!description) {
      description = trnType || 'NBC Transaction';
    }

    const merchant = name ? cleanMerchantName(name) : cleanMerchantName(description);

    // Deterministic FITID handling (supports explicit FITID or deterministic hash if omitted)
    let externalId: string;
    if (fitIdRaw) {
      externalId = `ofx:${fitIdRaw}`;
      if (seenFitIds.has(externalId)) {
        warnings.push(`Duplicate FITID ${fitIdRaw} found inside OFX file; keeping distinct occurrence.`);
        externalId = `ofx:${fitIdRaw}#${idx}`;
      }
      seenFitIds.add(externalId);
    } else {
      const hash = crypto
        .createHash('sha256')
        .update(`${accountId ?? ''}|${date}|${amount.toFixed(2)}|${description}`)
        .digest('hex')
        .slice(0, 24);
      externalId = `ofx:${hash}`;
    }

    rows.push({
      rowIndex: idx,
      date,
      description,
      merchant,
      amount: Math.round(amount * 100) / 100,
      currency,
      externalId,
    });
  }

  if (rows.length === 0) {
    warnings.push('No <STMTTRN> blocks were parsed from the OFX/QFX file.');
  }

  return {
    sourceType: 'nbc_ofx',
    formatLabel: 'National Bank OFX / QFX',
    currency,
    accountInfo: { bankId, accountId, accountType },
    rows,
    warnings,
  };
}

export function parseNbcCsv(content: string): ParsedNbcResult {
  const { delimiter, rows: rawRows } = parseDelimitedRows(content);
  const warnings: string[] = [];

  if (rawRows.length < 2) {
    return {
      sourceType: 'nbc_csv',
      formatLabel: 'National Bank CSV',
      currency: 'CAD',
      rows: [],
      warnings: ['NBC CSV file has no transaction rows.'],
    };
  }

  let headerIdx = 0;
  for (let i = 0; i < Math.min(5, rawRows.length - 1); i += 1) {
    const joined = rawRows[i].map(normalizeHeaderKey).join(' ');
    if (joined.includes('date') && (joined.includes('description') || joined.includes('libelle') || joined.includes('details'))) {
      headerIdx = i;
      break;
    }
  }

  const headers = rawRows[headerIdx].map(normalizeHeaderKey);
  const dataRows = rawRows.slice(headerIdx + 1);

  const findCol = (aliases: string[]): number => {
    for (const a of aliases) {
      const idx = headers.findIndex((h) => h === a);
      if (idx !== -1) return idx;
    }
    for (const a of aliases) {
      const idx = headers.findIndex((h) => h.includes(a));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const dateCol = findCol([
    'date',
    'date de transaction',
    'date d operation',
    'date operation',
    'transaction date',
    'posting date',
  ]);
  const descCol = findCol([
    'description',
    'details',
    'libelle',
    'memo',
    'payee',
  ]);
  const debitCol = findCol([
    'retrait',
    'retraits',
    'debit',
    'debits',
    'withdrawal',
    'withdrawals',
    'sortie',
  ]);
  const creditCol = findCol([
    'depot',
    'depots',
    'credit',
    'credits',
    'deposit',
    'deposits',
    'entree',
  ]);
  const amountCol = findCol(['montant', 'amount', 'valeur', 'value']);
  const categoryCol = findCol(['categorie', 'category']);
  const currencyCol = findCol(['devise', 'currency']);

  const isFrench = headers.some((h) =>
    ['retrait', 'retraits', 'depot', 'depots', 'montant', 'solde', 'date de transaction', 'categorie'].includes(h),
  );

  if (dateCol === -1 || (amountCol === -1 && debitCol === -1 && creditCol === -1)) {
    warnings.push('Could not identify NBC CSV Date or Amount/Debit/Credit columns.');
    return {
      sourceType: 'nbc_csv',
      formatLabel: `National Bank CSV (${isFrench ? 'FR' : 'EN'}, ${delimiter === '\t' ? 'TSV' : delimiter})`,
      currency: 'CAD',
      rows: [],
      warnings,
    };
  }

  const slashOrder = detectSlashDateOrder(
    dataRows.map((r) => r[dateCol] ?? ''),
    isFrench,
  );

  const parsed: ParsedTransactionRow[] = [];
  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i];
    const date = parseFlexibleDate(row[dateCol], slashOrder);
    if (!date) continue;

    let amount: number | null = null;
    if (debitCol !== -1 || creditCol !== -1) {
      const debitVal = debitCol !== -1 ? parseLocalizedNumber(row[debitCol]) : null;
      const creditVal = creditCol !== -1 ? parseLocalizedNumber(row[creditCol]) : null;
      if (debitVal !== null || creditVal !== null) {
        amount = (creditVal !== null ? Math.abs(creditVal) : 0) - (debitVal !== null ? Math.abs(debitVal) : 0);
      } else if (amountCol !== -1) {
        amount = parseLocalizedNumber(row[amountCol]);
      }
    } else if (amountCol !== -1) {
      amount = parseLocalizedNumber(row[amountCol]);
    }

    if (amount === null || !Number.isFinite(amount)) continue;

    const description =
      (descCol !== -1 ? row[descCol]?.trim() : '') || 'NBC Transaction';
    const merchant = cleanMerchantName(description);
    const rawCurr = currencyCol !== -1 ? (row[currencyCol] || '').toUpperCase() : 'CAD';
    const currency: Currency = rawCurr === 'USD' ? 'USD' : 'CAD';
    const category = categoryCol !== -1 && row[categoryCol]?.trim() ? row[categoryCol].trim() : undefined;

    parsed.push({
      rowIndex: i + 1,
      date,
      description,
      merchant,
      amount: Math.round(amount * 100) / 100,
      currency,
      category,
    });
  }

  return {
    sourceType: 'nbc_csv',
    formatLabel: `National Bank CSV (${isFrench ? 'FR' : 'EN'}, ${delimiter === '\t' ? 'TSV' : delimiter})`,
    currency: 'CAD',
    rows: parsed,
    warnings,
  };
}

export function parseNbcStatement(content: string): ParsedNbcResult {
  if (isOfxContent(content)) {
    return parseNbcOfx(content);
  }
  return parseNbcCsv(content);
}
