import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { normalizeRow, normalizeRows } from '../db/connection.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { getAuthenticatedUser } from '../middleware/pinAuth.js';
import { HttpError, resolveWorkspace } from './system.js';
import { enrichHoldings, toCad } from '@shared/analytics/portfolio';
import type {
  Account,
  EnrichedHolding,
  Holding,
  MarketQuote,
  RegisteredRoom,
  Workspace,
} from '@shared/types/finance';
import type {
  AccountResponse,
  AccountsListResponse,
  DashboardAccountSummary,
  DashboardRegisteredRoomSummary,
  RegisteredRoomsResponse,
} from '@shared/types/api';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function mapAccountRow(row: Record<string, unknown>): Account {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    connectionId: row.connection_id ? String(row.connection_id) : null,
    externalAccountId: row.external_account_id ? String(row.external_account_id) : null,
    institution: String(row.institution),
    name: String(row.name),
    mask: row.mask ? String(row.mask) : null,
    accountClass: row.account_class as Account['accountClass'],
    subtype: row.subtype as Account['subtype'],
    currency: row.currency as Account['currency'],
    balance: Number(row.balance),
    creditLimit:
      row.credit_limit === null || row.credit_limit === undefined ? null : Number(row.credit_limit),
    apr: row.apr === null || row.apr === undefined ? null : Number(row.apr),
    minimumPayment:
      row.minimum_payment === null || row.minimum_payment === undefined
        ? null
        : Number(row.minimum_payment),
    isHidden: Boolean(row.is_hidden),
    source: row.source as Account['source'],
    lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapHoldingRow(row: Record<string, unknown>): Holding {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    accountId: String(row.account_id),
    symbol: String(row.symbol),
    name: String(row.name),
    quantity: Number(row.quantity),
    avgCost: Number(row.avg_cost),
    currency: row.currency as Holding['currency'],
    assetClass: row.asset_class as Holding['assetClass'],
    sector: String(row.sector),
    geography: row.geography as Holding['geography'],
    targetWeight: Number(row.target_weight),
    annualDividendPerShare: Number(row.annual_dividend_per_share),
    source: row.source as Holding['source'],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapQuoteRow(row: Record<string, unknown>): MarketQuote {
  return {
    symbol: String(row.symbol),
    name: String(row.name),
    price: Number(row.price),
    previousClose: Number(row.previous_close),
    changePct: Number(row.change_pct),
    currency: row.currency as MarketQuote['currency'],
    assetType: row.asset_type as MarketQuote['assetType'],
    source: row.source as MarketQuote['source'],
    fetchedAt: String(row.fetched_at),
  };
}

export function mapRegisteredRoomRow(row: Record<string, unknown>): RegisteredRoom {
  return {
    id: String(row.id),
    workspace: row.workspace as Workspace,
    taxYear: Number(row.tax_year),
    accountType: row.account_type as RegisteredRoom['accountType'],
    annualLimit: Number(row.annual_limit),
    carryForwardRoom: Number(row.carry_forward_room),
    ytdContributions: Number(row.ytd_contributions),
    ytdWithdrawals: Number(row.ytd_withdrawals),
    notes: row.notes ? String(row.notes) : null,
    updatedAt: String(row.updated_at),
  };
}

export function enrichRegisteredRoom(room: RegisteredRoom): DashboardRegisteredRoomSummary {
  const totalRoom = round2(Math.max(0, room.annualLimit + room.carryForwardRoom));
  const remainingRoom = round2(Math.max(0, totalRoom - room.ytdContributions));
  const utilizationPct =
    totalRoom > 0 ? round2(Math.min(100, (room.ytdContributions / totalRoom) * 100)) : 0;

  return {
    ...room,
    totalRoom,
    remainingRoom,
    utilizationPct,
  };
}

export function getRegisteredRoomsSummary(
  db: DatabaseSync,
  workspace: Workspace,
): DashboardRegisteredRoomSummary[] {
  const rows = normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT * FROM registered_rooms WHERE workspace = ? ORDER BY tax_year DESC, account_type ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  return rows.map((r) => enrichRegisteredRoom(mapRegisteredRoomRow(r)));
}

export function loadWorkspaceAccountsAndSummary(
  db: DatabaseSync,
  workspace: Workspace,
  fxRate: number,
): {
  accounts: Account[];
  accountsSummary: DashboardAccountSummary[];
  holdings: Holding[];
  enrichedHoldings: EnrichedHolding[];
  quotes: MarketQuote[];
  quotesBySymbol: Record<string, MarketQuote>;
  accountsById: Record<string, Account>;
} {
  const accounts = normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT * FROM accounts WHERE workspace = ? ORDER BY account_class ASC, created_at ASC, id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  ).map(mapAccountRow);

  const holdings = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM holdings WHERE workspace = ? ORDER BY created_at ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(mapHoldingRow);

  const quotes = normalizeRows<Record<string, unknown>>(
    db.prepare(`SELECT * FROM market_quotes`).all() as Record<string, unknown>[],
  ).map(mapQuoteRow);

  const quotesBySymbol: Record<string, MarketQuote> = {};
  for (const q of quotes) {
    quotesBySymbol[q.symbol] = q;
  }

  const accountsById: Record<string, Account> = {};
  for (const a of accounts) {
    accountsById[a.id] = a;
  }

  const enrichedHoldings = enrichHoldings(holdings, quotesBySymbol, accountsById, fxRate);

  const holdingsValueByAccount = new Map<string, number>();
  for (const h of enrichedHoldings) {
    holdingsValueByAccount.set(
      h.accountId,
      (holdingsValueByAccount.get(h.accountId) ?? 0) + h.marketValueCad,
    );
  }

  const accountsSummary: DashboardAccountSummary[] = accounts.map((a) => {
    const cashBalanceCad = round2(toCad(a.balance, a.currency, fxRate));
    const holdingsValueCad = round2(holdingsValueByAccount.get(a.id) ?? 0);
    const totalValueCad = round2(cashBalanceCad + holdingsValueCad);
    return {
      ...a,
      holdingsValueCad,
      cashBalanceCad,
      totalValueCad,
    };
  });

  return {
    accounts,
    accountsSummary,
    holdings,
    enrichedHoldings,
    quotes,
    quotesBySymbol,
    accountsById,
  };
}

const accountClassSchema = z.enum(['banking', 'credit', 'investment', 'liability', 'asset']);
const accountSubtypeSchema = z.enum([
  'chequing',
  'savings',
  'credit_card',
  'tfsa',
  'rrsp',
  'fhsa',
  'non_reg',
  'resp',
  'mortgage',
  'loan',
  'loc',
  'property',
  'other',
]);
const currencySchema = z.enum(['CAD', 'USD']);

const createAccountSchema = z.object({
  institution: z.string().trim().min(1, 'Institution is required').max(120),
  name: z.string().trim().min(1, 'Account name is required').max(120),
  mask: z.string().trim().max(16).nullable().optional(),
  accountClass: accountClassSchema,
  subtype: accountSubtypeSchema,
  currency: currencySchema,
  balance: z.number().finite(),
  creditLimit: z.number().finite().nullable().optional(),
  apr: z.number().finite().min(0).max(100).nullable().optional(),
  minimumPayment: z.number().finite().min(0).nullable().optional(),
  isHidden: z.boolean().optional().default(false),
});

const updateAccountSchema = createAccountSchema.partial();

const upsertRegisteredRoomSchema = z.object({
  taxYear: z.number().int().min(2009).max(2100),
  accountType: z.enum(['tfsa', 'rrsp', 'fhsa']),
  annualLimit: z.number().finite().min(0),
  carryForwardRoom: z.number().finite().min(0),
  ytdContributions: z.number().finite().min(0),
  ytdWithdrawals: z.number().finite().min(0).optional().default(0),
  notes: z.string().max(500).nullable().optional(),
});

export function createAccountsRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
    const registeredRooms = getRegisteredRoomsSummary(db, workspace);

    const response: AccountsListResponse = {
      accounts: accountsSummary,
      registeredRooms,
      fxRate,
    };
    res.json(response);
  });

  router.post('/', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = createAccountSchema.parse(req.body);
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO accounts (
         id, workspace, connection_id, external_account_id, institution, name, mask,
         account_class, subtype, currency, balance, credit_limit, apr, minimum_payment,
         is_hidden, source, last_synced_at, created_at, updated_at
       ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', NULL, ?, ?)`,
    ).run(
      id,
      workspace,
      body.institution,
      body.name,
      body.mask ?? null,
      body.accountClass,
      body.subtype,
      body.currency,
      body.balance,
      body.creditLimit ?? null,
      body.apr ?? null,
      body.minimumPayment ?? null,
      body.isHidden ? 1 : 0,
      nowIso,
      nowIso,
    );

    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
    const created = accountsSummary.find((a) => a.id === id);
    if (!created) {
      throw new HttpError(500, 'ACCOUNT_CREATE_FAILED', 'Failed to retrieve newly created account');
    }

    const response: AccountResponse = { account: created };
    res.status(201).json(response);
  });

  router.get('/registered-rooms', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    let registeredRooms = getRegisteredRoomsSummary(db, workspace);
    if (typeof req.query.taxYear === 'string' && req.query.taxYear.trim() !== '') {
      const taxYear = z.coerce.number().int().min(2009).max(2100).parse(req.query.taxYear);
      registeredRooms = registeredRooms.filter((r) => r.taxYear === taxYear);
    }
    const response: RegisteredRoomsResponse = { registeredRooms };
    res.json(response);
  });

  router.put('/registered-rooms', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const body = upsertRegisteredRoomSchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const existing = normalizeRow<{ id: string }>(
      db
        .prepare(
          `SELECT id FROM registered_rooms WHERE workspace = ? AND tax_year = ? AND account_type = ?`,
        )
        .get(workspace, body.taxYear, body.accountType) as Record<string, unknown> | undefined,
    );

    const id = existing?.id ?? crypto.randomUUID();

    db.prepare(
      `INSERT INTO registered_rooms (
         id, workspace, tax_year, account_type, annual_limit, carry_forward_room,
         ytd_contributions, ytd_withdrawals, notes, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace, tax_year, account_type) DO UPDATE SET
         annual_limit = excluded.annual_limit,
         carry_forward_room = excluded.carry_forward_room,
         ytd_contributions = excluded.ytd_contributions,
         ytd_withdrawals = excluded.ytd_withdrawals,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
    ).run(
      id,
      workspace,
      body.taxYear,
      body.accountType,
      body.annualLimit,
      body.carryForwardRoom,
      body.ytdContributions,
      body.ytdWithdrawals ?? 0,
      body.notes ?? null,
      nowIso,
    );

    const registeredRooms = getRegisteredRoomsSummary(db, workspace);
    const response: RegisteredRoomsResponse = { registeredRooms };
    res.json(response);
  });

  router.patch('/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;
    const body = updateAccountSchema.parse(req.body);

    const existingRow = normalizeRow<Record<string, unknown>>(
      db.prepare(`SELECT * FROM accounts WHERE id = ? AND workspace = ?`).get(id, workspace) as
        | Record<string, unknown>
        | undefined,
    );
    if (!existingRow) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
    }

    const existing = mapAccountRow(existingRow);
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE accounts
       SET institution = ?,
           name = ?,
           mask = ?,
           account_class = ?,
           subtype = ?,
           currency = ?,
           balance = ?,
           credit_limit = ?,
           apr = ?,
           minimum_payment = ?,
           is_hidden = ?,
           updated_at = ?
       WHERE id = ? AND workspace = ?`,
    ).run(
      body.institution ?? existing.institution,
      body.name ?? existing.name,
      body.mask !== undefined ? body.mask : existing.mask,
      body.accountClass ?? existing.accountClass,
      body.subtype ?? existing.subtype,
      body.currency ?? existing.currency,
      body.balance ?? existing.balance,
      body.creditLimit !== undefined ? body.creditLimit : existing.creditLimit,
      body.apr !== undefined ? body.apr : existing.apr,
      body.minimumPayment !== undefined ? body.minimumPayment : existing.minimumPayment,
      body.isHidden !== undefined ? (body.isHidden ? 1 : 0) : existing.isHidden ? 1 : 0,
      nowIso,
      id,
      workspace,
    );

    const fxRate = getEffectiveFxRate(db, getAuthenticatedUser(req, db)?.fxOverride).rate;
    const { accountsSummary } = loadWorkspaceAccountsAndSummary(db, workspace, fxRate);
    const updated = accountsSummary.find((a) => a.id === id);
    if (!updated) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Account not found after update');
    }

    const response: AccountResponse = { account: updated };
    res.json(response);
  });

  router.delete('/:id', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const { id } = req.params;

    const result = db.prepare(`DELETE FROM accounts WHERE id = ? AND workspace = ?`).run(id, workspace);
    if (result.changes === 0) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
    }

    res.json({ ok: true, id });
  });

  return router;
}
