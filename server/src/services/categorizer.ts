import type { DatabaseSync } from 'node:sqlite';
import { normalizeRows, runInTransaction } from '../db/connection.js';
import '@shared/types/api';
import type { CategorizationRule, TransactionBucket, Workspace } from '@shared/types/finance';

interface RawRuleRow extends Record<string, unknown> {
  id: string;
  workspace: Workspace;
  pattern: string;
  match_type: CategorizationRule['matchType'];
  category: string;
  bucket: TransactionBucket;
  merchant_override: string | null;
  clean_payee: string | null;
  split_pct: number | null;
  shared_label: string | null;
  is_shared: number;
  is_transfer: number;
  priority: number;
  enabled: number;
  created_at: string;
}

interface RawTxForCategorizer extends Record<string, unknown> {
  id: string;
  account_id: string;
  date: string;
  description: string;
  merchant: string;
  display_merchant: string | null;
  amount: number;
  amount_cad: number;
  category: string;
  bucket: TransactionBucket;
  is_transfer: number;
  transfer_pair_id: string | null;
  notes: string | null;
}

export function mapRuleRow(row: Record<string, unknown>): CategorizationRule {
  const r = row as RawRuleRow;
  return {
    id: r.id,
    workspace: r.workspace,
    pattern: r.pattern,
    matchType: r.match_type,
    category: r.category,
    bucket: r.bucket,
    merchantOverride: r.merchant_override ?? null,
    cleanPayee: r.clean_payee ?? null,
    splitPct: r.split_pct != null ? Number(r.split_pct) : null,
    sharedLabel: r.shared_label ?? null,
    isShared: Boolean(r.is_shared),
    isTransfer: Boolean(r.is_transfer),
    priority: Number(r.priority),
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  };
}

export function getWorkspaceRules(db: DatabaseSync, workspace: Workspace): CategorizationRule[] {
  const rows = normalizeRows<RawRuleRow>(
    db
      .prepare(
        `SELECT id, workspace, pattern, match_type, category, bucket, merchant_override,
                clean_payee, split_pct, shared_label, is_shared, is_transfer, priority, enabled, created_at
         FROM categorization_rules
         WHERE workspace = ?
         ORDER BY priority ASC, created_at ASC, id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  return rows.map(mapRuleRow);
}

function testRuleMatch(rule: CategorizationRule, text: string): boolean {
  const target = text.trim();
  if (!target) {
    return false;
  }

  const pattern = rule.pattern;
  if (!pattern) {
    return false;
  }

  switch (rule.matchType) {
    case 'contains':
      return target.toLowerCase().includes(pattern.toLowerCase());
    case 'starts_with':
      return target.toLowerCase().startsWith(pattern.trim().toLowerCase());
    case 'regex':
      try {
        const regex = new RegExp(pattern, 'i');
        return regex.test(target);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

export function matchCategorizationRule(
  rules: CategorizationRule[],
  description: string,
  merchant?: string,
): CategorizationRule | null {
  const ordered = [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  for (const rule of ordered) {
    if (testRuleMatch(rule, description) || (merchant ? testRuleMatch(rule, merchant) : false)) {
      return rule;
    }
  }

  return null;
}

function parseIsoDayUtc(isoDate: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) {
    return NaN;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

function detectTransferPairsInternal(
  db: DatabaseSync,
  workspace: Workspace,
): { pairCount: number; updatedTxIds: string[] } {
  const rows = normalizeRows<RawTxForCategorizer>(
    db
      .prepare(
        `SELECT id, account_id, date, description, merchant, amount_cad, category, bucket, is_transfer, transfer_pair_id
         FROM transactions
         WHERE workspace = ? AND transfer_pair_id IS NULL
         ORDER BY date ASC, created_at ASC, id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  const outflows = rows.filter((r) => Number(r.amount_cad) < -0.005);
  const inflows = rows.filter((r) => Number(r.amount_cad) > 0.005);

  interface CandidatePair {
    outflow: RawTxForCategorizer;
    inflow: RawTxForCategorizer;
    dayDiff: number;
    amountDiff: number;
  }

  const candidates: CandidatePair[] = [];

  for (const outTx of outflows) {
    const outDay = parseIsoDayUtc(outTx.date);
    if (!Number.isFinite(outDay)) {
      continue;
    }
    const outAbs = Math.abs(Number(outTx.amount_cad));

    for (const inTx of inflows) {
      if (outTx.account_id === inTx.account_id) {
        continue;
      }
      const inDay = parseIsoDayUtc(inTx.date);
      if (!Number.isFinite(inDay)) {
        continue;
      }
      const dayDiff = Math.abs(outDay - inDay) / 86_400_000;
      if (dayDiff > 3) {
        continue;
      }
      const inAbs = Math.abs(Number(inTx.amount_cad));
      const amountDiff = Math.abs(outAbs - inAbs);
      if (amountDiff > 0.02) {
        continue;
      }
      candidates.push({ outflow: outTx, inflow: inTx, dayDiff, amountDiff });
    }
  }

  candidates.sort(
    (a, b) =>
      a.dayDiff - b.dayDiff ||
      a.amountDiff - b.amountDiff ||
      a.outflow.date.localeCompare(b.outflow.date) ||
      a.outflow.id.localeCompare(b.outflow.id) ||
      a.inflow.id.localeCompare(b.inflow.id),
  );

  const usedIds = new Set<string>();
  const matchedPairs: Array<{ outflow: RawTxForCategorizer; inflow: RawTxForCategorizer }> = [];

  for (const candidate of candidates) {
    if (usedIds.has(candidate.outflow.id) || usedIds.has(candidate.inflow.id)) {
      continue;
    }
    usedIds.add(candidate.outflow.id);
    usedIds.add(candidate.inflow.id);
    matchedPairs.push({ outflow: candidate.outflow, inflow: candidate.inflow });
  }

  if (matchedPairs.length === 0) {
    return { pairCount: 0, updatedTxIds: [] };
  }

  const nowIso = new Date().toISOString();
  const updateStmt = db.prepare(
    `UPDATE transactions
     SET is_transfer = 1,
         bucket = CASE WHEN bucket = 'savings' OR LOWER(category) LIKE '%saving%' THEN 'savings' ELSE 'transfer' END,
         category = ?,
         transfer_pair_id = ?,
         updated_at = ?
     WHERE id = ? AND workspace = ?`,
  );

  const updatedTxIds: string[] = [];

  runInTransaction(db, () => {
    for (const pair of matchedPairs) {
      const outCat =
        !pair.outflow.category || pair.outflow.category === 'Uncategorized'
          ? 'Transfer'
          : pair.outflow.category;
      const inCat =
        !pair.inflow.category || pair.inflow.category === 'Uncategorized'
          ? 'Transfer'
          : pair.inflow.category;

      updateStmt.run(outCat, pair.inflow.id, nowIso, pair.outflow.id, workspace);
      updateStmt.run(inCat, pair.outflow.id, nowIso, pair.inflow.id, workspace);
      updatedTxIds.push(pair.outflow.id, pair.inflow.id);
    }
  });

  return { pairCount: matchedPairs.length, updatedTxIds };
}

export function detectTransferPairs(db: DatabaseSync, workspace: Workspace): number {
  return detectTransferPairsInternal(db, workspace).pairCount;
}

export function applyRulesToWorkspace(db: DatabaseSync, workspace: Workspace): number {
  return runInTransaction(db, () => {
    const rules = getWorkspaceRules(db, workspace).filter((r) => r.enabled);
    const transactions = normalizeRows<RawTxForCategorizer>(
      db
        .prepare(
          `SELECT id, account_id, date, description, merchant, display_merchant, amount, amount_cad,
                  category, bucket, is_transfer, transfer_pair_id, notes
           FROM transactions
           WHERE workspace = ?`,
        )
        .all(workspace) as Record<string, unknown>[],
    );

    const nowIso = new Date().toISOString();
    const updateStmt = db.prepare(
      `UPDATE transactions
       SET category = ?,
           bucket = ?,
           merchant = ?,
           display_merchant = ?,
           amount = ?,
           amount_cad = ?,
           is_transfer = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    );

    const round2 = (n: number): number => {
      const r = Math.round((n + Number.EPSILON) * 100) / 100;
      return Object.is(r, -0) ? 0 : r;
    };

    const updatedIds = new Set<string>();

    for (const tx of transactions) {
      const matched = matchCategorizationRule(rules, tx.description, tx.merchant);
      if (!matched) {
        continue;
      }

      const isAlreadyPaired = Boolean(tx.transfer_pair_id);
      const nextIsTransfer = isAlreadyPaired || matched.isTransfer ? 1 : 0;
      const nextBucket: TransactionBucket =
        isAlreadyPaired && !matched.isTransfer ? tx.bucket : matched.bucket;
      const nextCategory =
        isAlreadyPaired && !matched.isTransfer ? tx.category : matched.category;

      const cleanPayee = matched.cleanPayee?.trim() || '';
      const merchantOverride = matched.merchantOverride?.trim() || '';
      const nextMerchant = cleanPayee || merchantOverride || tx.merchant;
      const nextDisplayMerchant = cleanPayee || tx.display_merchant || null;

      let nextAmount = Number(tx.amount);
      let nextAmountCad = Number(tx.amount_cad);
      let nextNotes = tx.notes ?? null;

      const existingNotes = tx.notes ?? '';
      const alreadySharedTagged = existingNotes.includes('[shared:');
      if (matched.isShared && !alreadySharedTagged) {
        const pct = matched.splitPct;
        const hasValidSplit = pct != null && Number.isFinite(pct) && pct > 0 && pct < 100;
        if (hasValidSplit) {
          const factor = pct / 100;
          nextAmount = round2(nextAmount * factor);
          nextAmountCad = round2(nextAmountCad * factor);
        }
        const labelPart = matched.sharedLabel?.trim() || 'Shared';
        const tag = hasValidSplit
          ? `[shared:${labelPart}:${pct}%]`
          : `[shared:${labelPart}]`;
        nextNotes = existingNotes ? `${existingNotes} ${tag}` : tag;
      }

      if (
        nextCategory !== tx.category ||
        nextBucket !== tx.bucket ||
        nextMerchant !== tx.merchant ||
        nextDisplayMerchant !== (tx.display_merchant ?? null) ||
        Math.abs(nextAmount - Number(tx.amount)) > 0.001 ||
        Math.abs(nextAmountCad - Number(tx.amount_cad)) > 0.001 ||
        nextIsTransfer !== Number(tx.is_transfer) ||
        nextNotes !== (tx.notes ?? null)
      ) {
        updateStmt.run(
          nextCategory,
          nextBucket,
          nextMerchant,
          nextDisplayMerchant,
          nextAmount,
          nextAmountCad,
          nextIsTransfer,
          nextNotes,
          nowIso,
          tx.id,
          workspace,
        );
        updatedIds.add(tx.id);
      }
    }

    const { updatedTxIds } = detectTransferPairsInternal(db, workspace);
    for (const id of updatedTxIds) {
      updatedIds.add(id);
    }

    return updatedIds.size;
  });
}
