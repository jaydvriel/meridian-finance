import crypto from 'node:crypto';
import { cleanMerchantName } from '@shared/analytics/merchantCleaner';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows, runInTransaction } from '../../db/connection.js';
import { getEffectiveFxRate } from '../marketDataService.js';
import {
  countPendingReviewForAccounts,
  resolveFxOverrideForWorkspace,
} from '../plaidService.js';
import { isOfxContent, parseNbcCsv, parseNbcOfx } from './nbcParser.js';
import { isNbdbCsvContent, parseNbdbCsv } from './nbdbParser.js';
import {
  normalizeHeaderKey,
  parseGenericCsv,
  type GenericCsvColumnMapping,
} from './genericCsvParser.js';
import type {
  ImportConfirmRequest,
  ImportConfirmResponse,
  ImportPreviewRequest,
} from '@shared/types/api';
import type {
  CategorizationRule,
  Currency,
  HoldingAssetClass,
  HoldingGeography,
  ImportPreviewResult,
  ImportRow,
  ImportSourceType,
  InvestmentActivityType,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';

export { isOfxContent, parseNbcCsv, parseNbcOfx, parseNbcStatement } from './nbcParser.js';
export { isNbdbCsvContent, parseNbdbCsv, normalizeNbdbSymbol, detectNbdbCurrency } from './nbdbParser.js';
export {
  parseGenericCsv,
  parseDelimitedRows,
  parseLocalizedNumber,
  parseFlexibleDate,
  detectDelimiter,
  type GenericCsvColumnMapping,
} from './genericCsvParser.js';

interface CategorizationRuleRow {
  id: string;
  workspace: Workspace;
  pattern: string;
  match_type: 'contains' | 'starts_with' | 'regex';
  category: string;
  bucket: TransactionBucket;
  merchant_override: string | null;
  is_transfer: number;
  priority: number;
  enabled: number;
  created_at: string;
}

interface ExistingTxRow {
  id: string;
  external_tx_id: string | null;
  date: string;
  amount: number;
  description: string;
}

interface ExistingActivityRow {
  id: string;
  external_activity_id: string | null;
  date: string;
  type: InvestmentActivityType;
  symbol: string | null;
  amount: number;
  description: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round6(n: number): number {
  return Math.round(n * 1000000) / 1000000;
}

function normalizeDescForKey(desc: string): string {
  return desc.trim().replace(/\s+/g, ' ').toUpperCase();
}

function txFingerprint(date: string, amount: number, description: string): string {
  return `${date}|${round2(amount).toFixed(2)}|${normalizeDescForKey(description)}`;
}

function activityFingerprint(
  date: string,
  type: InvestmentActivityType,
  symbol: string | null | undefined,
  amount: number,
  description: string,
): string {
  return `${date}|${type}|${(symbol || '').toUpperCase()}|${round2(amount).toFixed(2)}|${normalizeDescForKey(description)}`;
}

function deterministicExternalId(prefix: string, rawKey: string): string {
  const digest = crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 28);
  return `${prefix}:${digest}`;
}

function loadEnabledRules(db: DatabaseSync, workspace: Workspace): CategorizationRule[] {
  const rows = normalizeRows<CategorizationRuleRow>(
    db
      .prepare(
        `SELECT * FROM categorization_rules WHERE workspace = ? AND enabled = 1 ORDER BY priority ASC, created_at ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  return rows.map((r) => ({
    id: r.id,
    workspace: r.workspace,
    pattern: r.pattern,
    matchType: r.match_type,
    category: r.category,
    bucket: r.bucket,
    merchantOverride: r.merchant_override,
    isTransfer: r.is_transfer === 1,
    priority: Number(r.priority),
    enabled: r.enabled === 1,
    createdAt: r.created_at,
  }));
}

function matchCategorizationRule(
  rules: CategorizationRule[],
  description: string,
  merchant: string,
): CategorizationRule | null {
  const descUpper = description.toUpperCase();
  const merchUpper = merchant.toUpperCase();

  for (const rule of rules) {
    const pattern = rule.pattern.trim();
    if (!pattern) continue;
    const patUpper = pattern.toUpperCase();

    if (rule.matchType === 'contains') {
      if (descUpper.includes(patUpper) || merchUpper.includes(patUpper)) {
        return rule;
      }
    } else if (rule.matchType === 'starts_with') {
      if (descUpper.startsWith(patUpper) || merchUpper.startsWith(patUpper)) {
        return rule;
      }
    } else if (rule.matchType === 'regex') {
      try {
        const re = new RegExp(pattern, 'i');
        if (re.test(description) || re.test(merchant)) {
          return rule;
        }
      } catch {
        // Ignore invalid user regex
      }
    }
  }
  return null;
}

function detectImportSourceType(content: string, fileName?: string): ImportSourceType {
  if (isOfxContent(content)) {
    return 'nbc_ofx';
  }
  if (isNbdbCsvContent(content)) {
    return 'nbdb_csv';
  }

  const lowerName = (fileName || '').toLowerCase();
  if (lowerName.endsWith('.ofx') || lowerName.endsWith('.qfx')) {
    return 'nbc_ofx';
  }
  if (lowerName.includes('nbdb') || lowerName.includes('bncd')) {
    return 'nbdb_csv';
  }

  const firstLines = content
    .split(/\r?\n/)
    .slice(0, 3)
    .map(normalizeHeaderKey)
    .join(' ');

  const looksLikeNbcCsv =
    lowerName.includes('nbc') ||
    lowerName.includes('bnc') ||
    firstLines.includes('retrait') ||
    firstLines.includes('depot') ||
    firstLines.includes('solde') ||
    (firstLines.includes('date') &&
      firstLines.includes('description') &&
      (firstLines.includes('debit') || firstLines.includes('credit')) &&
      firstLines.includes('balance'));

  if (looksLikeNbcCsv) {
    return 'nbc_csv';
  }

  return 'generic_csv';
}

function defaultActivityCategorization(activityType: InvestmentActivityType): {
  category: string;
  bucket: TransactionBucket;
  isTransfer: boolean;
} {
  switch (activityType) {
    case 'buy':
      return { category: 'Investment Buy', bucket: 'savings', isTransfer: false };
    case 'sell':
      return { category: 'Investment Sell', bucket: 'savings', isTransfer: false };
    case 'dividend':
      return { category: 'Dividend', bucket: 'income', isTransfer: false };
    case 'interest':
      return { category: 'Interest', bucket: 'income', isTransfer: false };
    case 'deposit':
      return { category: 'Investment Transfer', bucket: 'transfer', isTransfer: true };
    case 'withdrawal':
      return { category: 'Investment Withdrawal', bucket: 'transfer', isTransfer: true };
    case 'fee':
      return { category: 'Investment Fee', bucket: 'wants', isTransfer: false };
    case 'split':
      return { category: 'Stock Split', bucket: 'transfer', isTransfer: true };
  }
}

function defaultTransactionCategorization(
  description: string,
  amount: number,
  explicitCategory?: string,
): {
  category: string;
  bucket: TransactionBucket;
  isTransfer: boolean;
} {
  const upper = description.toUpperCase();
  if (
    /VIREMENT|TRANSFER|PAIEMENT MASTERCARD|PAIEMENT CARTE|CREDIT CARD PAYMENT|MERCIDEPOT/.test(upper)
  ) {
    return {
      category: explicitCategory || 'Transfer',
      bucket: 'transfer',
      isTransfer: true,
    };
  }
  if (amount > 0) {
    return {
      category: explicitCategory || 'Income',
      bucket: 'income',
      isTransfer: false,
    };
  }
  return {
    category: explicitCategory || 'Uncategorized',
    bucket: 'wants',
    isTransfer: false,
  };
}

export function previewImport(
  db: DatabaseSync,
  workspace: Workspace,
  req: ImportPreviewRequest & { mapping?: GenericCsvColumnMapping },
): ImportPreviewResult {
  const sourceType = req.sourceType ?? detectImportSourceType(req.content, req.fileName);
  const rules = loadEnabledRules(db, workspace);
  const accountId = req.accountId ?? null;

  if (sourceType === 'nbdb_csv') {
    const parsed = parseNbdbCsv(req.content);

    const existingRows = normalizeRows<ExistingActivityRow>(
      (accountId
        ? db
            .prepare(
              `SELECT id, external_activity_id, date, type, symbol, amount, description
               FROM investment_activities
               WHERE workspace = ? AND account_id = ?`,
            )
            .all(workspace, accountId)
        : db
            .prepare(
              `SELECT id, external_activity_id, date, type, symbol, amount, description
               FROM investment_activities
               WHERE workspace = ?`,
            )
            .all(workspace)) as Record<string, unknown>[],
    );

    const existingExtMap = new Map<string, string>();
    const allExtRows = normalizeRows<{ id: string; external_activity_id: string | null }>(
      db
        .prepare(
          `SELECT id, external_activity_id FROM investment_activities WHERE workspace = ? AND external_activity_id IS NOT NULL`,
        )
        .all(workspace) as Record<string, unknown>[],
    );
    for (const r of allExtRows) {
      if (r.external_activity_id) existingExtMap.set(r.external_activity_id, r.id);
    }

    const fpToIds = new Map<string, string[]>();
    for (const r of existingRows) {
      const fp = activityFingerprint(r.date, r.type, r.symbol, r.amount, r.description);
      const list = fpToIds.get(fp) ?? [];
      list.push(r.id);
      fpToIds.set(fp, list);
    }

    const occCounts = new Map<string, number>();
    const rows: ImportRow[] = parsed.rows.map((r) => {
      const fp = activityFingerprint(r.date, r.activityType, r.symbol, r.amount, r.description);
      const occ = occCounts.get(fp) ?? 0;
      occCounts.set(fp, occ + 1);

      const detId = deterministicExternalId('nbdb', `${accountId ?? 'any'}|${fp}#${occ}`);
      const existingIds = fpToIds.get(fp) ?? [];
      const dupId = existingExtMap.get(detId) ?? existingIds[occ] ?? null;
      const isDuplicate = dupId !== null;

      const merchantBase = r.symbol || 'NBDB';
      const rule =
        r.activityType === 'deposit' || r.activityType === 'withdrawal'
          ? matchCategorizationRule(rules, r.description, r.symbol || '')
          : null;
      const defaults = defaultActivityCategorization(r.activityType);

      return {
        rowIndex: r.rowIndex,
        date: r.date,
        description: r.description,
        merchant: rule?.merchantOverride || merchantBase,
        amount: r.amount,
        currency: r.currency,
        category: rule?.category ?? defaults.category,
        bucket: rule?.bucket ?? defaults.bucket,
        isTransfer: rule ? rule.isTransfer || rule.bucket === 'transfer' : defaults.isTransfer,
        duplicateOfId: dupId,
        isDuplicate,
        selected: !isDuplicate,
        activityType: r.activityType,
        symbol: r.symbol,
        quantity: r.quantity,
        price: r.price,
      };
    });

    const duplicateCount = rows.filter((r) => r.isDuplicate).length;
    return {
      sourceType,
      detectedFormatLabel: parsed.formatLabel,
      accountId,
      rows,
      totalRows: rows.length,
      duplicateCount,
      warnings: parsed.warnings,
    };
  }

  // Banking / Credit CSV or OFX
  const parsedResult =
    sourceType === 'nbc_ofx'
      ? parseNbcOfx(req.content)
      : sourceType === 'nbc_csv'
        ? parseNbcCsv(req.content)
        : parseGenericCsv(req.content, req.mapping);

  const existingTxRows = normalizeRows<ExistingTxRow>(
    (accountId
      ? db
          .prepare(
            `SELECT id, external_tx_id, date, amount, description
             FROM transactions
             WHERE workspace = ? AND account_id = ?`,
          )
          .all(workspace, accountId)
      : db
          .prepare(
            `SELECT id, external_tx_id, date, amount, description
             FROM transactions
             WHERE workspace = ?`,
          )
          .all(workspace)) as Record<string, unknown>[],
  );

  const existingExtMap = new Map<string, string>();
  const allExtRows = normalizeRows<{ id: string; external_tx_id: string | null }>(
    db
      .prepare(
        `SELECT id, external_tx_id FROM transactions WHERE workspace = ? AND external_tx_id IS NOT NULL`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  for (const r of allExtRows) {
    if (r.external_tx_id) {
      existingExtMap.set(r.external_tx_id, r.id);
    }
  }

  const fpToIds = new Map<string, string[]>();
  for (const r of existingTxRows) {
    const fp = txFingerprint(r.date, r.amount, r.description);
    const list = fpToIds.get(fp) ?? [];
    list.push(r.id);
    fpToIds.set(fp, list);
  }

  const occCounts = new Map<string, number>();
  const rows: ImportRow[] = parsedResult.rows.map((r) => {
    const fp = txFingerprint(r.date, r.amount, r.description);
    const occ = occCounts.get(fp) ?? 0;
    occCounts.set(fp, occ + 1);

    const extKey =
      r.externalId || deterministicExternalId(sourceType, `${accountId ?? 'any'}|${fp}#${occ}`);
    const bareFitid = r.externalId?.startsWith('ofx:') ? r.externalId.slice(4) : null;

    const existingIds = fpToIds.get(fp) ?? [];
    const dupId =
      existingExtMap.get(extKey) ??
      (bareFitid ? existingExtMap.get(bareFitid) : undefined) ??
      existingIds[occ] ??
      null;
    const isDuplicate = dupId !== null;

    const rule = matchCategorizationRule(rules, r.description, r.merchant);
    const defaults = defaultTransactionCategorization(r.description, r.amount, r.category);

    return {
      rowIndex: r.rowIndex,
      date: r.date,
      description: r.description,
      merchant: rule?.merchantOverride || r.merchant,
      amount: r.amount,
      currency: r.currency,
      category: rule?.category ?? defaults.category,
      bucket: rule?.bucket ?? defaults.bucket,
      isTransfer: rule ? rule.isTransfer || rule.bucket === 'transfer' : defaults.isTransfer,
      duplicateOfId: dupId,
      isDuplicate,
      selected: !isDuplicate,
      activityType: null,
      symbol: null,
      quantity: null,
      price: null,
    };
  });

  const duplicateCount = rows.filter((r) => r.isDuplicate).length;
  return {
    sourceType,
    detectedFormatLabel: parsedResult.formatLabel,
    accountId,
    rows,
    totalRows: rows.length,
    duplicateCount,
    warnings: parsedResult.warnings,
  };
}

function inferAssetClassFromSymbol(symbol: string): HoldingAssetClass {
  const sym = symbol.toUpperCase();
  if (['CASH.TO', 'CBIL.TO', 'PSA.TO', 'CSAV.TO', 'HSAV.TO'].includes(sym)) {
    return 'cash_equiv';
  }
  if (['VAB.TO', 'ZAG.TO', 'XBB.TO', 'BND'].includes(sym)) {
    return 'fixed_income';
  }
  if (sym.endsWith('.UN')) {
    return 'reit';
  }
  return 'equity';
}

function inferGeographyFromSymbol(symbol: string, currency: Currency): HoldingGeography {
  const sym = symbol.toUpperCase();
  if (['XEQT.TO', 'VEQT.TO', 'XGRO.TO', 'VGRO.TO'].includes(sym)) {
    return 'Global';
  }
  if (['VFV.TO', 'ZSP.TO', 'XSP.TO'].includes(sym)) {
    return 'US';
  }
  if (sym.endsWith('.TO') || sym.endsWith('.V') || sym.endsWith('.NE') || sym.endsWith('.CN')) {
    return 'Canada';
  }
  return currency === 'USD' ? 'US' : 'Canada';
}

function linkTransferPairsForWorkspace(db: DatabaseSync, workspace: Workspace): void {
  const candidates = normalizeRows<{
    id: string;
    account_id: string;
    date: string;
    amount_cad: number;
    is_transfer: number;
  }>(
    db
      .prepare(
        `SELECT id, account_id, date, amount_cad, is_transfer
         FROM transactions
         WHERE workspace = ? AND transfer_pair_id IS NULL
         ORDER BY date ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  const paired = new Set<string>();
  const stmt = db.prepare(
    `UPDATE transactions
     SET is_transfer = 1,
         bucket = CASE WHEN bucket = 'savings' OR LOWER(category) LIKE '%saving%' THEN 'savings' ELSE 'transfer' END,
         transfer_pair_id = ?,
         updated_at = ?
     WHERE id = ?`,
  );
  const now = new Date().toISOString();

  for (let i = 0; i < candidates.length; i += 1) {
    const a = candidates[i];
    if (paired.has(a.id) || a.amount_cad === 0) continue;

    const aTime = Date.parse(`${a.date}T00:00:00Z`);
    for (let j = i + 1; j < candidates.length; j += 1) {
      const b = candidates[j];
      if (paired.has(b.id) || b.account_id === a.account_id) continue;
      if (Math.sign(a.amount_cad) === Math.sign(b.amount_cad)) continue;

      const bTime = Date.parse(`${b.date}T00:00:00Z`);
      const dayDiff = Math.abs(bTime - aTime) / (1000 * 60 * 60 * 24);
      if (dayDiff > 3) {
        if (bTime > aTime) break;
        continue;
      }

      if (
        Math.abs(Math.abs(a.amount_cad) - Math.abs(b.amount_cad)) <= 0.02 &&
        (a.is_transfer === 1 || b.is_transfer === 1)
      ) {
        paired.add(a.id);
        paired.add(b.id);
        stmt.run(b.id, now, a.id);
        stmt.run(a.id, now, b.id);
        break;
      }
    }
  }
}

export function confirmImport(
  db: DatabaseSync,
  workspace: Workspace,
  req: ImportConfirmRequest,
  opts?: { fxOverride?: number | null },
): ImportConfirmResponse {
  const skipDuplicates = req.skipDuplicates ?? true;
  const now = new Date().toISOString();

  const account = normalizeRow<{ id: string; currency: Currency }>(
    db
      .prepare(`SELECT id, currency FROM accounts WHERE id = ? AND workspace = ?`)
      .get(req.accountId, workspace) as Record<string, unknown> | undefined,
  );
  if (!account) {
    throw new Error(`Account ${req.accountId} not found in workspace ${workspace}`);
  }

  const effectiveFxOverride = resolveFxOverrideForWorkspace(db, workspace, opts?.fxOverride);
  const fxRate = getEffectiveFxRate(db, effectiveFxOverride).rate;
  const batchId = `imp-${crypto.randomUUID()}`;

  let importedTransactions = 0;
  let importedActivities = 0;
  let skippedDuplicates = 0;
  let minDate: string | null = null;
  let maxDate: string | null = null;

  const trackDate = (d: string): void => {
    if (!d) return;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  };

  runInTransaction(db, () => {
    if (req.sourceType === 'nbdb_csv') {
      const existingActivities = normalizeRows<ExistingActivityRow>(
        db
          .prepare(
            `SELECT id, external_activity_id, date, type, symbol, amount, description
             FROM investment_activities
             WHERE workspace = ? AND account_id = ?`,
          )
          .all(workspace, req.accountId) as Record<string, unknown>[],
      );

      const existingExtSet = new Set<string>();
      const allExt = normalizeRows<{ external_activity_id: string | null }>(
        db
          .prepare(
            `SELECT external_activity_id FROM investment_activities WHERE workspace = ? AND external_activity_id IS NOT NULL`,
          )
          .all(workspace) as Record<string, unknown>[],
      );
      for (const r of allExt) {
        if (r.external_activity_id) existingExtSet.add(r.external_activity_id);
      }

      const existingFpCounts = new Map<string, number>();
      for (const r of existingActivities) {
        const fp = activityFingerprint(r.date, r.type, r.symbol, r.amount, r.description);
        existingFpCounts.set(fp, (existingFpCounts.get(fp) ?? 0) + 1);
      }

      const batchOccCounts = new Map<string, number>();
      const insertedActivities: Array<ImportRow & { actType: InvestmentActivityType }> = [];

      const insertActStmt = db.prepare(`
        INSERT INTO investment_activities
          (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, external_activity_id, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?)
      `);

      for (const row of req.rows) {
        if (row.isDuplicate && skipDuplicates) {
          skippedDuplicates += 1;
          continue;
        }
        if (!row.selected) {
          continue;
        }

        const actType: InvestmentActivityType =
          row.activityType ?? (row.amount >= 0 ? 'deposit' : 'withdrawal');
        const fp = activityFingerprint(row.date, actType, row.symbol, row.amount, row.description);
        const occ = batchOccCounts.get(fp) ?? 0;
        batchOccCounts.set(fp, occ + 1);

        const existingCount = existingFpCounts.get(fp) ?? 0;
        const extId = deterministicExternalId('nbdb', `${req.accountId}|${fp}#${occ}`);

        if (skipDuplicates && (occ < existingCount || existingExtSet.has(extId))) {
          skippedDuplicates += 1;
          continue;
        }

        let uniqueExtId = extId;
        let suffix = occ;
        while (existingExtSet.has(uniqueExtId)) {
          suffix += 1;
          uniqueExtId = deterministicExternalId('nbdb', `${req.accountId}|${fp}#${suffix}`);
        }
        existingExtSet.add(uniqueExtId);

        const fees =
          row.quantity && row.price && actType === 'buy'
            ? Math.max(0, round2(Math.abs(row.amount) - Math.abs(row.quantity) * row.price))
            : row.quantity && row.price && actType === 'sell'
              ? Math.max(0, round2(Math.abs(row.quantity) * row.price - Math.abs(row.amount)))
              : 0;

        insertActStmt.run(
          `act-imp-${crypto.randomUUID()}`,
          workspace,
          req.accountId,
          row.date,
          actType,
          row.symbol ?? null,
          row.description,
          row.quantity ?? null,
          row.price ?? null,
          round2(row.amount),
          row.currency || account.currency,
          fees,
          uniqueExtId,
          now,
        );

        trackDate(row.date);
        insertedActivities.push({ ...row, actType });
        importedActivities += 1;
      }

      // Recompute/update affected holdings quantity & avg_cost inside the transaction
      const tradeOrder = (t: InvestmentActivityType): number => {
        if (t === 'buy') return 1;
        if (t === 'split') return 2;
        if (t === 'sell') return 3;
        return 4;
      };

      const positionEvents = insertedActivities
        .filter((a) => a.symbol && (a.actType === 'buy' || a.actType === 'sell' || a.actType === 'split'))
        .sort((a, b) => a.date.localeCompare(b.date) || tradeOrder(a.actType) - tradeOrder(b.actType));

      const bySymbol = new Map<string, typeof positionEvents>();
      for (const ev of positionEvents) {
        const sym = ev.symbol!.trim().toUpperCase();
        const list = bySymbol.get(sym) ?? [];
        list.push(ev);
        bySymbol.set(sym, list);
      }

      for (const [symbol, events] of bySymbol.entries()) {
        const existingHolding = normalizeRow<{
          id: string;
          quantity: number;
          avg_cost: number;
          currency: Currency;
        }>(
          db
            .prepare(`SELECT id, quantity, avg_cost, currency FROM holdings WHERE workspace = ? AND account_id = ? AND symbol = ?`)
            .get(workspace, req.accountId, symbol) as Record<string, unknown> | undefined,
        );

        let qty = existingHolding ? Number(existingHolding.quantity) : 0;
        let avgCost = existingHolding ? Number(existingHolding.avg_cost) : 0;
        const holdingCurrency: Currency =
          existingHolding?.currency ?? events[0]?.currency ?? account.currency;
        const holdingName = events[0]?.description || symbol;

        for (const ev of events) {
          const evQty = Math.abs(Number(ev.quantity ?? 0));
          const evPrice = Math.abs(Number(ev.price ?? 0));

          if (ev.actType === 'buy' && evQty > 0) {
            const totalOutlay =
              Math.abs(ev.amount) > 0 ? Math.abs(ev.amount) : evQty * evPrice;
            const nextQty = qty + evQty;
            avgCost = nextQty > 0 ? round4((qty * avgCost + totalOutlay) / nextQty) : 0;
            qty = round6(nextQty);
          } else if (ev.actType === 'sell' && evQty > 0) {
            qty = round6(Math.max(0, qty - evQty));
            if (qty <= 1e-8) {
              qty = 0;
              avgCost = 0;
            }
          } else if (ev.actType === 'split' && evQty > 0 && qty > 0) {
            const nextQty = qty + evQty;
            avgCost = round4((qty * avgCost) / nextQty);
            qty = round6(nextQty);
          }
        }

        if (existingHolding) {
          if (qty > 1e-8) {
            db.prepare(
              `UPDATE holdings SET quantity = ?, avg_cost = ?, updated_at = ? WHERE id = ?`,
            ).run(qty, avgCost, now, existingHolding.id);
          } else {
            db.prepare(`DELETE FROM holdings WHERE id = ?`).run(existingHolding.id);
          }
        } else if (qty > 1e-8) {
          db.prepare(`
            INSERT INTO holdings
              (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unclassified', ?, 0, 0, 'import', ?, ?)
          `).run(
            `hold-imp-${crypto.randomUUID()}`,
            workspace,
            req.accountId,
            symbol,
            holdingName,
            qty,
            avgCost,
            holdingCurrency,
            inferAssetClassFromSymbol(symbol),
            inferGeographyFromSymbol(symbol, holdingCurrency),
            now,
            now,
          );
        }
      }

      return;
    }

    // Banking / Credit transactions (nbc_csv, nbc_ofx, generic_csv)
    const existingTxRows = normalizeRows<ExistingTxRow>(
      db
        .prepare(
          `SELECT id, external_tx_id, date, amount, description
           FROM transactions
           WHERE workspace = ? AND account_id = ?`,
        )
        .all(workspace, req.accountId) as Record<string, unknown>[],
    );

    const existingExtSet = new Set<string>();
    const allExt = normalizeRows<{ external_tx_id: string | null }>(
      db
        .prepare(
          `SELECT external_tx_id FROM transactions WHERE workspace = ? AND external_tx_id IS NOT NULL`,
        )
        .all(workspace) as Record<string, unknown>[],
    );
    for (const r of allExt) {
      if (r.external_tx_id) existingExtSet.add(r.external_tx_id);
    }

    const existingFpCounts = new Map<string, number>();
    for (const r of existingTxRows) {
      const fp = txFingerprint(r.date, r.amount, r.description);
      existingFpCounts.set(fp, (existingFpCounts.get(fp) ?? 0) + 1);
    }

    const batchOccCounts = new Map<string, number>();
    const insertTxStmt = db.prepare(`
      INSERT INTO transactions
        (id, workspace, account_id, external_tx_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, transfer_pair_id, is_recurring, pending, notes, source, import_batch_id, created_at, updated_at, display_merchant, review_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, NULL, 'import', ?, ?, ?, ?, ?)
    `);

    for (const row of req.rows) {
      if (row.isDuplicate && skipDuplicates) {
        skippedDuplicates += 1;
        continue;
      }
      if (!row.selected) {
        continue;
      }

      const fp = txFingerprint(row.date, row.amount, row.description);
      const occ = batchOccCounts.get(fp) ?? 0;
      batchOccCounts.set(fp, occ + 1);

      const existingCount = existingFpCounts.get(fp) ?? 0;
      const extId = deterministicExternalId(req.sourceType, `${req.accountId}|${fp}#${occ}`);

      if (skipDuplicates && (occ < existingCount || existingExtSet.has(extId))) {
        skippedDuplicates += 1;
        continue;
      }

      let uniqueExtId = extId;
      let suffix = occ;
      while (existingExtSet.has(uniqueExtId)) {
        suffix += 1;
        uniqueExtId = deterministicExternalId(req.sourceType, `${req.accountId}|${fp}#${suffix}`);
      }
      existingExtSet.add(uniqueExtId);

      const currency: Currency = row.currency || account.currency;
      const amount = round2(row.amount);
      const amountCad = currency === 'USD' ? round2(amount * fxRate) : amount;
      const isTransfer = row.isTransfer || row.bucket === 'transfer' ? 1 : 0;

      insertTxStmt.run(
        `tx-imp-${crypto.randomUUID()}`,
        workspace,
        req.accountId,
        uniqueExtId,
        row.date,
        row.description,
        row.merchant,
        amount,
        currency,
        amountCad,
        row.category,
        row.bucket,
        isTransfer,
        batchId,
        now,
        now,
        cleanMerchantName(row.merchant),
        !isTransfer && (!row.category || row.category === 'Uncategorized') ? 'pending' : 'done',
      );
      trackDate(row.date);
      importedTransactions += 1;
    }

    if (importedTransactions > 0) {
      linkTransferPairsForWorkspace(db, workspace);
    }
  });

  const pendingReviewCount = countPendingReviewForAccounts(db, workspace, [req.accountId]);

  return {
    importedTransactions,
    importedActivities,
    skippedDuplicates,
    accountId: req.accountId,
    importBatchId: batchId,
    dateRange: minDate && maxDate ? { from: minDate, to: maxDate } : null,
    pendingReviewCount,
  };
}
