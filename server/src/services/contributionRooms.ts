import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { toCad } from '@shared/analytics/portfolio';
import type {
  ContributionRoomBucket,
  ContributionRoomResponse,
  DashboardRegisteredRoomSummary,
} from '@shared/types/api';
import type {
  RegisteredAccountType,
  RegisteredYtdMode,
  Workspace,
} from '@shared/types/finance';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';

const DEFAULT_FX_RATE = 1.385;

const DEFAULT_ANNUAL_LIMITS: Record<RegisteredAccountType, number> = {
  tfsa: 7000,
  fhsa: 8000,
  rrsp: 0,
};

const REGISTERED_LABELS: Record<RegisteredAccountType, string> = {
  tfsa: 'TFSA',
  rrsp: 'RRSP',
  fhsa: 'FHSA',
};

const ROOM_ORDER: Record<RegisteredAccountType, number> = {
  tfsa: 0,
  rrsp: 1,
  fhsa: 2,
};

const ACCOUNT_TYPES: readonly RegisteredAccountType[] = ['tfsa', 'rrsp', 'fhsa'];

export interface ContributionRoomServiceOptions {
  /** When false, 'fhsa' is omitted from returned rooms/buckets. Defaults to true when omitted. */
  fhsaEligible?: boolean;
  fxRate?: number;
  taxYear?: number;
}

export interface UpsertUnifiedRoomInput {
  taxYear: number;
  accountType: RegisteredAccountType;
  annualLimit: number;
  carryForwardRoom: number;
  ytdContributions?: number;
  ytdWithdrawals?: number;
  ytdMode?: RegisteredYtdMode;
  notes?: string | null;
}

export type UpsertUnifiedRoomBatchEntry = Omit<UpsertUnifiedRoomInput, 'taxYear'>;

interface LegacyContributionLimitEntry {
  annualLimit?: number;
  carryForwardRoom?: number;
  ytdContributions?: number;
}

interface LegacyContributionConfig {
  taxYear?: number;
  limits?: Partial<Record<RegisteredAccountType, LegacyContributionLimitEntry>>;
  updatedAt?: string;
}

function round2(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function getTorontoTaxYear(): number {
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(
    new Date(),
  );
  const year = Number(iso.slice(0, 4));
  return Number.isInteger(year) && year >= 2009 && year <= 2100 ? year : new Date().getUTCFullYear();
}

function safeFxRate(fxRate?: number): number {
  return fxRate !== undefined && Number.isFinite(fxRate) && fxRate > 0 ? fxRate : DEFAULT_FX_RATE;
}

export function resolveFhsaEligibility(db: DatabaseSync, userId?: string | null): boolean {
  const key = userId ? `fhsa_eligible_${userId}` : 'fhsa_eligible';
  const row = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
      | Record<string, unknown>
      | undefined,
  );
  return row?.value === '1';
}

function defaultStarterNotes(taxYear: number, accountType: RegisteredAccountType): string {
  switch (accountType) {
    case 'tfsa':
      return `${taxYear} CRA TFSA dollar limit ($7,000)`;
    case 'fhsa':
      return `${taxYear} CRA FHSA annual participation limit ($8,000)`;
    case 'rrsp':
      return `Set your ${taxYear} RRSP deduction limit from your CRA Notice of Assessment`;
  }
}

function migrateLegacyContributionRoomSetting(db: DatabaseSync, workspace: Workspace): void {
  const migratedKey = `contribution_room_migrated_${workspace}`;
  const migratedRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = ?`)
    .get(migratedKey) as { value: string } | undefined;
  if (migratedRow?.value === '1') {
    return;
  }

  const legacyKey = `contribution_room_${workspace}`;
  const legacyRow = normalizeRow<{ value: string; updated_at: string }>(
    db.prepare(`SELECT value, updated_at FROM app_settings WHERE key = ?`).get(legacyKey) as
      | Record<string, unknown>
      | undefined,
  );

  runInTransaction(db, () => {
    const nowIso = new Date().toISOString();

    if (legacyRow?.value) {
      try {
        const parsed = JSON.parse(legacyRow.value) as LegacyContributionConfig;
        const legacyYear =
          typeof parsed.taxYear === 'number' &&
          Number.isInteger(parsed.taxYear) &&
          parsed.taxYear >= 2009 &&
          parsed.taxYear <= 2100
            ? parsed.taxYear
            : getTorontoTaxYear();
        const legacyUpdatedAt = parsed.updatedAt || legacyRow.updated_at || nowIso;

        for (const accountType of ACCOUNT_TYPES) {
          const entry = parsed.limits?.[accountType];
          if (!entry) continue;

          const annualLimit =
            typeof entry.annualLimit === 'number' && Number.isFinite(entry.annualLimit)
              ? Math.max(0, round2(entry.annualLimit))
              : DEFAULT_ANNUAL_LIMITS[accountType];
          const carryForwardRoom =
            typeof entry.carryForwardRoom === 'number' && Number.isFinite(entry.carryForwardRoom)
              ? Math.max(0, round2(entry.carryForwardRoom))
              : 0;
          const legacyManualYtd =
            typeof entry.ytdContributions === 'number' && Number.isFinite(entry.ytdContributions)
              ? Math.max(0, round2(entry.ytdContributions))
              : 0;

          const existing = normalizeRow<{
            id: string;
            annual_limit: number;
            carry_forward_room: number;
            ytd_contributions: number;
            ytd_withdrawals: number;
            notes: string | null;
            updated_at: string;
          }>(
            db
              .prepare(
                `SELECT id, annual_limit, carry_forward_room, ytd_contributions, ytd_withdrawals, notes, updated_at
                 FROM registered_rooms
                 WHERE workspace = ? AND tax_year = ? AND account_type = ?`,
              )
              .get(workspace, legacyYear, accountType) as Record<string, unknown> | undefined,
          );

          if (!existing) {
            db.prepare(
              `INSERT OR IGNORE INTO registered_rooms (
                 id, workspace, tax_year, account_type, annual_limit, carry_forward_room,
                 ytd_contributions, ytd_withdrawals, ytd_mode, notes, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            ).run(
              crypto.randomUUID(),
              workspace,
              legacyYear,
              accountType,
              annualLimit,
              carryForwardRoom,
              legacyManualYtd,
              legacyManualYtd > 0 ? 'manual' : 'auto',
              null,
              legacyUpdatedAt,
            );
          } else {
            const isUntouchedStarter =
              Number(existing.annual_limit) === DEFAULT_ANNUAL_LIMITS[accountType] &&
              Number(existing.carry_forward_room) === 0 &&
              Number(existing.ytd_contributions) === 0 &&
              Number(existing.ytd_withdrawals) === 0 &&
              (!existing.notes ||
                existing.notes.includes('CRA') ||
                existing.notes.includes('Notice of Assessment'));
            const legacyHasCustomValues =
              annualLimit !== DEFAULT_ANNUAL_LIMITS[accountType] ||
              carryForwardRoom > 0 ||
              legacyManualYtd > 0;

            if (
              isUntouchedStarter &&
              legacyHasCustomValues &&
              legacyUpdatedAt >= String(existing.updated_at)
            ) {
              db.prepare(
                `UPDATE registered_rooms
                 SET annual_limit = ?,
                     carry_forward_room = ?,
                     ytd_contributions = CASE WHEN ? > 0 THEN ? ELSE ytd_contributions END,
                     ytd_mode = CASE WHEN ? > 0 THEN 'manual' ELSE ytd_mode END,
                     updated_at = ?
                 WHERE id = ?`,
              ).run(
                annualLimit,
                carryForwardRoom,
                legacyManualYtd,
                legacyManualYtd,
                legacyManualYtd,
                legacyUpdatedAt,
                existing.id,
              );
            }
          }
        }
      } catch {
        // Ignore malformed legacy JSON; do not block room loading
      }
    }

    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
    ).run(migratedKey, nowIso);
  });
}

function ensureStarterRoomsForYear(db: DatabaseSync, workspace: Workspace, taxYear: number): void {
  const row = normalizeRow<{ cnt: number }>(
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM registered_rooms WHERE workspace = ? AND tax_year = ?`,
      )
      .get(workspace, taxYear) as Record<string, unknown> | undefined,
  );
  if (row && Number(row.cnt) > 0) {
    return;
  }

  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO registered_rooms (
       id, workspace, tax_year, account_type, annual_limit, carry_forward_room,
       ytd_contributions, ytd_withdrawals, ytd_mode, notes, updated_at
     ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 'auto', ?, ?)`,
  );

  for (const accountType of ACCOUNT_TYPES) {
    stmt.run(
      crypto.randomUUID(),
      workspace,
      taxYear,
      accountType,
      DEFAULT_ANNUAL_LIMITS[accountType],
      defaultStarterNotes(taxYear, accountType),
      nowIso,
    );
  }
}

function loadAutoYtdByYearType(
  db: DatabaseSync,
  workspace: Workspace,
  fxRate: number,
  taxYear?: number,
): Map<string, number> {
  const rate = safeFxRate(fxRate);
  const rows = normalizeRows<{
    tax_year: string;
    subtype: RegisteredAccountType;
    amount: number;
    currency: string;
  }>(
    (taxYear !== undefined
      ? db
          .prepare(
            `SELECT substr(ia.date, 1, 4) AS tax_year, a.subtype, ia.amount, ia.currency
             FROM investment_activities ia
             INNER JOIN accounts a ON a.id = ia.account_id
             WHERE ia.workspace = ?
               AND ia.type = 'deposit'
               AND substr(ia.date, 1, 4) = ?
               AND a.subtype IN ('tfsa', 'rrsp', 'fhsa')`,
          )
          .all(workspace, String(taxYear))
      : db
          .prepare(
            `SELECT substr(ia.date, 1, 4) AS tax_year, a.subtype, ia.amount, ia.currency
             FROM investment_activities ia
             INNER JOIN accounts a ON a.id = ia.account_id
             WHERE ia.workspace = ?
               AND ia.type = 'deposit'
               AND a.subtype IN ('tfsa', 'rrsp', 'fhsa')`,
          )
          .all(workspace)) as Record<string, unknown>[],
  );

  const totals = new Map<string, number>();
  for (const r of rows) {
    const yr = Number(r.tax_year);
    if (!Number.isInteger(yr)) continue;
    const amt = Math.max(0, Number(r.amount) || 0);
    const cad = toCad(amt, r.currency === 'USD' ? 'USD' : 'CAD', rate);
    const key = `${yr}:${r.subtype}`;
    totals.set(key, (totals.get(key) ?? 0) + cad);
  }
  return totals;
}

function loadVisibleAccountIdsBySubtype(
  db: DatabaseSync,
  workspace: Workspace,
): Record<RegisteredAccountType, string[]> {
  const rows = normalizeRows<{ id: string; subtype: RegisteredAccountType }>(
    db
      .prepare(
        `SELECT id, subtype
         FROM accounts
         WHERE workspace = ?
           AND is_hidden = 0
           AND subtype IN ('tfsa', 'rrsp', 'fhsa')
         ORDER BY created_at ASC, id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  const grouped: Record<RegisteredAccountType, string[]> = {
    tfsa: [],
    rrsp: [],
    fhsa: [],
  };
  for (const r of rows) {
    if (r.subtype in grouped) {
      grouped[r.subtype].push(String(r.id));
    }
  }
  return grouped;
}

export function listUnifiedRooms(
  db: DatabaseSync,
  workspace: Workspace,
  opts: ContributionRoomServiceOptions = {},
): DashboardRegisteredRoomSummary[] {
  migrateLegacyContributionRoomSetting(db, workspace);

  const currentYear = getTorontoTaxYear();
  if (opts.taxYear === undefined || opts.taxYear === currentYear) {
    ensureStarterRoomsForYear(db, workspace, currentYear);
  }

  const rows = normalizeRows<Record<string, unknown>>(
    (opts.taxYear !== undefined
      ? db
          .prepare(
            `SELECT * FROM registered_rooms WHERE workspace = ? AND tax_year = ? ORDER BY tax_year DESC, account_type ASC`,
          )
          .all(workspace, opts.taxYear)
      : db
          .prepare(
            `SELECT * FROM registered_rooms WHERE workspace = ? ORDER BY tax_year DESC, account_type ASC`,
          )
          .all(workspace)) as Record<string, unknown>[],
  );

  const fxRate = safeFxRate(opts.fxRate);
  const fhsaEligible = opts.fhsaEligible ?? true;
  const autoByYearType = loadAutoYtdByYearType(db, workspace, fxRate, opts.taxYear);
  const accountIdsByType = loadVisibleAccountIdsBySubtype(db, workspace);

  const summaries: DashboardRegisteredRoomSummary[] = [];

  for (const row of rows) {
    const accountType = row.account_type as RegisteredAccountType;
    if (!fhsaEligible && accountType === 'fhsa') {
      continue;
    }

    const taxYear = Number(row.tax_year);
    const annualLimit = round2(Math.max(0, Number(row.annual_limit) || 0));
    const carryForwardRoom = round2(Math.max(0, Number(row.carry_forward_room) || 0));
    const storedYtd = round2(Math.max(0, Number(row.ytd_contributions) || 0));
    const ytdWithdrawals = round2(Math.max(0, Number(row.ytd_withdrawals) || 0));
    const ytdMode: RegisteredYtdMode = row.ytd_mode === 'manual' ? 'manual' : 'auto';
    const autoYtdContributions = round2(
      Math.max(0, autoByYearType.get(`${taxYear}:${accountType}`) ?? 0),
    );

    const ytdContributions =
      ytdMode === 'manual'
        ? storedYtd
        : autoYtdContributions > 0
          ? autoYtdContributions
          : storedYtd;

    const totalRoom = round2(Math.max(0, annualLimit + carryForwardRoom));
    const remainingRoom = round2(Math.max(0, totalRoom - ytdContributions));
    const utilizationPct =
      totalRoom > 0 ? round2(Math.min(100, (ytdContributions / totalRoom) * 100)) : 0;

    summaries.push({
      id: String(row.id),
      workspace: row.workspace as Workspace,
      taxYear,
      accountType,
      annualLimit,
      carryForwardRoom,
      ytdContributions,
      ytdWithdrawals,
      ytdMode,
      autoYtdContributions,
      accountIds: accountIdsByType[accountType] ?? [],
      notes: row.notes ? String(row.notes) : null,
      updatedAt: String(row.updated_at),
      totalRoom,
      remainingRoom,
      utilizationPct,
    });
  }

  summaries.sort(
    (a, b) => b.taxYear - a.taxYear || ROOM_ORDER[a.accountType] - ROOM_ORDER[b.accountType],
  );

  return summaries;
}

function upsertRoomRow(
  db: DatabaseSync,
  workspace: Workspace,
  input: UpsertUnifiedRoomInput,
  autoYtdMap: Map<string, number>,
  nowIso: string,
): void {
  const existing = normalizeRow<{
    id: string;
    ytd_contributions: number;
    ytd_withdrawals: number;
    ytd_mode: string | null;
    notes: string | null;
  }>(
    db
      .prepare(
        `SELECT id, ytd_contributions, ytd_withdrawals, ytd_mode, notes
         FROM registered_rooms
         WHERE workspace = ? AND tax_year = ? AND account_type = ?`,
      )
      .get(workspace, input.taxYear, input.accountType) as Record<string, unknown> | undefined,
  );

  const id = existing?.id ?? crypto.randomUUID();
  const annualLimit = round2(Math.max(0, input.annualLimit));
  const carryForwardRoom = round2(Math.max(0, input.carryForwardRoom));
  const autoYtd = round2(Math.max(0, autoYtdMap.get(`${input.taxYear}:${input.accountType}`) ?? 0));
  const existingMode: RegisteredYtdMode = existing?.ytd_mode === 'manual' ? 'manual' : 'auto';
  const existingStoredYtd = round2(Math.max(0, Number(existing?.ytd_contributions) || 0));

  let nextYtdMode: RegisteredYtdMode;
  let nextStoredYtd: number;

  if (input.ytdMode !== undefined) {
    nextYtdMode = input.ytdMode;
    if (nextYtdMode === 'manual') {
      nextStoredYtd =
        input.ytdContributions !== undefined
          ? round2(Math.max(0, input.ytdContributions))
          : existingStoredYtd > 0
            ? existingStoredYtd
            : autoYtd;
    } else {
      nextStoredYtd =
        input.ytdContributions !== undefined
          ? round2(Math.max(0, input.ytdContributions))
          : existingMode === 'auto'
            ? existingStoredYtd
            : 0;
    }
  } else if (input.ytdContributions !== undefined) {
    const provided = round2(Math.max(0, input.ytdContributions));
    if (Math.abs(provided - autoYtd) > 0.009) {
      nextYtdMode = 'manual';
      nextStoredYtd = provided;
    } else {
      nextYtdMode = existingMode;
      nextStoredYtd = provided;
    }
  } else {
    nextYtdMode = existingMode;
    nextStoredYtd = existingStoredYtd;
  }

  const nextWithdrawals =
    input.ytdWithdrawals !== undefined
      ? round2(Math.max(0, input.ytdWithdrawals))
      : round2(Math.max(0, Number(existing?.ytd_withdrawals) || 0));

  const nextNotes =
    input.notes !== undefined ? input.notes : existing?.notes ? String(existing.notes) : null;

  db.prepare(
    `INSERT INTO registered_rooms (
       id, workspace, tax_year, account_type, annual_limit, carry_forward_room,
       ytd_contributions, ytd_withdrawals, ytd_mode, notes, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace, tax_year, account_type) DO UPDATE SET
       annual_limit = excluded.annual_limit,
       carry_forward_room = excluded.carry_forward_room,
       ytd_contributions = excluded.ytd_contributions,
       ytd_withdrawals = excluded.ytd_withdrawals,
       ytd_mode = excluded.ytd_mode,
       notes = excluded.notes,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    workspace,
    input.taxYear,
    input.accountType,
    annualLimit,
    carryForwardRoom,
    nextStoredYtd,
    nextWithdrawals,
    nextYtdMode,
    nextNotes,
    nowIso,
  );
}

export function upsertUnifiedRoom(
  db: DatabaseSync,
  workspace: Workspace,
  input: UpsertUnifiedRoomInput,
  opts: ContributionRoomServiceOptions = {},
): DashboardRegisteredRoomSummary[] {
  migrateLegacyContributionRoomSetting(db, workspace);
  const fxRate = safeFxRate(opts.fxRate);
  const autoYtdMap = loadAutoYtdByYearType(db, workspace, fxRate, input.taxYear);
  const nowIso = new Date().toISOString();

  runInTransaction(db, () => {
    upsertRoomRow(db, workspace, input, autoYtdMap, nowIso);
  });

  return listUnifiedRooms(db, workspace, opts);
}

export function upsertUnifiedRoomsBatch(
  db: DatabaseSync,
  workspace: Workspace,
  taxYear: number,
  buckets: UpsertUnifiedRoomBatchEntry[],
  opts: ContributionRoomServiceOptions = {},
): DashboardRegisteredRoomSummary[] {
  migrateLegacyContributionRoomSetting(db, workspace);
  const fxRate = safeFxRate(opts.fxRate);
  const autoYtdMap = loadAutoYtdByYearType(db, workspace, fxRate, taxYear);
  const nowIso = new Date().toISOString();

  runInTransaction(db, () => {
    for (const bucket of buckets) {
      upsertRoomRow(db, workspace, { ...bucket, taxYear }, autoYtdMap, nowIso);
    }
  });

  return listUnifiedRooms(db, workspace, { ...opts, taxYear });
}

export function toContributionRoomResponse(
  rooms: DashboardRegisteredRoomSummary[],
  taxYear?: number,
): ContributionRoomResponse {
  const targetYear =
    taxYear ??
    (rooms.length > 0 ? Math.max(...rooms.map((r) => r.taxYear)) : getTorontoTaxYear());

  const yearRooms = rooms
    .filter((r) => r.taxYear === targetYear)
    .sort((a, b) => ROOM_ORDER[a.accountType] - ROOM_ORDER[b.accountType]);

  const buckets: ContributionRoomBucket[] = yearRooms.map((r) => {
    const totalRoom = round2(Math.max(0, r.annualLimit + r.carryForwardRoom));
    const ytdContributed = round2(r.ytdContributions);
    const remainingRoom = round2(totalRoom - ytdContributed);
    const utilizationPct =
      totalRoom > 0 ? round2(Math.min(100, (ytdContributed / totalRoom) * 100)) : 0;

    return {
      accountType: r.accountType,
      label: REGISTERED_LABELS[r.accountType],
      annualLimit: r.annualLimit,
      carryForwardRoom: r.carryForwardRoom,
      totalRoom,
      ytdContributed,
      remainingRoom,
      utilizationPct,
      ytdMode: r.ytdMode ?? 'auto',
      autoYtdContributions: r.autoYtdContributions ?? 0,
      ytdWithdrawals: r.ytdWithdrawals,
      accountIds: r.accountIds ?? [],
      notes: r.notes,
    };
  });

  const latestUpdatedAt =
    yearRooms.reduce<string>((latest, r) => (r.updatedAt > latest ? r.updatedAt : latest), '') ||
    new Date().toISOString();

  return {
    taxYear: targetYear,
    buckets,
    updatedAt: latestUpdatedAt,
  };
}
