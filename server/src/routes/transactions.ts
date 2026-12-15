import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import {
  applyRulesToWorkspace,
  getWorkspaceRules,
  mapRuleRow,
  matchCategorizationRule,
} from '../services/categorizer.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { round2 } from './accounts.js';
import { getAuthenticatedUser } from '../middleware/pinAuth.js';
import { HttpError, resolveWorkspace } from './system.js';
import { toCad } from '@shared/analytics/portfolio';
import type {
  Currency,
  Transaction,
  TransactionAuditTag,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type {
  ApplyRulesResponse,
  AuditTagSummary,
  BulkAuditResponse,
  BulkCategorizeResponse,
  RuleResponse,
  RulesListResponse,
  TransactionResponse,
  TransactionsListResponse,
} from '@shared/types/api';

export function mapTransactionRow(row: Record<string, unknown>): Transaction {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    accountId: String(row.account_id),
    externalTxId: row.external_tx_id ? String(row.external_tx_id) : null,
    date: String(row.date),
    description: String(row.description),
    merchant: String(row.merchant),
    amount: Number(row.amount),
    currency: row.currency as Currency,
    amountCad: Number(row.amount_cad),
    category: String(row.category),
    bucket: row.bucket as TransactionBucket,
    auditTag:
      row.audit_tag === 'remove' || row.audit_tag === 'review' || row.audit_tag === 'okay'
        ? (row.audit_tag as TransactionAuditTag)
        : null,
    isTransfer: Boolean(row.is_transfer),
    transferPairId: row.transfer_pair_id ? String(row.transfer_pair_id) : null,
    isRecurring: Boolean(row.is_recurring),
    pending: Boolean(row.pending),
    notes: row.notes ? String(row.notes) : null,
    source: row.source as Transaction['source'],
    importBatchId: row.import_batch_id ? String(row.import_batch_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const bucketSchema = z.enum(['needs', 'wants', 'savings', 'income', 'transfer']);
const auditTagSchema = z.enum(['remove', 'review', 'okay']).nullable();
const currencySchema = z.enum(['CAD', 'USD']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const listQuerySchema = z.object({
  search: z.string().optional(),
  accountId: z.string().optional(),
  category: z.string().optional(),
  bucket: bucketSchema.optional(),
  auditTag: z.enum(['remove', 'review', 'okay', 'untagged']).optional(),
  includeTransfers: z.enum(['true', 'false', '1', '0']).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

const createTransactionSchema = z.object({
  accountId: z.string().min(1),
  date: isoDateSchema,
  description: z.string().trim().min(1, 'Description is required').max(300),
  merchant: z.string().trim().max(200).optional(),
  amount: z.number().finite(),
  currency: currencySchema.optional(),
  category: z.string().trim().min(1).max(100).optional(),
  bucket: bucketSchema.optional(),
  auditTag: auditTagSchema.optional(),
  isTransfer: z.boolean().optional(),
  isRecurring: z.boolean().optional().default(false),
  pending: z.boolean().optional().default(false),
  notes: z.string().max(1000).nullable().optional(),
});

const updateTransactionSchema = createTransactionSchema.partial();

const bulkCategorizeSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  category: z.string().trim().min(1).max(100),
  bucket: bucketSchema,
  isTransfer: z.boolean().optional(),
});

const bulkAuditSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  auditTag: auditTagSchema,
});

const createRuleSchema = z.object({
  pattern: z.string().trim().min(1, 'Pattern is required').max(200),
  matchType: z.enum(['contains', 'starts_with', 'regex']).optional().default('contains'),
  category: z.string().trim().min(1).max(100),
  bucket: bucketSchema,
  merchantOverride: z.string().trim().max(200).nullable().optional(),
  isTransfer: z.boolean().optional().default(false),
  priority: z.number().int().min(0).max(10000).optional().default(100),
  enabled: z.boolean().optional().default(true),
});

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createTransactionsRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/export', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const query = listQuerySchema.parse(req.query);

    const conditions: string[] = ['t.workspace = ?'];
    const params: SQLInputValue[] = [workspace];

    if (query.search && query.search.trim() !== '') {
      const term = `%${query.search.trim().toLowerCase()}%`;
      conditions.push(
        `(LOWER(t.description) LIKE ? OR LOWER(t.merchant) LIKE ? OR LOWER(t.category) LIKE ? OR LOWER(COALESCE(t.notes, '')) LIKE ?)`,
      );
      params.push(term, term, term, term);
    }

    if (query.accountId && query.accountId.trim() !== '') {
      conditions.push(`t.account_id = ?`);
      params.push(query.accountId.trim());
    }

    if (query.category && query.category.trim() !== '') {
      conditions.push(`t.category = ?`);
      params.push(query.category.trim());
    }

    if (query.bucket) {
      conditions.push(`t.bucket = ?`);
      params.push(query.bucket);
    }

    const includeTransfers =
      query.includeTransfers === undefined
        ? true
        : query.includeTransfers === 'true' || query.includeTransfers === '1';
    if (!includeTransfers) {
      conditions.push(`t.is_transfer = 0 AND t.bucket != 'transfer'`);
    }

    if (query.from) {
      conditions.push(`t.date >= ?`);
      params.push(query.from);
    }

    if (query.to) {
      conditions.push(`t.date <= ?`);
      params.push(query.to);
    }

    if (query.auditTag === 'untagged') {
      conditions.push(`t.audit_tag IS NULL`);
    } else if (query.auditTag) {
      conditions.push(`t.audit_tag = ?`);
      params.push(query.auditTag);
    }

    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT t.date, t.merchant, t.description, a.name AS account_name,
                  t.category, t.bucket, t.audit_tag, t.amount, t.currency,
                  t.amount_cad, t.is_transfer, t.pending, t.notes
           FROM transactions t
           LEFT JOIN accounts a ON a.id = t.account_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY t.date DESC, t.created_at DESC, t.id ASC`,
        )
        .all(...params) as Record<string, unknown>[],
    );

    const header = [
      'Date',
      'Merchant',
      'Description',
      'Account',
      'Category',
      'Bucket',
      'Audit Tag',
      'Amount',
      'Currency',
      'Amount (CAD)',
      'Transfer',
      'Pending',
      'Notes',
    ].join(',');

    const lines = rows.map((r) =>
      [
        r.date,
        r.merchant,
        r.description,
        r.account_name ?? '',
        r.category,
        r.bucket,
        r.audit_tag ?? '',
        Number(r.amount).toFixed(2),
        r.currency,
        Number(r.amount_cad).toFixed(2),
        r.is_transfer ? 'Yes' : 'No',
        r.pending ? 'Yes' : 'No',
        r.notes ?? '',
      ]
        .map(csvEscape)
        .join(','),
    );

    const todayIso = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="meridian-transactions-${todayIso}.csv"`,
    );
    res.send([header, ...lines].join('\r\n'));
  });

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const query = listQuerySchema.parse(req.query);
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;

    const conditions: string[] = ['workspace = ?'];
    const params: SQLInputValue[] = [workspace];

    if (query.search && query.search.trim() !== '') {
      const rawSearch = query.search.trim();
      const term = `%${rawSearch.toLowerCase()}%`;
      const searchClauses = [
        `LOWER(description) LIKE ?`,
        `LOWER(merchant) LIKE ?`,
        `LOWER(category) LIKE ?`,
        `LOWER(COALESCE(notes, '')) LIKE ?`,
      ];
      params.push(term, term, term, term);

      // Allow searching amounts like "109.03", "$109.03", "-109.03", "1,698.64", or "165"
      const numericCandidate = rawSearch.replace(/[$,\s+]/g, '');
      if (/^-?\d+(\.\d*)?$/.test(numericCandidate)) {
        const amtTerm = `%${numericCandidate}%`;
        const absCandidate = numericCandidate.replace(/^-/, '');
        const absTerm = `%${absCandidate}%`;
        searchClauses.push(
          `printf('%.2f', amount) LIKE ?`,
          `printf('%.2f', ABS(amount)) LIKE ?`,
          `printf('%.2f', amount_cad) LIKE ?`,
          `printf('%.2f', ABS(amount_cad)) LIKE ?`,
        );
        params.push(amtTerm, absTerm, amtTerm, absTerm);
      }

      conditions.push(`(${searchClauses.join(' OR ')})`);
    }

    if (query.accountId && query.accountId.trim() !== '') {
      conditions.push(`account_id = ?`);
      params.push(query.accountId.trim());
    }

    if (query.category && query.category.trim() !== '') {
      conditions.push(`category = ?`);
      params.push(query.category.trim());
    }

    if (query.bucket) {
      conditions.push(`bucket = ?`);
      params.push(query.bucket);
    }

    const includeTransfers =
      query.includeTransfers === undefined
        ? true
        : query.includeTransfers === 'true' || query.includeTransfers === '1';
    if (!includeTransfers) {
      conditions.push(`is_transfer = 0 AND bucket != 'transfer'`);
    }

    if (query.from) {
      conditions.push(`date >= ?`);
      params.push(query.from);
    }

    if (query.to) {
      conditions.push(`date <= ?`);
      params.push(query.to);
    }

    const baseWhereSql = conditions.join(' AND ');
    const baseParams = [...params];

    if (query.auditTag === 'untagged') {
      conditions.push(`audit_tag IS NULL`);
    } else if (query.auditTag) {
      conditions.push(`audit_tag = ?`);
      params.push(query.auditTag);
    }

    const whereSql = conditions.join(' AND ');

    const auditRow = normalizeRow<{
      remove_cad: number;
      remove_cnt: number;
      review_cad: number;
      review_cnt: number;
      okay_cad: number;
      okay_cnt: number;
    }>(
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN audit_tag = 'remove' AND amount_cad < 0 THEN ABS(amount_cad) ELSE 0 END), 0) AS remove_cad,
             COALESCE(SUM(CASE WHEN audit_tag = 'remove' AND amount_cad < 0 THEN 1 ELSE 0 END), 0) AS remove_cnt,
             COALESCE(SUM(CASE WHEN audit_tag = 'review' AND amount_cad < 0 THEN ABS(amount_cad) ELSE 0 END), 0) AS review_cad,
             COALESCE(SUM(CASE WHEN audit_tag = 'review' AND amount_cad < 0 THEN 1 ELSE 0 END), 0) AS review_cnt,
             COALESCE(SUM(CASE WHEN audit_tag = 'okay' AND amount_cad < 0 THEN ABS(amount_cad) ELSE 0 END), 0) AS okay_cad,
             COALESCE(SUM(CASE WHEN audit_tag = 'okay' AND amount_cad < 0 THEN 1 ELSE 0 END), 0) AS okay_cnt
           FROM transactions
           WHERE ${baseWhereSql}`,
        )
        .get(...baseParams) as Record<string, unknown>,
    )!;

    const auditSummary: AuditTagSummary = {
      removeCad: round2(Number(auditRow.remove_cad)),
      removeCount: Number(auditRow.remove_cnt),
      reviewCad: round2(Number(auditRow.review_cad)),
      reviewCount: Number(auditRow.review_cnt),
      okayCad: round2(Number(auditRow.okay_cad)),
      okayCount: Number(auditRow.okay_cnt),
    };

    const aggRow = normalizeRow<{
      cnt: number;
      total_outflow_cad: number;
      total_inflow_cad: number;
    }>(
      db
        .prepare(
          `SELECT
             COUNT(*) AS cnt,
             COALESCE(SUM(CASE WHEN amount_cad < 0 THEN ABS(amount_cad) ELSE 0 END), 0) AS total_outflow_cad,
             COALESCE(SUM(CASE WHEN amount_cad > 0 THEN amount_cad ELSE 0 END), 0) AS total_inflow_cad
           FROM transactions
           WHERE ${whereSql}`,
        )
        .get(...params) as Record<string, unknown>,
    )!;

    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM transactions
           WHERE ${whereSql}
           ORDER BY date DESC, created_at DESC, id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, query.limit, query.offset) as Record<string, unknown>[],
    );

    const response: TransactionsListResponse = {
      transactions: rows.map(mapTransactionRow),
      totalCount: Number(aggRow.cnt),
      totalOutflowCad: round2(Number(aggRow.total_outflow_cad)),
      totalInflowCad: round2(Number(aggRow.total_inflow_cad)),
      auditSummary,
      fxRate,
    };
    res.json(response);
  });

  router.post('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createTransactionSchema.parse(req.body);

    const accountRow = normalizeRow<{ id: string; currency: Currency }>(
      db
        .prepare(`SELECT id, currency FROM accounts WHERE id = ? AND workspace = ?`)
        .get(body.accountId, workspace) as Record<string, unknown> | undefined,
    );
    if (!accountRow) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Target account not found in active workspace');
    }

    const rules = getWorkspaceRules(db, workspace);
    const matchedRule = matchCategorizationRule(rules, body.description, body.merchant);

    const currency: Currency = body.currency ?? accountRow.currency;
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const amountCad = round2(toCad(body.amount, currency, fxRate));

    const merchant =
      body.merchant && body.merchant.trim() !== ''
        ? body.merchant.trim()
        : matchedRule?.merchantOverride ?? body.description;

    const category =
      body.category ?? matchedRule?.category ?? (body.amount > 0 ? 'Income' : 'Uncategorized');
    const bucket: TransactionBucket =
      body.bucket ??
      matchedRule?.bucket ??
      (body.isTransfer ? 'transfer' : body.amount > 0 ? 'income' : 'wants');
    const isTransfer =
      body.isTransfer !== undefined
        ? body.isTransfer
        : bucket === 'transfer' || Boolean(matchedRule?.isTransfer);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO transactions (
         id, workspace, account_id, external_tx_id, date, description, merchant,
         amount, currency, amount_cad, category, bucket, audit_tag, is_transfer, transfer_pair_id,
         is_recurring, pending, notes, source, import_batch_id, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'manual', NULL, ?, ?)`,
    ).run(
      id,
      workspace,
      body.accountId,
      body.date,
      body.description,
      merchant,
      body.amount,
      currency,
      amountCad,
      category,
      bucket,
      body.auditTag ?? null,
      isTransfer ? 1 : 0,
      body.isRecurring ? 1 : 0,
      body.pending ? 1 : 0,
      body.notes ?? null,
      nowIso,
      nowIso,
    );

    const created = mapTransactionRow(
      normalizeRow(
        db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    const response: TransactionResponse = { transaction: created };
    res.status(201).json(response);
  });

  router.post('/bulk-categorize', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = bulkCategorizeSchema.parse(req.body);
    const nowIso = new Date().toISOString();
    const isTransferFlag =
      body.isTransfer !== undefined ? (body.isTransfer ? 1 : 0) : body.bucket === 'transfer' ? 1 : 0;

    const updatedCount = runInTransaction(db, () => {
      const stmt = db.prepare(
        `UPDATE transactions
         SET category = ?, bucket = ?, is_transfer = ?, updated_at = ?
         WHERE id = ? AND workspace = ?`,
      );
      let count = 0;
      for (const id of body.ids) {
        const result = stmt.run(body.category, body.bucket, isTransferFlag, nowIso, id, workspace);
        count += Number(result.changes);
      }
      return count;
    });

    const response: BulkCategorizeResponse = { updatedCount };
    res.json(response);
  });

  router.post('/bulk-audit', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = bulkAuditSchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const updatedCount = runInTransaction(db, () => {
      const stmt = db.prepare(
        `UPDATE transactions
         SET audit_tag = ?, updated_at = ?
         WHERE id = ? AND workspace = ?`,
      );
      let count = 0;
      for (const id of body.ids) {
        const result = stmt.run(body.auditTag, nowIso, id, workspace);
        count += Number(result.changes);
      }
      return count;
    });

    const response: BulkAuditResponse = { updatedCount };
    res.json(response);
  });

  router.get('/rules', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const rules = getWorkspaceRules(db, workspace);
    const response: RulesListResponse = { rules };
    res.json(response);
  });

  router.post('/rules', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createRuleSchema.parse(req.body);

    if (body.matchType === 'regex') {
      try {
        new RegExp(body.pattern, 'i');
      } catch {
        throw new HttpError(400, 'INVALID_REGEX', 'Invalid regular expression pattern');
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const isTransfer = body.isTransfer || body.bucket === 'transfer';

    db.prepare(
      `INSERT INTO categorization_rules (
         id, workspace, pattern, match_type, category, bucket, merchant_override,
         is_transfer, priority, enabled, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      workspace,
      body.pattern,
      body.matchType,
      body.category,
      body.bucket,
      body.merchantOverride ?? null,
      isTransfer ? 1 : 0,
      body.priority,
      body.enabled ? 1 : 0,
      nowIso,
    );

    const createdRow = normalizeRow<Record<string, unknown>>(
      db.prepare(`SELECT * FROM categorization_rules WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >,
    )!;
    const response: RuleResponse = { rule: mapRuleRow(createdRow) };
    res.status(201).json(response);
  });

  router.post('/rules/apply', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const updatedCount = applyRulesToWorkspace(db, workspace);
    const response: ApplyRulesResponse = { updatedCount };
    res.json(response);
  });

  router.delete('/rules/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const result = db
      .prepare(`DELETE FROM categorization_rules WHERE id = ? AND workspace = ?`)
      .run(id, workspace);

    if (result.changes === 0) {
      throw new HttpError(404, 'RULE_NOT_FOUND', 'Categorization rule not found');
    }

    res.json({ ok: true, id });
  });

  router.patch('/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateTransactionSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM transactions WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found');
    }
    const existing = mapTransactionRow(existingRow);

    const nextAccountId = body.accountId ?? existing.accountId;
    if (nextAccountId !== existing.accountId) {
      const targetAcc = db
        .prepare(`SELECT id FROM accounts WHERE id = ? AND workspace = ?`)
        .get(nextAccountId, workspace);
      if (!targetAcc) {
        throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Target account not found');
      }
    }

    const nextAmount = body.amount ?? existing.amount;
    const nextCurrency = body.currency ?? existing.currency;
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const nextAmountCad =
      body.amount !== undefined || body.currency !== undefined
        ? round2(toCad(nextAmount, nextCurrency, fxRate))
        : existing.amountCad;

    const nextBucket = body.bucket ?? existing.bucket;
    const nextAuditTag =
      body.auditTag !== undefined ? body.auditTag : (existing.auditTag ?? null);
    const nextIsTransfer =
      body.isTransfer !== undefined
        ? body.isTransfer
        : body.bucket !== undefined
          ? body.bucket === 'transfer'
          : existing.isTransfer;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE transactions
       SET account_id = ?,
           date = ?,
           description = ?,
           merchant = ?,
           amount = ?,
           currency = ?,
           amount_cad = ?,
           category = ?,
           bucket = ?,
           audit_tag = ?,
           is_transfer = ?,
           is_recurring = ?,
           pending = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      nextAccountId,
      body.date ?? existing.date,
      body.description ?? existing.description,
      body.merchant ?? existing.merchant,
      nextAmount,
      nextCurrency,
      nextAmountCad,
      body.category ?? existing.category,
      nextBucket,
      nextAuditTag,
      nextIsTransfer ? 1 : 0,
      body.isRecurring !== undefined ? (body.isRecurring ? 1 : 0) : existing.isRecurring ? 1 : 0,
      body.pending !== undefined ? (body.pending ? 1 : 0) : existing.pending ? 1 : 0,
      body.notes !== undefined ? body.notes : existing.notes,
      nowIso,
      id,
      workspace,
    );

    const updated = mapTransactionRow(
      normalizeRow(
        db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as Record<string, unknown>,
      )!,
    );
    const response: TransactionResponse = { transaction: updated };
    res.json(response);
  });

  router.post('/:id/split', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const splitLineSchema = z.object({
      amount: z.number().finite().refine((v) => Math.abs(v) > 0, {
        message: 'Each split amount must be non-zero',
      }),
      category: z.string().trim().min(1).max(100),
      bucket: bucketSchema,
      notes: z.string().trim().max(500).nullable().optional(),
    });
    const body = z
      .object({
        splits: z.array(splitLineSchema).min(2, 'At least 2 split lines are required').max(20),
      })
      .parse(req.body);

    const existing = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM transactions WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existing) {
      throw new HttpError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found');
    }

    const originalAmount = Number(existing.amount);
    const splitTotal = Math.round(body.splits.reduce((s, item) => s + item.amount, 0) * 100) / 100;
    if (Math.abs(splitTotal - originalAmount) > 0.01) {
      throw new HttpError(
        400,
        'SPLIT_TOTAL_MISMATCH',
        `Split amounts (${splitTotal.toFixed(2)}) must sum to the original amount (${originalAmount.toFixed(2)})`,
      );
    }

    const fxRate = getEffectiveFxRate(db).rate;
    const currency = String(existing.currency) as Currency;
    const fxMult = currency === 'USD' ? fxRate : 1;
    const nowIso = new Date().toISOString();
    const totalParts = body.splits.length;
    const createdIds: string[] = [id];

    runInTransaction(db, () => {
      const first = body.splits[0];
      const firstAmount = Math.round(first.amount * 100) / 100;
      const firstAmountCad = Math.round(firstAmount * fxMult * 100) / 100;
      const firstNote = first.notes?.trim()
        ? first.notes.trim()
        : existing.notes
          ? String(existing.notes)
          : `Split 1/${totalParts}`;

      db.prepare(
        `UPDATE transactions
         SET amount = ?, amount_cad = ?, category = ?, bucket = ?, is_transfer = ?, notes = ?, updated_at = ?
         WHERE id = ? AND workspace = ?`,
      ).run(
        firstAmount,
        firstAmountCad,
        first.category,
        first.bucket,
        first.bucket === 'transfer' ? 1 : 0,
        firstNote,
        nowIso,
        id,
        workspace,
      );

      const insertStmt = db.prepare(
        `INSERT INTO transactions (
           id, workspace, account_id, external_tx_id, date, description, merchant,
           amount, currency, amount_cad, category, bucket, audit_tag, is_transfer,
           transfer_pair_id, is_recurring, pending, notes, source, import_batch_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let i = 1; i < body.splits.length; i += 1) {
        const part = body.splits[i];
        const partId = crypto.randomUUID();
        const partAmount = Math.round(part.amount * 100) / 100;
        const partAmountCad = Math.round(partAmount * fxMult * 100) / 100;
        const partNote = part.notes?.trim() ? part.notes.trim() : `Split ${i + 1}/${totalParts}`;

        insertStmt.run(
          partId,
          workspace,
          String(existing.account_id),
          String(existing.date),
          String(existing.description),
          existing.merchant != null ? String(existing.merchant) : '',
          partAmount,
          currency,
          partAmountCad,
          part.category,
          part.bucket,
          existing.audit_tag != null ? String(existing.audit_tag) : null,
          part.bucket === 'transfer' ? 1 : 0,
          existing.is_recurring ? 1 : 0,
          existing.pending ? 1 : 0,
          partNote,
          String(existing.source),
          existing.import_batch_id != null ? String(existing.import_batch_id) : null,
          nowIso,
          nowIso,
        );
        createdIds.push(partId);
      }
    });

    const placeholders = createdIds.map(() => '?').join(', ');
    const splitRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM transactions WHERE id IN (${placeholders}) AND workspace = ? ORDER BY id ASC`)
        .all(...createdIds, workspace) as Record<string, unknown>[],
    ).map(mapTransactionRow);

    res.json({ transactions: splitRows });
  });

  router.delete('/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const existing = normalizeRow<{ id: string; transfer_pair_id: string | null }>(
      db
        .prepare(`SELECT id, transfer_pair_id FROM transactions WHERE id = ? AND workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!existing) {
      throw new HttpError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found');
    }

    runInTransaction(db, () => {
      if (existing.transfer_pair_id) {
        db.prepare(
          `UPDATE transactions SET transfer_pair_id = NULL, updated_at = ? WHERE id = ? AND workspace = ?`,
        ).run(new Date().toISOString(), existing.transfer_pair_id, workspace);
      }
      db.prepare(`DELETE FROM transactions WHERE id = ? AND workspace = ?`).run(id, workspace);
    });

    res.json({ ok: true, id });
  });

  return router;
}
