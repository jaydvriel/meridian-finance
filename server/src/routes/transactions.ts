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
import { HttpError, readSetting, resolveWorkspace, upsertSetting } from './system.js';
import { toCad } from '@shared/analytics/portfolio';
import { cleanMerchantName, normalizeMerchantKey } from '@shared/analytics/merchantCleaner';
import { buildMerchantHistory, suggestCategories } from '@shared/analytics/categorySuggestions';
import { findPossibleDuplicates } from '@shared/analytics/duplicates';
import type {
  Currency,
  Transaction,
  TransactionAuditTag,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type {
  AcceptReviewResponse,
  ApplyRulesResponse,
  DuplicatesResponse,
  ReviewQueueResponse,
  RulePreviewResponse,
  SavedViewsResponse,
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
    displayMerchant: row.display_merchant ? String(row.display_merchant) : null,
    reviewState:
      row.review_state === 'pending' || row.review_state === 'done'
        ? (row.review_state as 'pending' | 'done')
        : null,
    duplicateDismissed: Boolean(row.duplicate_dismissed),
    isTransfer: Boolean(row.is_transfer),
    transferPairId: row.transfer_pair_id ? String(row.transfer_pair_id) : null,
    ...('transfer_pair_date' in row
      ? { transferPairDate: row.transfer_pair_date ? String(row.transfer_pair_date) : null }
      : {}),
    ...('transfer_pair_account_id' in row
      ? {
          transferPairAccountId: row.transfer_pair_account_id
            ? String(row.transfer_pair_account_id)
            : null,
        }
      : {}),
    ...(row.account_name !== undefined && row.account_name !== null
      ? { accountName: String(row.account_name) }
      : {}),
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

const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => (typeof val === 'string' && val.trim() === '' ? undefined : val), schema);

const boolFlagQuerySchema = emptyToUndefined(z.enum(['true', 'false', '1', '0']).optional());

const listQuerySchema = z.object({
  search: z.string().optional(),
  accountId: z.string().optional(),
  category: z.string().optional(),
  categories: z.union([z.string(), z.array(z.string())]).optional(),
  bucket: emptyToUndefined(bucketSchema.optional()),
  auditTag: emptyToUndefined(z.enum(['remove', 'review', 'okay', 'untagged']).optional()),
  reviewState: emptyToUndefined(z.enum(['pending', 'done']).optional()),
  txId: z.string().optional(),
  direction: emptyToUndefined(z.enum(['inflow', 'outflow']).optional()),
  pendingOnly: boolFlagQuerySchema,
  recurringOnly: boolFlagQuerySchema,
  importBatchId: z.string().optional(),
  includeTransfers: boolFlagQuerySchema,
  from: emptyToUndefined(isoDateSchema.optional()),
  to: emptyToUndefined(isoDateSchema.optional()),
  limit: z.coerce.number().int().min(1).max(500).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

type ParsedListQuery = z.infer<typeof listQuerySchema>;

const TX_JOIN_FROM_SQL = `FROM transactions t
  LEFT JOIN accounts a ON a.id = t.account_id
  LEFT JOIN transactions tp ON tp.id = t.transfer_pair_id`;

const TX_ENRICHED_SELECT_SQL = `SELECT t.*,
  a.name AS account_name,
  tp.date AS transfer_pair_date,
  tp.account_id AS transfer_pair_account_id
  ${TX_JOIN_FROM_SQL}`;

function parseCategoriesFilter(raw: ParsedListQuery['categories']): string[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of arr) {
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function buildTransactionsWhere(
  workspace: Workspace,
  query: ParsedListQuery,
): {
  baseWhereSql: string;
  baseParams: SQLInputValue[];
  whereSql: string;
  params: SQLInputValue[];
} {
  const conditions: string[] = ['t.workspace = ?'];
  const params: SQLInputValue[] = [workspace];

  if (query.search && query.search.trim() !== '') {
    const rawSearch = query.search.trim();
    const term = `%${rawSearch.toLowerCase()}%`;
    const searchClauses = [
      `LOWER(t.description) LIKE ?`,
      `LOWER(t.merchant) LIKE ?`,
      `LOWER(t.category) LIKE ?`,
      `LOWER(COALESCE(t.notes, '')) LIKE ?`,
      `LOWER(COALESCE(t.display_merchant, '')) LIKE ?`,
    ];
    params.push(term, term, term, term, term);

    // Allow searching amounts like "109.03", "$109.03", "-109.03", "1,698.64", or "165"
    const numericCandidate = rawSearch.replace(/[$,\s+]/g, '');
    if (/^-?\d+(\.\d*)?$/.test(numericCandidate)) {
      const amtTerm = `%${numericCandidate}%`;
      const absCandidate = numericCandidate.replace(/^-/, '');
      const absTerm = `%${absCandidate}%`;
      searchClauses.push(
        `printf('%.2f', t.amount) LIKE ?`,
        `printf('%.2f', ABS(t.amount)) LIKE ?`,
        `printf('%.2f', t.amount_cad) LIKE ?`,
        `printf('%.2f', ABS(t.amount_cad)) LIKE ?`,
      );
      params.push(amtTerm, absTerm, amtTerm, absTerm);
    }

    conditions.push(`(${searchClauses.join(' OR ')})`);
  }

  if (query.accountId && query.accountId.trim() !== '') {
    conditions.push(`t.account_id = ?`);
    params.push(query.accountId.trim());
  }

  const categoryList = parseCategoriesFilter(query.categories);
  if (categoryList.length > 0) {
    conditions.push(`t.category IN (${categoryList.map(() => '?').join(', ')})`);
    params.push(...categoryList);
  } else if (query.category && query.category.trim() !== '') {
    conditions.push(`t.category = ?`);
    params.push(query.category.trim());
  }

  if (query.bucket) {
    conditions.push(`t.bucket = ?`);
    params.push(query.bucket);
  }

  if (query.direction === 'inflow') {
    conditions.push(`t.amount_cad > 0`);
  } else if (query.direction === 'outflow') {
    conditions.push(`t.amount_cad < 0`);
  }

  if (query.pendingOnly === 'true' || query.pendingOnly === '1') {
    conditions.push(`t.pending = 1`);
  }

  if (query.recurringOnly === 'true' || query.recurringOnly === '1') {
    conditions.push(`t.is_recurring = 1`);
  }

  if (query.importBatchId && query.importBatchId.trim() !== '') {
    conditions.push(`t.import_batch_id = ?`);
    params.push(query.importBatchId.trim());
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

  if (query.reviewState) {
    conditions.push(`t.review_state = ?`);
    params.push(query.reviewState);
  }

  const baseWhereSql = conditions.join(' AND ');
  const baseParams = [...params];

  if (query.auditTag === 'untagged') {
    conditions.push(`t.audit_tag IS NULL`);
  } else if (query.auditTag) {
    conditions.push(`t.audit_tag = ?`);
    params.push(query.auditTag);
  }

  return {
    baseWhereSql,
    baseParams,
    whereSql: conditions.join(' AND '),
    params,
  };
}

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
    const { whereSql, params } = buildTransactionsWhere(workspace, query);

    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT t.date, t.merchant, t.description, a.name AS account_name,
                  t.category, t.bucket, t.audit_tag, t.amount, t.currency,
                  t.amount_cad, t.is_transfer, t.pending, t.notes
           FROM transactions t
           LEFT JOIN accounts a ON a.id = t.account_id
           WHERE ${whereSql}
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

    const { baseWhereSql, baseParams, whereSql, params } = buildTransactionsWhere(workspace, query);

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
             COALESCE(SUM(CASE WHEN t.audit_tag = 'remove' AND t.amount_cad < 0 THEN ABS(t.amount_cad) ELSE 0 END), 0) AS remove_cad,
             COALESCE(SUM(CASE WHEN t.audit_tag = 'remove' AND t.amount_cad < 0 THEN 1 ELSE 0 END), 0) AS remove_cnt,
             COALESCE(SUM(CASE WHEN t.audit_tag = 'review' AND t.amount_cad < 0 THEN ABS(t.amount_cad) ELSE 0 END), 0) AS review_cad,
             COALESCE(SUM(CASE WHEN t.audit_tag = 'review' AND t.amount_cad < 0 THEN 1 ELSE 0 END), 0) AS review_cnt,
             COALESCE(SUM(CASE WHEN t.audit_tag = 'okay' AND t.amount_cad < 0 THEN ABS(t.amount_cad) ELSE 0 END), 0) AS okay_cad,
             COALESCE(SUM(CASE WHEN t.audit_tag = 'okay' AND t.amount_cad < 0 THEN 1 ELSE 0 END), 0) AS okay_cnt
           FROM transactions t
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
             COALESCE(SUM(CASE WHEN t.amount_cad < 0 THEN ABS(t.amount_cad) ELSE 0 END), 0) AS total_outflow_cad,
             COALESCE(SUM(CASE WHEN t.amount_cad > 0 THEN t.amount_cad ELSE 0 END), 0) AS total_inflow_cad
           FROM transactions t
           WHERE ${whereSql}`,
        )
        .get(...params) as Record<string, unknown>,
    )!;

    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `${TX_ENRICHED_SELECT_SQL}
           WHERE ${whereSql}
           ORDER BY t.date DESC, t.created_at DESC, t.id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, query.limit, query.offset) as Record<string, unknown>[],
    );

    let pageTxs = rows.map(mapTransactionRow);
    let totalCount = Number(aggRow.cnt);

    const targetTxId = query.txId?.trim();
    if (targetTxId && query.offset === 0 && !pageTxs.some((t) => t.id === targetTxId)) {
      const targetRow = normalizeRow<Record<string, unknown>>(
        db
          .prepare(`${TX_ENRICHED_SELECT_SQL} WHERE t.id = ? AND t.workspace = ?`)
          .get(targetTxId, workspace) as Record<string, unknown> | undefined,
      );
      if (targetRow) {
        pageTxs = [mapTransactionRow(targetRow), ...pageTxs];
        if (totalCount < pageTxs.length) {
          totalCount = pageTxs.length;
        }
      }
    }

    const dupIds = new Set<string>();
    for (const [a, b] of findPossibleDuplicates(pageTxs)) {
      dupIds.add(a.id);
      dupIds.add(b.id);
    }
    for (const t of pageTxs) t.isPossibleDuplicate = dupIds.has(t.id);

    const response: TransactionsListResponse = {
      transactions: pageTxs,
      totalCount,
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
    const displayMerchant = matchedRule?.merchantOverride || cleanMerchantName(merchant);
    const reviewState = category === 'Uncategorized' && !isTransfer ? 'pending' : 'done';

    db.prepare(
      `INSERT INTO transactions (
         id, workspace, account_id, external_tx_id, date, description, merchant,
         amount, currency, amount_cad, category, bucket, audit_tag, is_transfer, transfer_pair_id,
         is_recurring, pending, notes, source, import_batch_id, created_at, updated_at,
         display_merchant, review_state
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'manual', NULL, ?, ?, ?, ?)`,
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
      displayMerchant,
      reviewState,
    );

    const created = mapTransactionRow(
      normalizeRow(
        db
          .prepare(`${TX_ENRICHED_SELECT_SQL} WHERE t.id = ? AND t.workspace = ?`)
          .get(id, workspace) as Record<string, unknown>,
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
         SET category = ?, bucket = ?, is_transfer = ?, review_state = 'done', updated_at = ?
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

  const acceptReviewSchema = z.object({
    ids: z.array(z.string().min(1)).min(1).max(500),
    category: z.string().trim().min(1).max(100),
    bucket: bucketSchema,
  });

  const savedViewsSchema = z.object({
    views: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          name: z.string().trim().min(1).max(60),
          filters: z.record(z.string(), z.union([z.string(), z.boolean(), z.undefined()])),
        }),
      )
      .max(50),
  });

  const viewsKey = (workspace: string): string => `tx_saved_views_${workspace}`;

  const pendingCountFor = (workspace: string): number =>
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM transactions WHERE workspace = ? AND review_state = 'pending' AND is_transfer = 0 AND bucket != 'transfer'`,
          )
          .get(workspace) as { c: number }
      ).c,
    );

  router.get('/review', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const limit = z.coerce.number().int().min(1).max(500).optional().default(100).parse(req.query.limit);
    const pendingRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `${TX_ENRICHED_SELECT_SQL}
           WHERE t.workspace = ? AND t.review_state = 'pending' AND t.is_transfer = 0 AND t.bucket != 'transfer'
           ORDER BY t.date DESC, t.created_at DESC, t.id DESC LIMIT ?`,
        )
        .all(workspace, limit) as Record<string, unknown>[],
    );
    const historyRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT merchant, description, category, bucket, is_transfer FROM transactions
           WHERE workspace = ? AND (review_state IS NULL OR review_state != 'pending')`,
        )
        .all(workspace) as Record<string, unknown>[],
    );
    const history = buildMerchantHistory(
      historyRows.map((r) => ({
        merchant: String(r.merchant ?? ''),
        description: r.description != null ? String(r.description) : undefined,
        category: String(r.category),
        bucket: r.bucket as TransactionBucket,
        isTransfer: Boolean(r.is_transfer),
      })),
    );
    const rules = getWorkspaceRules(db, workspace);
    const items = pendingRows.map(mapTransactionRow).map((transaction) => ({
      transaction,
      suggestions: suggestCategories(
        { merchant: transaction.merchant, description: transaction.description },
        history,
        rules,
      ),
    }));
    const response: ReviewQueueResponse = { items, pendingCount: pendingCountFor(workspace) };
    res.json(response);
  });

  router.post('/review/accept', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = acceptReviewSchema.parse(req.body);
    const nowIso = new Date().toISOString();
    const updatedCount = runInTransaction(db, () => {
      const stmt = db.prepare(
        `UPDATE transactions
         SET category = ?, bucket = ?, is_transfer = CASE WHEN ? = 'transfer' THEN 1 ELSE is_transfer END,
             review_state = 'done', updated_at = ?
         WHERE id = ? AND workspace = ?`,
      );
      let count = 0;
      for (const id of body.ids) {
        count += Number(stmt.run(body.category, body.bucket, body.bucket, nowIso, id, workspace).changes);
      }
      return count;
    });
    const response: AcceptReviewResponse = { updatedCount, pendingCount: pendingCountFor(workspace) };
    res.json(response);
  });

  router.get('/rules/preview', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const q = z
      .object({ merchant: z.string().trim().min(1), category: z.string().trim().min(1) })
      .parse(req.query);
    const key = normalizeMerchantKey(q.merchant);
    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT merchant FROM transactions
           WHERE workspace = ? AND is_transfer = 0 AND bucket != 'transfer' AND category != ?`,
        )
        .all(workspace, q.category) as Record<string, unknown>[],
    );
    const matchCount = key
      ? rows.filter((r) => normalizeMerchantKey(String(r.merchant ?? '')) === key).length
      : 0;
    const response: RulePreviewResponse = { merchant: key, matchCount };
    res.json(response);
  });

  router.get('/duplicates', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `${TX_ENRICHED_SELECT_SQL}
           WHERE t.workspace = ? AND t.is_transfer = 0 AND t.bucket != 'transfer' AND t.date >= ?
           ORDER BY t.date DESC, t.id DESC`,
        )
        .all(workspace, since) as Record<string, unknown>[],
    );
    const pairs = findPossibleDuplicates(rows.map(mapTransactionRow)).map(([a, b]) => ({
      id: `${a.id}:${b.id}`,
      a,
      b,
    }));
    const response: DuplicatesResponse = { pairs };
    res.json(response);
  });

  router.get('/views', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    let views: SavedViewsResponse['views'] = [];
    try {
      const raw = readSetting(db, viewsKey(workspace));
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        views = Array.isArray(parsed) ? (parsed as SavedViewsResponse['views']) : [];
      }
    } catch {
      views = [];
    }
    const response: SavedViewsResponse = { views };
    res.json(response);
  });

  router.put('/views', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = savedViewsSchema.parse(req.body);
    const views = body.views.map((v) => ({ id: v.id, name: v.name, filters: v.filters }));
    upsertSetting(db, viewsKey(workspace), JSON.stringify(views));
    const response: SavedViewsResponse = { views };
    res.json(response);
  });

  router.get('/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const row = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`${TX_ENRICHED_SELECT_SQL} WHERE t.id = ? AND t.workspace = ?`)
        .get(id, workspace) as Record<string, unknown> | undefined,
    );
    if (!row) {
      throw new HttpError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found');
    }
    const response: TransactionResponse = { transaction: mapTransactionRow(row) };
    res.json(response);
  });

  router.post('/:id/dismiss-duplicate', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const result = db
      .prepare(`UPDATE transactions SET duplicate_dismissed = 1 WHERE id = ? AND workspace = ?`)
      .run(req.params.id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found');
    }
    res.json({ ok: true });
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
           review_state = ?,
           display_merchant = ?,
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
      body.category !== undefined || body.bucket !== undefined
        ? 'done'
        : (existing.reviewState ?? null),
      body.merchant !== undefined ? cleanMerchantName(body.merchant) : (existing.displayMerchant ?? null),
      nowIso,
      id,
      workspace,
    );

    const updated = mapTransactionRow(
      normalizeRow(
        db
          .prepare(`${TX_ENRICHED_SELECT_SQL} WHERE t.id = ? AND t.workspace = ?`)
          .get(id, workspace) as Record<string, unknown>,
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

    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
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
         SET amount = ?, amount_cad = ?, category = ?, bucket = ?, is_transfer = ?, notes = ?, review_state = 'done', updated_at = ?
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
           created_at, updated_at, display_merchant, review_state
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'done')`,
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
          existing.display_merchant != null
            ? String(existing.display_merchant)
            : cleanMerchantName(String(existing.merchant ?? '')),
        );
        createdIds.push(partId);
      }
    });

    const placeholders = createdIds.map(() => '?').join(', ');
    const splitRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `${TX_ENRICHED_SELECT_SQL} WHERE t.id IN (${placeholders}) AND t.workspace = ? ORDER BY t.id ASC`,
        )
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
