import type { DatabaseSync } from 'node:sqlite';
import { isInMemoryDatabase, normalizeRow, normalizeRows } from '../db/connection.js';
import { resolveFxOverrideForWorkspace, syncPlaidConnection } from './plaidService.js';
import { syncSnapTradeAccount } from './snaptradeService.js';
import { getEffectiveFxRate, refreshMarketQuotesAndBenchmarks } from './marketDataService.js';
import type {
  AutoSyncRunDetail,
  AutoSyncRunResponse,
  AutoSyncStatusResponse,
  AutoSyncSummary,
  UpdateAutoSyncConfigRequest,
} from '@shared/types/api';
import type { ConnectionProvider, ConnectionStatus, Workspace } from '@shared/types/finance';

const DEFAULT_INTERVAL_HOURS = 24;
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 168;
const INITIAL_BOOT_DELAY_MS = 45_000;
const POLL_INTERVAL_MS = 15 * 60 * 1000;

const KEY_ENABLED = 'auto_sync_enabled';
const KEY_INTERVAL_HOURS = 'auto_sync_interval_hours';
const KEY_LAST_RUN_AT = 'auto_sync_last_run_at';
const KEY_LAST_SUMMARY = 'auto_sync_last_summary';

interface EligibleConnectionRow {
  id: string;
  workspace: Workspace;
  provider: ConnectionProvider;
  institution_name: string;
  status: ConnectionStatus;
  created_at: string;
}

export interface AutoSyncSchedulerHandle {
  stop: () => void;
}

export interface RunAutoSyncOptions {
  workspace?: Workspace;
  skipQuotes?: boolean;
  fxOverride?: number | null;
}

export interface StartAutoSyncOptions {
  initialDelayMs?: number;
  pollIntervalMs?: number;
  skipQuotes?: boolean;
}

let isAutoSyncRunning = false;

function settingKeyForWorkspace(baseKey: string, workspaceFilter?: Workspace): string {
  if (!workspaceFilter || workspaceFilter === 'live' || workspaceFilter === 'demo') {
    return baseKey;
  }
  return `${baseKey}_${workspaceFilter}`;
}

function readSetting(db: DatabaseSync, key: string): string | null {
  const row = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
      | Record<string, unknown>
      | undefined,
  );
  return row ? row.value : null;
}

function upsertSetting(db: DatabaseSync, key: string, value: string): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(key, value, now);
}

function clampIntervalHours(raw: unknown): number {
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(parsed)) {
    return DEFAULT_INTERVAL_HOURS;
  }
  return Math.min(MAX_INTERVAL_HOURS, Math.max(MIN_INTERVAL_HOURS, Math.trunc(parsed)));
}

function resolveAutoSyncEnabled(db: DatabaseSync, workspaceFilter?: Workspace): boolean {
  const stored = readSetting(db, settingKeyForWorkspace(KEY_ENABLED, workspaceFilter));
  if (stored !== null) {
    return stored !== '0' && stored.toLowerCase() !== 'false';
  }
  const envVal = process.env.MERIDIAN_AUTO_SYNC?.trim().toLowerCase();
  if (envVal === '0' || envVal === 'false') {
    return false;
  }
  return true;
}

function resolveAutoSyncIntervalHours(db: DatabaseSync, workspaceFilter?: Workspace): number {
  const stored = readSetting(db, settingKeyForWorkspace(KEY_INTERVAL_HOURS, workspaceFilter));
  if (stored !== null) {
    return clampIntervalHours(stored);
  }
  const envVal = process.env.MERIDIAN_AUTO_SYNC_INTERVAL_HOURS;
  if (envVal !== undefined && envVal.trim() !== '') {
    return clampIntervalHours(envVal);
  }
  return DEFAULT_INTERVAL_HOURS;
}

function parseLastSummary(raw: string | null): AutoSyncSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AutoSyncSummary;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.details)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function filterSummaryForWorkspace(
  summary: AutoSyncSummary | null,
  workspaceFilter?: Workspace,
): AutoSyncSummary | null {
  if (!summary) return null;
  if (!workspaceFilter) return summary;

  const details = summary.details.filter((d) => d.workspace === workspaceFilter);
  if (details.length === 0 && summary.details.length > 0) {
    return null;
  }

  let syncedConnections = 0;
  let failedConnections = 0;
  let needsReauth = 0;
  for (const d of details) {
    if (d.status === 'synced') syncedConnections += 1;
    else if (d.status === 'needs_reauth') needsReauth += 1;
    else failedConnections += 1;
  }

  return {
    ranAt: summary.ranAt,
    syncedConnections,
    failedConnections,
    needsReauth,
    quotesRefreshed: summary.quotesRefreshed,
    details,
  };
}

function countEligibleConnections(db: DatabaseSync, workspaceFilter?: Workspace): number {
  if (workspaceFilter === 'demo') {
    return 0;
  }
  if (workspaceFilter) {
    const row = normalizeRow<{ cnt: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM connections WHERE workspace = ? AND workspace != 'demo' AND status IN ('connected', 'error')`,
        )
        .get(workspaceFilter) as Record<string, unknown> | undefined,
    );
    return Number(row?.cnt ?? 0);
  }
  const row = normalizeRow<{ cnt: number }>(
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM connections WHERE workspace != 'demo' AND status IN ('connected', 'error')`,
      )
      .get() as Record<string, unknown> | undefined,
  );
  return Number(row?.cnt ?? 0);
}

export function getAutoSyncStatus(
  db: DatabaseSync,
  workspaceFilter?: Workspace,
): AutoSyncStatusResponse {
  const enabled = resolveAutoSyncEnabled(db, workspaceFilter);
  const intervalHours = resolveAutoSyncIntervalHours(db, workspaceFilter);
  const lastRunAtRaw = readSetting(db, settingKeyForWorkspace(KEY_LAST_RUN_AT, workspaceFilter));
  const lastRunAt = lastRunAtRaw && Number.isFinite(Date.parse(lastRunAtRaw)) ? lastRunAtRaw : null;
  const eligibleConnections = countEligibleConnections(db, workspaceFilter);
  const lastSummary = filterSummaryForWorkspace(
    parseLastSummary(readSetting(db, settingKeyForWorkspace(KEY_LAST_SUMMARY, workspaceFilter))),
    workspaceFilter,
  );

  let nextRunAt: string | null = null;
  if (enabled && eligibleConnections > 0 && lastRunAt) {
    const nextMs = Date.parse(lastRunAt) + intervalHours * 3_600_000;
    if (Number.isFinite(nextMs)) {
      nextRunAt = new Date(nextMs).toISOString();
    }
  }

  return {
    enabled,
    intervalHours,
    running: isAutoSyncRunning,
    lastRunAt,
    nextRunAt,
    eligibleConnections,
    lastSummary,
  };
}

export function updateAutoSyncConfig(
  db: DatabaseSync,
  patch: UpdateAutoSyncConfigRequest,
  workspaceFilter?: Workspace,
): AutoSyncStatusResponse {
  if (patch.enabled !== undefined) {
    upsertSetting(
      db,
      settingKeyForWorkspace(KEY_ENABLED, workspaceFilter),
      patch.enabled ? '1' : '0',
    );
  }
  if (patch.intervalHours !== undefined) {
    upsertSetting(
      db,
      settingKeyForWorkspace(KEY_INTERVAL_HOURS, workspaceFilter),
      String(clampIntervalHours(patch.intervalHours)),
    );
  }
  return getAutoSyncStatus(db, workspaceFilter);
}

export async function runAutoSyncNow(
  db: DatabaseSync,
  options: RunAutoSyncOptions = {},
): Promise<AutoSyncRunResponse> {
  const workspaceFilter = options.workspace;

  if (workspaceFilter === 'demo') {
    return {
      ok: false,
      skipped: true,
      reason: 'DEMO_WORKSPACE',
      syncedConnections: 0,
      failedConnections: 0,
      needsReauth: 0,
      quotesRefreshed: false,
      details: [],
      status: getAutoSyncStatus(db, 'demo'),
    };
  }

  if (isAutoSyncRunning) {
    return {
      ok: false,
      skipped: true,
      reason: 'ALREADY_RUNNING',
      syncedConnections: 0,
      failedConnections: 0,
      needsReauth: 0,
      quotesRefreshed: false,
      details: [],
      status: getAutoSyncStatus(db, workspaceFilter),
    };
  }

  const connections = normalizeRows<EligibleConnectionRow>(
    (workspaceFilter
      ? db
          .prepare(
            `SELECT id, workspace, provider, institution_name, status, created_at
             FROM connections
             WHERE workspace = ? AND workspace != 'demo' AND status IN ('connected', 'error')
             ORDER BY created_at ASC`,
          )
          .all(workspaceFilter)
      : db
          .prepare(
            `SELECT id, workspace, provider, institution_name, status, created_at
             FROM connections
             WHERE workspace != 'demo' AND status IN ('connected', 'error')
             ORDER BY created_at ASC`,
          )
          .all()) as Record<string, unknown>[],
  );

  if (connections.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: 'NO_ELIGIBLE_CONNECTIONS',
      syncedConnections: 0,
      failedConnections: 0,
      needsReauth: 0,
      quotesRefreshed: false,
      details: [],
      status: getAutoSyncStatus(db, workspaceFilter),
    };
  }

  isAutoSyncRunning = true;
  const details: AutoSyncRunDetail[] = [];
  let syncedConnections = 0;
  let failedConnections = 0;
  let needsReauth = 0;
  let quotesRefreshed = false;

  try {
    const syncedSnapWorkspaces = new Set<string>();
    const quoteWorkspaces = new Set<Workspace>();
    const touchedWorkspaces = new Set<Workspace>();

    for (const conn of connections) {
      touchedWorkspaces.add(conn.workspace);
      const effectiveFxOverride = resolveFxOverrideForWorkspace(
        db,
        conn.workspace,
        options.fxOverride,
      );

      if (conn.provider === 'plaid') {
        try {
          const res = await syncPlaidConnection(db, conn.id, {
            fxOverride: effectiveFxOverride,
          });
          if (res.connection.status === 'needs_reauth') {
            needsReauth += 1;
            details.push({
              connectionId: conn.id,
              provider: 'plaid',
              institutionName: res.connection.institutionName || conn.institution_name,
              workspace: conn.workspace,
              status: 'needs_reauth',
              accountsSynced: res.accountsSynced,
              transactionsSynced: res.transactionsSynced,
              holdingsSynced: res.holdingsSynced,
              syncedAccountIds: res.syncedAccountIds ?? [],
              pendingReviewCount: res.pendingReviewCount ?? 0,
              dateRange: res.dateRange ?? null,
              error: res.connection.lastError ?? '2FA / Login refresh required',
            });
          } else {
            syncedConnections += 1;
            quoteWorkspaces.add(conn.workspace);
            details.push({
              connectionId: conn.id,
              provider: 'plaid',
              institutionName: res.connection.institutionName || conn.institution_name,
              workspace: conn.workspace,
              status: 'synced',
              accountsSynced: res.accountsSynced,
              transactionsSynced: res.transactionsSynced,
              holdingsSynced: res.holdingsSynced,
              syncedAccountIds: res.syncedAccountIds ?? [],
              pendingReviewCount: res.pendingReviewCount ?? 0,
              dateRange: res.dateRange ?? null,
            });
          }
        } catch (err) {
          failedConnections += 1;
          details.push({
            connectionId: conn.id,
            provider: 'plaid',
            institutionName: conn.institution_name,
            workspace: conn.workspace,
            status: 'error',
            accountsSynced: 0,
            transactionsSynced: 0,
            holdingsSynced: 0,
            syncedAccountIds: [],
            pendingReviewCount: 0,
            dateRange: null,
            error: err instanceof Error ? err.message : 'Plaid sync failed',
          });
        }
        continue;
      }

      if (conn.provider === 'snaptrade') {
        if (syncedSnapWorkspaces.has(conn.workspace)) {
          continue;
        }
        syncedSnapWorkspaces.add(conn.workspace);
        try {
          const res = await syncSnapTradeAccount(db, conn.workspace, {
            fxOverride: effectiveFxOverride,
          });
          syncedConnections += 1;
          quoteWorkspaces.add(conn.workspace);
          details.push({
            connectionId: conn.id,
            provider: 'snaptrade',
            institutionName: res.connection.institutionName || conn.institution_name,
            workspace: conn.workspace,
            status: 'synced',
            accountsSynced: res.accountsSynced,
            transactionsSynced: res.transactionsSynced,
            holdingsSynced: res.holdingsSynced,
            syncedAccountIds: res.syncedAccountIds ?? [],
            pendingReviewCount: res.pendingReviewCount ?? 0,
            dateRange: res.dateRange ?? null,
          });
        } catch (err) {
          failedConnections += 1;
          details.push({
            connectionId: conn.id,
            provider: 'snaptrade',
            institutionName: conn.institution_name,
            workspace: conn.workspace,
            status: 'error',
            accountsSynced: 0,
            transactionsSynced: 0,
            holdingsSynced: 0,
            syncedAccountIds: [],
            pendingReviewCount: 0,
            dateRange: null,
            error: err instanceof Error ? err.message : 'SnapTrade sync failed',
          });
        }
      }
    }

    if (quoteWorkspaces.size > 0) {
      for (const ws of quoteWorkspaces) {
        if (!options.skipQuotes) {
          try {
            await refreshMarketQuotesAndBenchmarks(db, ws);
            quotesRefreshed = true;
          } catch {
            // Non-fatal: quote refresh can recover on next cycle or offline fallback
          }
        }
        try {
          const wsFxOverride = resolveFxOverrideForWorkspace(db, ws, options.fxOverride);
          recordPortfolioSnapshotForWorkspace(db, ws, undefined, wsFxOverride);
        } catch {
          // Non-fatal: snapshot recording should not fail the sync summary
        }
      }
    }

    const ranAt = new Date().toISOString();
    const summary: AutoSyncSummary = {
      ranAt,
      syncedConnections,
      failedConnections,
      needsReauth,
      quotesRefreshed,
      details,
    };

    if (workspaceFilter) {
      upsertSetting(db, settingKeyForWorkspace(KEY_LAST_RUN_AT, workspaceFilter), ranAt);
      upsertSetting(
        db,
        settingKeyForWorkspace(KEY_LAST_SUMMARY, workspaceFilter),
        JSON.stringify(summary),
      );
    } else {
      upsertSetting(db, KEY_LAST_RUN_AT, ranAt);
      upsertSetting(db, KEY_LAST_SUMMARY, JSON.stringify(summary));
      for (const ws of touchedWorkspaces) {
        if (ws !== 'live' && ws !== 'demo') {
          const scopedSummary = filterSummaryForWorkspace(summary, ws);
          if (scopedSummary) {
            upsertSetting(db, settingKeyForWorkspace(KEY_LAST_RUN_AT, ws), ranAt);
            upsertSetting(
              db,
              settingKeyForWorkspace(KEY_LAST_SUMMARY, ws),
              JSON.stringify(scopedSummary),
            );
          }
        }
      }
    }
  } finally {
    isAutoSyncRunning = false;
  }

  return {
    ok: failedConnections === 0 || syncedConnections > 0,
    syncedConnections,
    failedConnections,
    needsReauth,
    quotesRefreshed,
    details,
    status: getAutoSyncStatus(db, workspaceFilter),
  };
}

export function recordPortfolioSnapshotForWorkspace(
  db: DatabaseSync,
  workspace: Workspace,
  todayIso: string = new Date().toISOString().slice(0, 10),
  fxOverride?: number | null,
): boolean {
  if (workspace === 'demo') {
    return false;
  }

  const effectiveFxOverride = resolveFxOverrideForWorkspace(db, workspace, fxOverride);
  const fx = getEffectiveFxRate(db, effectiveFxOverride);
  const fxRate = fx.rate > 0 ? fx.rate : 1.385;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const invAccounts = normalizeRows<{ id: string; balance: number; currency: string }>(
    db
      .prepare(
        `SELECT id, balance, currency
         FROM accounts
         WHERE workspace = ? AND account_class = 'investment' AND is_hidden = 0`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  if (invAccounts.length === 0) {
    return false;
  }

  const visibleAccountIds = new Set(invAccounts.map((a) => String(a.id)));
  let totalCashCad = 0;
  for (const acc of invAccounts) {
    const bal = Number(acc.balance) || 0;
    totalCashCad += acc.currency === 'USD' ? bal * fxRate : bal;
  }

  const holdings = normalizeRows<{
    account_id: string;
    symbol: string;
    quantity: number;
    avg_cost: number;
    currency: string;
  }>(
    db
      .prepare(
        `SELECT account_id, symbol, quantity, avg_cost, currency
         FROM holdings
         WHERE workspace = ?`,
      )
      .all(workspace) as Record<string, unknown>[],
  ).filter((h) => visibleAccountIds.has(String(h.account_id)));

  const quoteRows = normalizeRows<{ symbol: string; price: number }>(
    db.prepare(`SELECT symbol, price FROM market_quotes`).all() as Record<string, unknown>[],
  );
  const quoteMap = new Map<string, number>();
  for (const q of quoteRows) {
    quoteMap.set(String(q.symbol).toUpperCase(), Number(q.price));
  }

  let totalHoldingsCad = 0;
  let totalCostBasisCad = 0;
  for (const h of holdings) {
    const qty = Number(h.quantity) || 0;
    const avgCost = Number(h.avg_cost) || 0;
    const sym = String(h.symbol).toUpperCase();
    const price = quoteMap.get(sym) ?? avgCost;
    const fxMult = h.currency === 'USD' ? fxRate : 1;
    totalHoldingsCad += qty * price * fxMult;
    totalCostBasisCad += qty * avgCost * fxMult;
  }

  const totalPortfolioCad = round2(totalHoldingsCad + totalCashCad);
  if (totalPortfolioCad <= 0) {
    return false;
  }

  const lastSnap = normalizeRow<{ date: string; contributions_cad: number }>(
    db
      .prepare(
        `SELECT date, contributions_cad
         FROM portfolio_snapshots
         WHERE workspace = ? AND date < ?
         ORDER BY date DESC
         LIMIT 1`,
      )
      .get(workspace, todayIso) as Record<string, unknown> | undefined,
  );

  const contributionsCad =
    lastSnap && Number(lastSnap.contributions_cad) > 0
      ? round2(Number(lastSnap.contributions_cad))
      : round2(totalCostBasisCad + totalCashCad);

  const snapshotId = `live-snap-${workspace}-${todayIso}`;
  db.prepare(
    `INSERT INTO portfolio_snapshots (
       id, workspace, date, total_value_cad, contributions_cad, cash_cad, fx_rate
     ) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace, date) DO UPDATE SET
       total_value_cad = excluded.total_value_cad,
       contributions_cad = excluded.contributions_cad,
       cash_cad = excluded.cash_cad,
       fx_rate = excluded.fx_rate`,
  ).run(
    snapshotId,
    workspace,
    todayIso,
    totalPortfolioCad,
    contributionsCad,
    round2(totalCashCad),
    fxRate,
  );

  return true;
}

export function startAutoSyncScheduler(
  db: DatabaseSync,
  options: StartAutoSyncOptions = {},
): AutoSyncSchedulerHandle {
  if (isInMemoryDatabase(db) && options.initialDelayMs === undefined) {
    return { stop: () => {} };
  }

  let stopped = false;

  const checkAndRunIfDue = async (): Promise<void> => {
    if (stopped || isAutoSyncRunning) {
      return;
    }
    try {
      const wsRows = normalizeRows<{ workspace: Workspace }>(
        db
          .prepare(
            `SELECT DISTINCT workspace
             FROM connections
             WHERE workspace != 'demo' AND status IN ('connected', 'error')
             ORDER BY workspace ASC`,
          )
          .all() as Record<string, unknown>[],
      );

      for (const { workspace: ws } of wsRows) {
        if (stopped || isAutoSyncRunning) {
          break;
        }
        const status = getAutoSyncStatus(db, ws);
        if (!status.enabled || status.eligibleConnections <= 0) {
          continue;
        }

        const lastMs = status.lastRunAt ? Date.parse(status.lastRunAt) : Number.NaN;
        const intervalMs = status.intervalHours * 3_600_000;
        const isDue = !Number.isFinite(lastMs) || Date.now() - lastMs >= intervalMs;
        if (!isDue) {
          continue;
        }

        const result = await runAutoSyncNow(db, {
          workspace: ws,
          skipQuotes: options.skipQuotes,
        });
        if (!result.skipped) {
          console.log(
            `[meridian-autosync] (${ws}) Synced ${result.syncedConnections} connection(s), ${result.needsReauth} needs_reauth, ${result.failedConnections} failed (quotesRefreshed=${result.quotesRefreshed})`,
          );
        }
      }
    } catch (error) {
      console.warn('[meridian-autosync] Automatic sync failed:', error);
    }
  };

  const initialDelay = options.initialDelayMs ?? INITIAL_BOOT_DELAY_MS;
  const pollInterval = options.pollIntervalMs ?? POLL_INTERVAL_MS;

  const initialTimer = setTimeout(() => {
    void checkAndRunIfDue();
  }, initialDelay);
  initialTimer.unref();

  const intervalTimer = setInterval(() => {
    void checkAndRunIfDue();
  }, pollInterval);
  intervalTimer.unref();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    },
  };
}
