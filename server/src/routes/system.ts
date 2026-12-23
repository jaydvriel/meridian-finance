import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import { z } from 'zod';
import {
  getDatabasePath,
  isInMemoryDatabase,
  normalizeRow,
  normalizeRows,
  runInTransaction,
} from '../db/connection.js';
import { resetDemoWorkspace } from '../db/seedDemo.js';
import {
  analyzeFinancialQuestion,
  getAdvisorAiSettings,
  setAdvisorAiEnabled,
  setAdvisorGeminiApiKey,
} from '../services/advisorEngine.js';
import {
  SESSION_COOKIE_NAME,
  type AuthenticatedUser,
  getAuthMode,
  getAuthenticatedUser,
  getEffectiveAuthHash,
  getStoredPinHash,
  hasUsers,
  isAuthBootstrapRequired,
  isDemoGuestSession,
  isPasswordManagedByEnv,
  isRequestPinUnlocked,
} from '../middleware/pinAuth.js';
import { createAuthRateLimiter } from '../middleware/rateLimit.js';
import { isHttpsRequest } from '../middleware/securityHeaders.js';
import { createSessionToken, hashPin, verifyPin, verifySessionToken } from '../security/vault.js';
import { getEffectiveFxRate } from '../services/marketDataService.js';
import { backfillReviewColumns } from '../db/schema.js';
import { getDriveBackupStatus, runDriveBackupNow } from '../services/autoBackup.js';
import {
  listUnifiedRooms,
  resolveFhsaEligibility,
  toContributionRoomResponse,
} from '../services/contributionRooms.js';
import { resolveBudgetMonthAndAsOf } from './budget.js';
import { mapTransactionRow } from './transactions.js';
import { computeMonthlyBudgetSummary, resolveBudgetSplit } from '@shared/analytics/budget';
import { findPossibleDuplicates } from '@shared/analytics/duplicates';
import type {
  Account,
  BackupPayload,
  BudgetCategory,
  BudgetSplitConfig,
  CategorizationRule,
  Holding,
  InvestmentActivity,
  PlanningScenario,
  PortfolioSnapshot,
  PostRetirementConfig,
  ProvinceCode,
  RecurringItem,
  RegisteredRoom,
  SalaryDeduction,
  SalaryProfile,
  SavingsGoal,
  ThemeMode,
  Transaction,
  TransactionAuditTag,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';
import type {
  AlertItem,
  AlertsResponse,
  AuditLogEntry,
  AuditLogsResponse,
  AuthActionResponse,
  BackupImportResponse,
  DemoResetResponse,
  DriveBackupRunResponse,
  DriveBackupStatusResponse,
  HouseholdCategorySummary,
  HouseholdGroupInfo,
  HouseholdMemberSummary,
  HouseholdSummaryResponse,
  LogoutResponse,
  PasskeyListResponse,
  PasskeyOptionsResponse,
  PasskeyRegisterVerifyResponse,
  PasskeySummary,
  PinActionResponse,
  SystemStatusResponse,
  UserProfile,
  UsersListResponse,
} from '@shared/types/api';

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function readSetting(db: DatabaseSync, key: string): string | null {
  const row = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
      | Record<string, unknown>
      | undefined,
  );
  return row ? row.value : null;
}

export function upsertSetting(db: DatabaseSync, key: string, value: string): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, nowIso);
}

export function getLocalIsoDate(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(date);
}

const PROVINCE_CODES = [
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
] as const;

const provinceSchema = z.enum(PROVINCE_CODES);

function parseProvinceCode(raw: unknown): ProvinceCode | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  const parsed = provinceSchema.safeParse(upper);
  return parsed.success ? parsed.data : null;
}

export function readBudgetSplit(db: DatabaseSync, workspace: Workspace): BudgetSplitConfig {
  const raw = readSetting(db, `budget_split:${workspace}`);
  if (!raw) return resolveBudgetSplit(null);
  try {
    const parsed = JSON.parse(raw) as Partial<BudgetSplitConfig> & {
      split?: Partial<BudgetSplitConfig>;
    };
    return resolveBudgetSplit(parsed.split ?? parsed);
  } catch {
    return resolveBudgetSplit(null);
  }
}

export function resolveWorkspaceProvince(
  db: DatabaseSync,
  workspace: Workspace,
  user?: AuthenticatedUser | null,
): ProvinceCode {
  const settingVal = parseProvinceCode(readSetting(db, `province:${workspace}`));
  if (settingVal) return settingVal;

  let userProv: ProvinceCode | null = null;
  if (user && workspace !== 'demo') {
    const row = normalizeRow<{ province: string }>(
      db.prepare(`SELECT province FROM users WHERE id = ?`).get(user.id) as
        | Record<string, unknown>
        | undefined,
    );
    userProv = parseProvinceCode(row?.province);
    if (userProv && userProv !== 'QC') return userProv;
  }

  const salaryRow = normalizeRow<{ province: string }>(
    db
      .prepare(
        `SELECT province FROM salary_profiles WHERE workspace = ? ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(workspace) as Record<string, unknown> | undefined,
  );
  return parseProvinceCode(salaryRow?.province) ?? userProv ?? 'QC';
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function subtractDaysIso(isoDate: string, days: number): string {
  return addDaysIso(isoDate, -days);
}

function parseTransports(raw: unknown): AuthenticatorTransport[] | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AuthenticatorTransport[]) : undefined;
  } catch {
    return undefined;
  }
}

export function userLiveWorkspace(userId: string): Workspace {
  return `u:${userId}:live` as Workspace;
}

export function toPublicWorkspace(workspace: string): Workspace {
  return workspace === 'demo' || workspace.endsWith(':demo') ? 'demo' : 'live';
}

function normalizeRecoveryPhone(raw?: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  const normalized = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return normalized.length >= 7 ? normalized : null;
}

function normalizeRecoveryEmail(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.includes('@') && trimmed.length >= 3 ? trimmed : null;
}

function toUserProfile(user: AuthenticatedUser): UserProfile {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    recoveryPhone: user.recoveryPhone ?? null,
    recoveryEmail: user.recoveryEmail ?? null,
    dateOfBirth: user.dateOfBirth ?? null,
    isAdmin: user.isAdmin,
    createdAt: user.createdAt,
  };
}

function listUserProfiles(db: DatabaseSync, viewer?: AuthenticatedUser | null): UserProfile[] {
  return normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.recovery_phone,
           u.recovery_email,
           u.date_of_birth,
           u.is_admin,
           u.household_opt_in,
           u.household_id,
           h.name AS household_name,
           u.created_at,
           EXISTS(SELECT 1 FROM passkeys p WHERE p.user_id = u.id) AS has_passkey
         FROM users u
         LEFT JOIN households h ON h.id = u.household_id
         ORDER BY u.created_at ASC, LOWER(u.username) ASC`,
      )
      .all() as Record<string, unknown>[],
  ).map((r) => {
    const id = String(r.id);
    const canSeeRecovery = Boolean(viewer && (viewer.isAdmin || viewer.id === id));
    const householdId = r.household_id ? String(r.household_id) : null;
    const householdName = r.household_name ? String(r.household_name) : null;
    return {
      id,
      username: String(r.username),
      displayName: String(r.display_name),
      ...(canSeeRecovery
        ? {
            recoveryPhone: r.recovery_phone ? String(r.recovery_phone) : null,
            recoveryEmail: r.recovery_email ? String(r.recovery_email) : null,
            dateOfBirth: r.date_of_birth ? String(r.date_of_birth) : null,
          }
        : {}),
      isAdmin: Boolean(r.is_admin),
      hasPasskey: Boolean(r.has_passkey),
      householdOptIn: Boolean(householdId || r.household_opt_in),
      householdId,
      householdName,
      createdAt: String(r.created_at),
    };
  });
}

export function resolveWorkspace(db: DatabaseSync, req: Request): Workspace {
  if (isDemoGuestSession(req)) {
    return 'demo';
  }

  const user = getAuthenticatedUser(req, db);
  const queryWs = req.query.workspace;
  let requested: Workspace;

  if (typeof queryWs === 'string' && queryWs.trim() !== '') {
    if (queryWs === 'demo' || queryWs === 'live') {
      requested = queryWs;
    } else {
      throw new HttpError(400, 'INVALID_WORKSPACE', "workspace query parameter must be 'demo' or 'live'");
    }
  } else if (user) {
    requested = user.activeWorkspace;
  } else {
    const active = readSetting(db, 'active_workspace');
    requested = active === 'live' ? 'live' : 'demo';
  }

  if (requested === 'demo') {
    return 'demo';
  }
  return user ? userLiveWorkspace(user.id) : 'live';
}

export function buildSystemStatus(
  db: DatabaseSync,
  req: Request,
  overridePinUnlocked?: boolean,
  overrideUser?: AuthenticatedUser | null,
  overrideDemoGuest?: boolean,
): SystemStatusResponse {
  const multiUserEnabled = hasUsers(db);
  const demoGuest =
    overrideDemoGuest !== undefined
      ? overrideDemoGuest
      : overridePinUnlocked === false
        ? false
        : isDemoGuestSession(req);
  const resolvedUser =
    demoGuest
      ? null
      : overrideUser !== undefined
        ? overrideUser
        : overridePinUnlocked === false
          ? null
          : getAuthenticatedUser(req, db);

  const activeWorkspace: Workspace = demoGuest
    ? 'demo'
    : resolvedUser
      ? resolvedUser.activeWorkspace
      : readSetting(db, 'active_workspace') === 'live'
        ? 'live'
        : 'demo';
  const activeInternalWs: Workspace = demoGuest
    ? 'demo'
    : resolvedUser
      ? activeWorkspace === 'demo'
        ? 'demo'
        : userLiveWorkspace(resolvedUser.id)
      : activeWorkspace;

  const rawTheme = resolvedUser
    ? (readSetting(db, `theme_mode_${resolvedUser.id}`) ?? resolvedUser.theme)
    : readSetting(db, 'theme');
  const theme: ThemeMode =
    rawTheme === 'dark' ? 'dark' : rawTheme === 'auto' ? 'auto' : 'light';
  const privacyBlur = resolvedUser
    ? resolvedUser.privacyBlur
    : readSetting(db, 'privacy_blur') === '1';
  const authMode = getAuthMode();
  const passwordManagedByEnv = isPasswordManagedByEnv();
  const authBootstrapRequired = isAuthBootstrapRequired(db);
  const canDisableLock = !multiUserEnabled && authMode === 'local' && !passwordManagedByEnv;
  const pinEnabled = multiUserEnabled || getEffectiveAuthHash(db) !== null;
  const pinUnlocked =
    demoGuest ||
    (overridePinUnlocked !== undefined ? overridePinUnlocked : isRequestPinUnlocked(req, db));
  const pinLocked = (pinEnabled || authMode === 'cloud') && !pinUnlocked;
  const fx = getEffectiveFxRate(db);
  const fxOverride = resolvedUser?.fxOverride ?? fx.override;
  const fxRate =
    resolvedUser?.fxOverride && Number.isFinite(resolvedUser.fxOverride) && resolvedUser.fxOverride > 0
      ? resolvedUser.fxOverride
      : fx.rate;
  const fxSource =
    resolvedUser?.fxOverride && Number.isFinite(resolvedUser.fxOverride) && resolvedUser.fxOverride > 0
      ? 'manual'
      : fx.source;

  let currentUser = resolvedUser ? toUserProfile(resolvedUser) : null;
  if (currentUser && resolvedUser) {
    const hhRow = normalizeRow<{
      household_opt_in: number;
      household_id: string | null;
      household_name: string | null;
    }>(
      db
        .prepare(
          `SELECT u.household_opt_in, u.household_id, h.name AS household_name
           FROM users u
           LEFT JOIN households h ON h.id = u.household_id
           WHERE u.id = ?`,
        )
        .get(resolvedUser.id) as Record<string, unknown> | undefined,
    );
    const householdId = hhRow?.household_id ? String(hhRow.household_id) : null;
    currentUser = {
      ...currentUser,
      householdOptIn: Boolean(householdId || hhRow?.household_opt_in),
      householdId,
      householdName: hhRow?.household_name ? String(hhRow.household_name) : null,
    };
  }
  const profiles =
    !demoGuest && multiUserEnabled && (authMode === 'local' || currentUser !== null)
      ? listUserProfiles(db, resolvedUser)
      : [];

  const fhsaSettingKey = resolvedUser ? `fhsa_eligible_${resolvedUser.id}` : 'fhsa_eligible';
  const fhsaEligible = readSetting(db, fhsaSettingKey) === '1';

  let extraFields: Partial<SystemStatusResponse> = {};
  if (!pinLocked) {
    const province = resolveWorkspaceProvince(db, activeInternalWs, resolvedUser);
    const budgetSplit = readBudgetSplit(db, activeInternalWs);
    const pendingRow = normalizeRow<{ c: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM transactions
           WHERE workspace = ? AND review_state = 'pending' AND is_transfer = 0 AND bucket != 'transfer'`,
        )
        .get(activeInternalWs) as Record<string, unknown> | undefined,
    );
    extraFields = {
      province,
      budgetSplit,
      pendingReviewCount: Number(pendingRow?.c ?? 0),
    };
  }

  return {
    activeWorkspace,
    theme,
    privacyBlur,
    pinEnabled,
    pinLocked,
    authMode,
    authBootstrapRequired,
    passwordManagedByEnv,
    canDisableLock,
    multiUserEnabled,
    currentUser,
    profiles,
    fxRate,
    fxSource,
    fxOverride,
    fhsaEligible,
    ...extraFields,
    trustedUserIds: getTrustedDeviceUserIds(req),
    demoGuest,
  };
}

const DEVICE_TRUST_COOKIE_NAME = 'meridian_device_trust';

function getTrustedDeviceUserIds(req: Request): string[] {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  const raw = cookies?.[DEVICE_TRUST_COOKIE_NAME];
  if (!raw || typeof raw !== 'string') return [];
  const verified = verifySessionToken(raw);
  if (!verified.valid || verified.scope !== 'device-trust' || !verified.userId) {
    return [];
  }
  return Array.from(new Set(verified.userId.split(',').map((id) => id.trim()).filter(Boolean)));
}

function trustDeviceUser(req: Request, res: Response, userId: string): void {
  const existing = getTrustedDeviceUserIds(req);
  if (!existing.includes(userId)) {
    existing.push(userId);
  }
  const token = createSessionToken({
    scope: 'device-trust',
    userId: existing.join(','),
    ttlSeconds: 365 * 24 * 60 * 60,
  });
  res.cookie(DEVICE_TRUST_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsRequest(req),
    maxAge: 365 * 24 * 60 * 60 * 1000,
  });
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsRequest(req),
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsRequest(req),
  });
}

type ExtendedBackupPayload = BackupPayload & {
  stockWatchlist?: string[] | null;
  savedTransactionViews?: Array<{
    id: string;
    name: string;
    filters: Record<string, string | boolean | undefined>;
  }>;
};

function exportWorkspaceBackup(
  db: DatabaseSync,
  workspace: Workspace,
  user?: AuthenticatedUser | null,
): ExtendedBackupPayload {
  const publicWorkspace = toPublicWorkspace(workspace);
  const rawTheme = user
    ? (readSetting(db, `theme_mode_${user.id}`) ?? user.theme)
    : readSetting(db, 'theme');
  const theme: ThemeMode =
    rawTheme === 'dark' ? 'dark' : rawTheme === 'auto' ? 'auto' : 'light';
  const privacyBlur = user
    ? user.privacyBlur
    : readSetting(db, 'privacy_blur') === '1';
  let fxOverride: number | null = null;
  if (user) {
    fxOverride =
      user.fxOverride !== null && Number.isFinite(user.fxOverride) && user.fxOverride > 0
        ? user.fxOverride
        : null;
  } else {
    const fxOverrideRaw = readSetting(db, 'fx_override');
    const fxOverrideNum =
      fxOverrideRaw && fxOverrideRaw !== 'null' ? Number(fxOverrideRaw) : null;
    fxOverride =
      fxOverrideNum !== null && Number.isFinite(fxOverrideNum) && fxOverrideNum > 0
        ? fxOverrideNum
        : null;
  }
  const fhsaSettingKey = user ? `fhsa_eligible_${user.id}` : 'fhsa_eligible';
  const rawFhsa = readSetting(db, fhsaSettingKey);
  const fhsaEligible = rawFhsa !== null ? rawFhsa === '1' : undefined;
  const province = resolveWorkspaceProvince(db, workspace, user);
  const budgetSplit = readBudgetSplit(db, workspace);

  const accounts = normalizeRows<Record<string, unknown>>(
    db.prepare(`SELECT * FROM accounts WHERE workspace = ? ORDER BY created_at ASC, id ASC`).all(workspace) as Record<
      string,
      unknown
    >[],
  ).map(
    (r): Account => ({
      id: String(r.id),
      workspace: publicWorkspace,
      connectionId: r.connection_id ? String(r.connection_id) : null,
      externalAccountId: r.external_account_id ? String(r.external_account_id) : null,
      institution: String(r.institution),
      name: String(r.name),
      mask: r.mask ? String(r.mask) : null,
      accountClass: r.account_class as Account['accountClass'],
      subtype: r.subtype as Account['subtype'],
      currency: r.currency as Account['currency'],
      balance: Number(r.balance),
      creditLimit: r.credit_limit === null || r.credit_limit === undefined ? null : Number(r.credit_limit),
      apr: r.apr === null || r.apr === undefined ? null : Number(r.apr),
      minimumPayment:
        r.minimum_payment === null || r.minimum_payment === undefined ? null : Number(r.minimum_payment),
      isHidden: Boolean(r.is_hidden),
      source: r.source as Account['source'],
      lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const transactions = normalizeRows<Record<string, unknown>>(
    db.prepare(`SELECT * FROM transactions WHERE workspace = ? ORDER BY date DESC, id ASC`).all(workspace) as Record<
      string,
      unknown
    >[],
  ).map(
    (r): Transaction => ({
      id: String(r.id),
      workspace: publicWorkspace,
      accountId: String(r.account_id),
      externalTxId: r.external_tx_id ? String(r.external_tx_id) : null,
      date: String(r.date),
      description: String(r.description),
      merchant: String(r.merchant),
      amount: Number(r.amount),
      currency: r.currency as Transaction['currency'],
      amountCad: Number(r.amount_cad),
      category: String(r.category),
      bucket: r.bucket as Transaction['bucket'],
      auditTag:
        r.audit_tag === 'remove' || r.audit_tag === 'review' || r.audit_tag === 'okay'
          ? (r.audit_tag as TransactionAuditTag)
          : null,
      displayMerchant: r.display_merchant ? String(r.display_merchant) : null,
      reviewState:
        r.review_state === 'pending' || r.review_state === 'done'
          ? (r.review_state as 'pending' | 'done')
          : null,
      duplicateDismissed: Boolean(r.duplicate_dismissed),
      isTransfer: Boolean(r.is_transfer),
      transferPairId: r.transfer_pair_id ? String(r.transfer_pair_id) : null,
      isRecurring: Boolean(r.is_recurring),
      pending: Boolean(r.pending),
      notes: r.notes ? String(r.notes) : null,
      source: r.source as Transaction['source'],
      importBatchId: r.import_batch_id ? String(r.import_batch_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const holdings = normalizeRows<Record<string, unknown>>(
    db.prepare(`SELECT * FROM holdings WHERE workspace = ? ORDER BY created_at ASC, id ASC`).all(workspace) as Record<
      string,
      unknown
    >[],
  ).map(
    (r): Holding => ({
      id: String(r.id),
      workspace: publicWorkspace,
      accountId: String(r.account_id),
      symbol: String(r.symbol),
      name: String(r.name),
      quantity: Number(r.quantity),
      avgCost: Number(r.avg_cost),
      currency: r.currency as Holding['currency'],
      assetClass: r.asset_class as Holding['assetClass'],
      sector: String(r.sector),
      geography: r.geography as Holding['geography'],
      targetWeight: Number(r.target_weight),
      annualDividendPerShare: Number(r.annual_dividend_per_share),
      source: r.source as Holding['source'],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const investmentActivities = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM investment_activities WHERE workspace = ? ORDER BY date DESC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): InvestmentActivity => ({
      id: String(r.id),
      workspace: publicWorkspace,
      accountId: String(r.account_id),
      date: String(r.date),
      type: r.type as InvestmentActivity['type'],
      symbol: r.symbol ? String(r.symbol) : null,
      description: String(r.description),
      quantity: r.quantity === null || r.quantity === undefined ? null : Number(r.quantity),
      price: r.price === null || r.price === undefined ? null : Number(r.price),
      amount: Number(r.amount),
      currency: r.currency as InvestmentActivity['currency'],
      fees: Number(r.fees),
      externalActivityId: r.external_activity_id ? String(r.external_activity_id) : null,
      source: r.source as InvestmentActivity['source'],
      createdAt: String(r.created_at),
    }),
  );

  const portfolioSnapshots = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM portfolio_snapshots WHERE workspace = ? ORDER BY date ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): PortfolioSnapshot => ({
      id: String(r.id),
      workspace: publicWorkspace,
      date: String(r.date),
      totalValueCad: Number(r.total_value_cad),
      contributionsCad: Number(r.contributions_cad),
      cashCad: Number(r.cash_cad),
      fxRate: Number(r.fx_rate),
    }),
  );

  const salaryProfiles = normalizeRows<Record<string, unknown>>(
    db.prepare(`SELECT * FROM salary_profiles WHERE workspace = ?`).all(workspace) as Record<
      string,
      unknown
    >[],
  ).map(
    (r): SalaryProfile => ({
      id: String(r.id),
      workspace: publicWorkspace,
      name: String(r.name),
      payFrequency: r.pay_frequency as SalaryProfile['payFrequency'],
      grossPerPay: Number(r.gross_per_pay),
      netPerPay: Number(r.net_per_pay),
      deductions: JSON.parse(String(r.deductions_json || '[]')) as SalaryDeduction[],
      employerMatchPerPay: Number(r.employer_match_per_pay),
      province: String(r.province),
      updatedAt: String(r.updated_at),
    }),
  );

  const budgetCategories = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM budget_categories WHERE workspace = ? ORDER BY sort_order ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): BudgetCategory => ({
      id: String(r.id),
      workspace: publicWorkspace,
      name: String(r.name),
      bucket: r.bucket as BudgetCategory['bucket'],
      parentId: r.parent_id ? String(r.parent_id) : null,
      monthlyLimit: Number(r.monthly_limit),
      color: String(r.color),
      sortOrder: Number(r.sort_order),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const budgetCategoryLimits = normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT category_id, month, monthly_limit, updated_at
         FROM budget_category_limits
         WHERE workspace = ?
         ORDER BY month ASC, category_id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  ).map((r) => ({
    categoryId: String(r.category_id),
    month: String(r.month),
    monthlyLimit: Number(r.monthly_limit),
    updatedAt: String(r.updated_at),
  }));

  const categorizationRules = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM categorization_rules WHERE workspace = ? ORDER BY priority ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): CategorizationRule => ({
      id: String(r.id),
      workspace: publicWorkspace,
      pattern: String(r.pattern),
      matchType: r.match_type as CategorizationRule['matchType'],
      category: String(r.category),
      bucket: r.bucket as CategorizationRule['bucket'],
      merchantOverride: r.merchant_override ? String(r.merchant_override) : null,
      isTransfer: Boolean(r.is_transfer),
      priority: Number(r.priority),
      enabled: Boolean(r.enabled),
      createdAt: String(r.created_at),
    }),
  );

  const recurringItems = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM recurring_items WHERE workspace = ? ORDER BY next_due_date ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): RecurringItem => ({
      id: String(r.id),
      workspace: publicWorkspace,
      name: String(r.name),
      merchant: String(r.merchant),
      amount: Number(r.amount),
      isIncome: Boolean(r.is_income),
      cadence: r.cadence as RecurringItem['cadence'],
      category: String(r.category),
      bucket: r.bucket as RecurringItem['bucket'],
      nextDueDate: String(r.next_due_date),
      lastSeenDate: r.last_seen_date ? String(r.last_seen_date) : null,
      accountId: r.account_id ? String(r.account_id) : null,
      active: Boolean(r.active),
      autoDetected: Boolean(r.auto_detected),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const savingsGoals = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM savings_goals WHERE workspace = ? ORDER BY priority ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): SavingsGoal => ({
      id: String(r.id),
      workspace: publicWorkspace,
      name: String(r.name),
      targetAmount: Number(r.target_amount),
      currentAmount: Number(r.current_amount),
      monthlyContribution: Number(r.monthly_contribution),
      targetDate: r.target_date ? String(r.target_date) : null,
      linkedAccountId: r.linked_account_id ? String(r.linked_account_id) : null,
      autoSyncBalance: Boolean(r.auto_sync_balance),
      priority: Number(r.priority),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  const registeredRooms = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM registered_rooms WHERE workspace = ? ORDER BY tax_year DESC, account_type ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): RegisteredRoom => ({
      id: String(r.id),
      workspace: publicWorkspace,
      taxYear: Number(r.tax_year),
      accountType: r.account_type as RegisteredRoom['accountType'],
      annualLimit: Number(r.annual_limit),
      carryForwardRoom: Number(r.carry_forward_room),
      ytdContributions: Number(r.ytd_contributions),
      ytdWithdrawals: Number(r.ytd_withdrawals),
      ytdMode: r.ytd_mode === 'manual' ? 'manual' : 'auto',
      notes: r.notes ? String(r.notes) : null,
      updatedAt: String(r.updated_at),
    }),
  );

  const planningScenarios = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT * FROM planning_scenarios WHERE workspace = ? ORDER BY created_at ASC, id ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map(
    (r): PlanningScenario => ({
      id: String(r.id),
      workspace: publicWorkspace,
      name: String(r.name),
      description: String(r.description),
      monthlyIncome: Number(r.monthly_income),
      monthlyExpenses: Number(r.monthly_expenses),
      monthlyContribution: Number(r.monthly_contribution),
      currentNetWorth: Number(r.current_net_worth),
      currentInvested: Number(r.current_invested),
      currentDebt: Number(r.current_debt),
      debtApr: Number(r.debt_apr),
      monthlyDebtPayment: Number(r.monthly_debt_payment),
      expectedReturnPct: Number(r.expected_return_pct),
      inflationPct: Number(r.inflation_pct),
      horizonYears: Number(r.horizon_years),
      extraMonthlySavings: Number(r.extra_monthly_savings),
      extraDebtPayment: Number(r.extra_debt_payment),
      tfsaAnnualContribution: Number(r.tfsa_annual_contribution),
      rrspAnnualContribution: Number(r.rrsp_annual_contribution),
      fhsaAnnualContribution: Number(r.fhsa_annual_contribution),
      safeWithdrawalRatePct:
        r.safe_withdrawal_rate_pct === null || r.safe_withdrawal_rate_pct === undefined
          ? 4
          : Number(r.safe_withdrawal_rate_pct),
      annualRetirementSpending:
        r.annual_retirement_spending === null || r.annual_retirement_spending === undefined
          ? null
          : Number(r.annual_retirement_spending),
      retirementAge: r.retirement_age === null || r.retirement_age === undefined ? null : Number(r.retirement_age),
      currentAge: r.current_age === null || r.current_age === undefined ? null : Number(r.current_age),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }),
  );

  let postRetirementConfig: PostRetirementConfig | null = null;
  const rawPostRet = readSetting(db, `post_retirement:${workspace}`);
  if (rawPostRet) {
    try {
      const parsed = JSON.parse(rawPostRet) as PostRetirementConfig;
      if (parsed && typeof parsed === 'object' && 'inputs' in parsed) {
        postRetirementConfig = parsed;
      }
    } catch {
      postRetirementConfig = null;
    }
  }

  const stockPlans = normalizeRows<Record<string, unknown>>(
    db
      .prepare(`SELECT symbol, target_buy, target_sell, thesis, tags, updated_at FROM stock_plans WHERE workspace = ? ORDER BY symbol ASC`)
      .all(workspace) as Record<string, unknown>[],
  ).map((r) => {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(String(r.tags || '[]')) as unknown;
      if (Array.isArray(parsed)) {
        tags = parsed.filter((t): t is string => typeof t === 'string');
      }
    } catch {
      tags = [];
    }
    return {
      symbol: String(r.symbol),
      targetBuy: r.target_buy === null || r.target_buy === undefined ? null : Number(r.target_buy),
      targetSell: r.target_sell === null || r.target_sell === undefined ? null : Number(r.target_sell),
      thesis: String(r.thesis ?? ''),
      tags,
      updatedAt: String(r.updated_at),
    };
  });

  const stockAlerts = normalizeRows<Record<string, unknown>>(
    db
      .prepare(
        `SELECT id, symbol, kind, threshold, triggered_at, triggered_detail, created_at
         FROM stock_alerts
         WHERE workspace = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  ).map((r) => ({
    id: String(r.id),
    symbol: String(r.symbol),
    kind: String(r.kind),
    threshold: Number(r.threshold),
    triggeredAt: r.triggered_at ? String(r.triggered_at) : null,
    triggeredDetail: r.triggered_detail ? String(r.triggered_detail) : null,
    createdAt: String(r.created_at),
  }));

  let stockWatchlist: string[] | null | undefined;
  const rawWatchlist = readSetting(db, `stock_watchlist_${workspace}`);
  if (rawWatchlist) {
    try {
      const parsed = JSON.parse(rawWatchlist) as unknown;
      if (Array.isArray(parsed)) {
        stockWatchlist = parsed.filter((s): s is string => typeof s === 'string');
      }
    } catch {
      // Ignore malformed watchlist
    }
  }

  let savedTransactionViews:
    | Array<{ id: string; name: string; filters: Record<string, string | boolean | undefined> }>
    | undefined;
  const rawViews = readSetting(db, `tx_saved_views_${workspace}`);
  if (rawViews) {
    try {
      const parsed = JSON.parse(rawViews) as unknown;
      if (Array.isArray(parsed)) {
        savedTransactionViews = parsed as Array<{
          id: string;
          name: string;
          filters: Record<string, string | boolean | undefined>;
        }>;
      }
    } catch {
      // Ignore malformed views
    }
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: publicWorkspace,
    preferences: {
      theme,
      privacyBlur,
      fxOverride,
      ...(fhsaEligible !== undefined ? { fhsaEligible } : {}),
      province,
      budgetSplit,
    },
    accounts,
    transactions,
    holdings,
    investmentActivities,
    portfolioSnapshots,
    salaryProfiles,
    budgetCategories,
    budgetCategoryLimits,
    categorizationRules,
    recurringItems,
    savingsGoals,
    registeredRooms,
    planningScenarios,
    postRetirementConfig,
    stockPlans,
    stockAlerts,
    ...(stockWatchlist !== undefined ? { stockWatchlist } : {}),
    ...(savedTransactionViews !== undefined ? { savedTransactionViews } : {}),
  };
}

const workspaceSchema = z.enum(['demo', 'live']);
const currencySchema = z.enum(['CAD', 'USD']);
const bucketSchema = z.enum(['needs', 'wants', 'savings', 'income', 'transfer']);
const dataSourceSchema = z.enum(['manual', 'plaid', 'snaptrade', 'import', 'seed']);

const backupPayloadSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string(),
  workspace: workspaceSchema,
  preferences: z
    .object({
      theme: z.enum(['light', 'dark', 'auto']),
      privacyBlur: z.boolean(),
      fxOverride: z.number().positive().nullable(),
      fhsaEligible: z.boolean().optional(),
      province: provinceSchema.optional(),
      budgetSplit: z
        .object({
          needs: z.number(),
          wants: z.number(),
          savings: z.number(),
        })
        .optional(),
    })
    .optional(),
  accounts: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        connectionId: z.string().nullable().optional().default(null),
        externalAccountId: z.string().nullable().optional().default(null),
        institution: z.string().min(1),
        name: z.string().min(1),
        mask: z.string().nullable().optional().default(null),
        accountClass: z.enum(['banking', 'credit', 'investment', 'liability', 'asset']),
        subtype: z.enum([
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
        ]),
        currency: currencySchema,
        balance: z.number(),
        creditLimit: z.number().nullable().optional().default(null),
        apr: z.number().nullable().optional().default(null),
        minimumPayment: z.number().nullable().optional().default(null),
        isHidden: z.boolean().optional().default(false),
        source: dataSourceSchema.optional().default('manual'),
        lastSyncedAt: z.string().nullable().optional().default(null),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  transactions: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        accountId: z.string().min(1),
        externalTxId: z.string().nullable().optional().default(null),
        date: z.string().min(4),
        description: z.string(),
        merchant: z.string(),
        amount: z.number(),
        currency: currencySchema,
        amountCad: z.number(),
        category: z.string(),
        bucket: bucketSchema,
        auditTag: z.enum(['remove', 'review', 'okay']).nullable().optional(),
        displayMerchant: z.string().nullable().optional(),
        reviewState: z.enum(['pending', 'done']).nullable().optional(),
        duplicateDismissed: z.boolean().optional().default(false),
        isTransfer: z.boolean().optional().default(false),
        transferPairId: z.string().nullable().optional().default(null),
        isRecurring: z.boolean().optional().default(false),
        pending: z.boolean().optional().default(false),
        notes: z.string().nullable().optional().default(null),
        source: dataSourceSchema.optional().default('manual'),
        importBatchId: z.string().nullable().optional().default(null),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  holdings: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        accountId: z.string().min(1),
        symbol: z.string().min(1),
        name: z.string(),
        quantity: z.number(),
        avgCost: z.number(),
        currency: currencySchema,
        assetClass: z.enum(['equity', 'fixed_income', 'cash_equiv', 'reit', 'crypto', 'other']),
        sector: z.string(),
        geography: z.enum(['Canada', 'US', 'International', 'Global']),
        targetWeight: z.number(),
        annualDividendPerShare: z.number(),
        source: dataSourceSchema.optional().default('manual'),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  investmentActivities: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        accountId: z.string().min(1),
        date: z.string(),
        type: z.enum(['buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'fee', 'interest', 'split']),
        symbol: z.string().nullable().optional().default(null),
        description: z.string(),
        quantity: z.number().nullable().optional().default(null),
        price: z.number().nullable().optional().default(null),
        amount: z.number(),
        currency: currencySchema,
        fees: z.number().optional().default(0),
        externalActivityId: z.string().nullable().optional().default(null),
        source: dataSourceSchema.optional().default('manual'),
        createdAt: z.string(),
      }),
    )
    .default([]),
  portfolioSnapshots: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        date: z.string(),
        totalValueCad: z.number(),
        contributionsCad: z.number(),
        cashCad: z.number().optional().default(0),
        fxRate: z.number().optional().default(1.385),
      }),
    )
    .default([]),
  salaryProfiles: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        name: z.string(),
        payFrequency: z.enum(['weekly', 'biweekly', 'semimonthly', 'monthly']),
        grossPerPay: z.number(),
        netPerPay: z.number(),
        deductions: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            amount: z.number(),
            kind: z.enum(['tax', 'statutory', 'benefit', 'retirement_match', 'other']),
            isEmployerMatch: z.boolean().optional(),
          }),
        ),
        employerMatchPerPay: z.number().optional().default(0),
        province: z.string().optional().default('QC'),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  budgetCategories: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        name: z.string(),
        bucket: bucketSchema,
        parentId: z.string().nullable().optional().default(null),
        monthlyLimit: z.number(),
        color: z.string(),
        sortOrder: z.number().optional().default(0),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  budgetCategoryLimits: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        month: z.string().min(4),
        monthlyLimit: z.number(),
        updatedAt: z.string(),
      }),
    )
    .optional()
    .default([]),
  categorizationRules: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        pattern: z.string(),
        matchType: z.enum(['contains', 'starts_with', 'regex']),
        category: z.string(),
        bucket: bucketSchema,
        merchantOverride: z.string().nullable().optional().default(null),
        isTransfer: z.boolean().optional().default(false),
        priority: z.number().optional().default(100),
        enabled: z.boolean().optional().default(true),
        createdAt: z.string(),
      }),
    )
    .default([]),
  recurringItems: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        name: z.string(),
        merchant: z.string(),
        amount: z.number(),
        isIncome: z.boolean().optional().default(false),
        cadence: z.enum(['weekly', 'biweekly', 'monthly', 'quarterly', 'annual']),
        category: z.string(),
        bucket: bucketSchema,
        nextDueDate: z.string(),
        lastSeenDate: z.string().nullable().optional().default(null),
        accountId: z.string().nullable().optional().default(null),
        active: z.boolean().optional().default(true),
        autoDetected: z.boolean().optional().default(false),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  savingsGoals: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        name: z.string(),
        targetAmount: z.number(),
        currentAmount: z.number().optional().default(0),
        monthlyContribution: z.number().optional().default(0),
        targetDate: z.string().nullable().optional().default(null),
        linkedAccountId: z.string().nullable().optional().default(null),
        autoSyncBalance: z.boolean().optional().default(false),
        priority: z.number().optional().default(1),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  registeredRooms: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        taxYear: z.number().int(),
        accountType: z.enum(['tfsa', 'rrsp', 'fhsa']),
        annualLimit: z.number(),
        carryForwardRoom: z.number().optional().default(0),
        ytdContributions: z.number().optional().default(0),
        ytdWithdrawals: z.number().optional().default(0),
        ytdMode: z.enum(['auto', 'manual']).optional().default('auto'),
        notes: z.string().nullable().optional().default(null),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  planningScenarios: z
    .array(
      z.object({
        id: z.string().min(1),
        workspace: workspaceSchema.optional(),
        name: z.string(),
        description: z.string().optional().default(''),
        monthlyIncome: z.number(),
        monthlyExpenses: z.number(),
        monthlyContribution: z.number(),
        currentNetWorth: z.number(),
        currentInvested: z.number(),
        currentDebt: z.number(),
        debtApr: z.number(),
        monthlyDebtPayment: z.number(),
        expectedReturnPct: z.number(),
        inflationPct: z.number(),
        horizonYears: z.number().int(),
        extraMonthlySavings: z.number().optional().default(0),
        extraDebtPayment: z.number().optional().default(0),
        tfsaAnnualContribution: z.number().optional().default(0),
        rrspAnnualContribution: z.number().optional().default(0),
        fhsaAnnualContribution: z.number().optional().default(0),
        safeWithdrawalRatePct: z.number().optional().default(4),
        annualRetirementSpending: z.number().nullable().optional().default(null),
        retirementAge: z.number().int().nullable().optional().default(null),
        currentAge: z.number().int().nullable().optional().default(null),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
  postRetirementConfig: z
    .custom<PostRetirementConfig>(
      (val) => Boolean(val && typeof val === 'object' && 'inputs' in val),
    )
    .nullable()
    .optional(),
  stockPlans: z
    .array(
      z.object({
        symbol: z.string().min(1),
        targetBuy: z.number().nullable().optional().default(null),
        targetSell: z.number().nullable().optional().default(null),
        thesis: z.string().optional().default(''),
        tags: z.array(z.string()).optional().default([]),
        updatedAt: z.string(),
      }),
    )
    .optional()
    .default([]),
  stockAlerts: z
    .array(
      z.object({
        id: z.string().min(1),
        symbol: z.string().min(1),
        kind: z.enum(['above', 'below', 'move_pct', 'near_52w_high', 'near_52w_low']),
        threshold: z.number(),
        triggeredAt: z.string().nullable().optional().default(null),
        triggeredDetail: z.string().nullable().optional().default(null),
        createdAt: z.string(),
      }),
    )
    .optional()
    .default([]),
  stockWatchlist: z.array(z.string()).nullable().optional(),
  savedTransactionViews: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        filters: z.record(z.string(), z.union([z.string(), z.boolean(), z.undefined()])),
      }),
    )
    .optional(),
});

function pickSafeRowId(
  db: DatabaseSync,
  table: string,
  originalId: string,
  targetWorkspace: Workspace,
  forceRemap: boolean,
): string {
  if (forceRemap) {
    return crypto.randomUUID();
  }
  const existingInOther = db
    .prepare(`SELECT 1 FROM ${table} WHERE id = ? AND workspace != ?`)
    .get(originalId, targetWorkspace);
  return existingInOther ? crypto.randomUUID() : originalId;
}

export function createSystemRouter(db: DatabaseSync): Router {
  const router = Router();
  const authRateLimiter = createAuthRateLimiter();

  router.get('/status', (req, res) => {
    res.json(buildSystemStatus(db, req));
  });

  router.get('/alerts', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
    const { month: currentMonth, asOfDate } = resolveBudgetMonthAndAsOf(db, workspace);
    const now = new Date();
    const sevenDaysLater = addDaysIso(asOfDate, 7);
    const alerts: AlertItem[] = [];

    // 1. Bank/brokerage connections needing re-auth or in error state
    const badConnections = normalizeRows<{
      id: string;
      institution_name: string;
      status: string;
      last_error: string | null;
    }>(
      db
        .prepare(
          `SELECT id, institution_name, status, last_error
           FROM connections
           WHERE workspace = ? AND status IN ('needs_reauth', 'error')
           ORDER BY institution_name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    );
    for (const conn of badConnections) {
      alerts.push({
        id: `sync:${conn.id}`,
        severity: conn.status === 'needs_reauth' ? 'warning' : 'danger',
        category: 'sync',
        entityType: 'connection',
        entityId: conn.id,
        title:
          conn.status === 'needs_reauth'
            ? `${conn.institution_name} needs re-authentication`
            : `${conn.institution_name} sync error`,
        detail: conn.last_error || 'Reconnect your institution to resume syncing.',
        href: `/accounts?tab=sync&connectionId=${encodeURIComponent(conn.id)}`,
      });
    }

    // 2. Budget categories >= 90% utilized this month (with monthly overrides, parent_id rollups & signed net spend)
    const baseCategories = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM budget_categories WHERE workspace = ? ORDER BY sort_order ASC, name ASC`,
        )
        .all(workspace) as Record<string, unknown>[],
    ).map(
      (r): BudgetCategory => ({
        id: String(r.id),
        workspace: r.workspace as Workspace,
        name: String(r.name),
        bucket: r.bucket as TransactionBucket,
        parentId: r.parent_id ? String(r.parent_id) : null,
        monthlyLimit: Number(r.monthly_limit),
        color: String(r.color),
        sortOrder: Number(r.sort_order),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }),
    );

    const limitOverrides = normalizeRows<{ category_id: string; monthly_limit: number }>(
      db
        .prepare(
          `SELECT category_id, monthly_limit
           FROM budget_category_limits
           WHERE workspace = ? AND month = ?`,
        )
        .all(workspace, currentMonth) as Record<string, unknown>[],
    );
    const limitByCatId = new Map<string, number>();
    for (const row of limitOverrides) {
      limitByCatId.set(String(row.category_id), Number(row.monthly_limit) || 0);
    }
    const effectiveCategories = baseCategories.map((cat) => {
      const ov = limitByCatId.get(cat.id);
      return ov !== undefined ? { ...cat, monthlyLimit: ov } : cat;
    });

    const monthTxs = normalizeRows<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM transactions WHERE workspace = ? AND date LIKE ?`)
        .all(workspace, `${currentMonth}-%`) as Record<string, unknown>[],
    ).map(mapTransactionRow);

    const budgetSplit = readBudgetSplit(db, workspace);
    const budgetSummary = computeMonthlyBudgetSummary(
      monthTxs,
      effectiveCategories,
      currentMonth,
      asOfDate,
      budgetSplit,
    );

    for (const cat of budgetSummary.categories) {
      if (cat.monthlyLimit <= 0 || cat.bucket === 'income' || cat.bucket === 'transfer') {
        continue;
      }
      const limit = Number(cat.monthlyLimit);
      const spent = Number(cat.spentCad);
      const pct = limit > 0 ? (spent / limit) * 100 : 0;
      if (pct >= 90) {
        const over = pct > 100;
        alerts.push({
          id: `budget:${cat.id}`,
          severity: over ? 'danger' : 'warning',
          category: 'budget',
          entityType: 'budget',
          entityId: cat.id,
          title: over
            ? `${cat.name} is over budget (${Math.round(pct)}%)`
            : `${cat.name} is at ${Math.round(pct)}% of budget`,
          detail: `$${spent.toFixed(0)} spent of $${limit.toFixed(0)} monthly limit.`,
          href: `/budget?tab=categories&month=${currentMonth}&categoryId=${encodeURIComponent(cat.id)}`,
        });
      }
    }

    // 3. Upcoming or overdue recurring bills (within 7 days of workspace as-of date)
    const dueBills = normalizeRows<{
      id: string;
      name: string;
      amount: number;
      next_due_date: string;
    }>(
      db
        .prepare(
          `SELECT id, name, amount, next_due_date
           FROM recurring_items
           WHERE workspace = ?
             AND active = 1
             AND is_income = 0
             AND next_due_date <= ?
           ORDER BY next_due_date ASC, name ASC`,
        )
        .all(workspace, sevenDaysLater) as Record<string, unknown>[],
    );
    const asOfMs = Date.parse(`${asOfDate}T00:00:00Z`);
    for (const bill of dueBills) {
      const dueMs = Date.parse(`${bill.next_due_date}T00:00:00Z`);
      const diffDays = Number.isFinite(dueMs)
        ? Math.round((dueMs - asOfMs) / (24 * 60 * 60 * 1000))
        : 0;
      const isOverdue = diffDays < 0;
      const whenLabel = isOverdue
        ? `Overdue by ${Math.abs(diffDays)}d`
        : diffDays === 0
          ? 'Due today'
          : `Due in ${diffDays}d`;
      alerts.push({
        id: `bill:${bill.id}`,
        severity: isOverdue ? 'danger' : 'warning',
        category: 'bill',
        entityType: 'bill',
        entityId: bill.id,
        title: `${bill.name} · ${whenLabel}`,
        detail: `$${Math.abs(Number(bill.amount)).toFixed(2)} scheduled for ${bill.next_due_date}.`,
        href: `/budget?tab=bills&billId=${encodeURIComponent(bill.id)}`,
      });
    }

    // 4. Triggered stock price alerts (evaluated every 5 min by the stock alert scheduler)
    const firedStockAlerts = normalizeRows<{
      id: string;
      symbol: string;
      triggered_at: string | null;
      triggered_detail: string | null;
    }>(
      db
        .prepare(
          `SELECT id, symbol, triggered_at, triggered_detail
           FROM stock_alerts
           WHERE workspace = ? AND triggered_at IS NOT NULL
           ORDER BY triggered_at DESC`,
        )
        .all(workspace) as Record<string, unknown>[],
    );
    for (const fired of firedStockAlerts) {
      alerts.push({
        id: `stock:${fired.id}`,
        severity: 'info',
        category: 'stock',
        entityType: 'stock',
        entityId: fired.id,
        triggeredAt: fired.triggered_at,
        title: `${fired.symbol} price alert`,
        detail: fired.triggered_detail || 'Your alert condition was met.',
        href: `/stocks?symbol=${encodeURIComponent(fired.symbol)}&tab=plan`,
      });
    }

    // 5. Pending transaction review queue
    const pendingReviewRow = normalizeRow<{ c: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM transactions
           WHERE workspace = ? AND review_state = 'pending' AND is_transfer = 0 AND bucket != 'transfer'`,
        )
        .get(workspace) as Record<string, unknown> | undefined,
    );
    const pendingReviewCount = Number(pendingReviewRow?.c ?? 0);
    if (pendingReviewCount > 0) {
      alerts.push({
        id: 'review:pending',
        severity: 'info',
        category: 'review',
        entityType: 'review',
        title: `${pendingReviewCount} transaction${pendingReviewCount === 1 ? '' : 's'} to review`,
        detail: 'Uncategorized transactions are waiting in your review queue.',
        href: '/transactions?review=1',
      });
    }

    // 6. Possible duplicate transactions
    const dupSince = subtractDaysIso(asOfDate, 365);
    const dupRows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT * FROM transactions
           WHERE workspace = ? AND is_transfer = 0 AND bucket != 'transfer' AND date >= ?
           ORDER BY date DESC, id DESC`,
        )
        .all(workspace, dupSince) as Record<string, unknown>[],
    ).map(mapTransactionRow);
    const dupPairsCount = findPossibleDuplicates(dupRows).length;
    if (dupPairsCount > 0) {
      alerts.push({
        id: 'duplicates:possible',
        severity: 'warning',
        category: 'duplicates',
        entityType: 'duplicates',
        title: `${dupPairsCount} possible duplicate pair${dupPairsCount === 1 ? '' : 's'}`,
        detail: 'Review potential duplicate transactions and dismiss or remove copies.',
        href: '/transactions?duplicates=1',
      });
    }

    // 7. Over-contributed CRA registered room
    const fhsaSettingKey = user ? `fhsa_eligible_${user.id}` : 'fhsa_eligible';
    const fhsaRaw = readSetting(db, fhsaSettingKey);
    const roomFhsaEligible = fhsaRaw === null ? true : resolveFhsaEligibility(db, user?.id);
    const unifiedRooms = listUnifiedRooms(db, workspace, {
      fhsaEligible: roomFhsaEligible,
      fxRate,
    });
    const roomSummary = toContributionRoomResponse(unifiedRooms);
    for (const bucket of roomSummary.buckets) {
      if (bucket.remainingRoom < 0) {
        const overAmt = Math.abs(bucket.remainingRoom);
        alerts.push({
          id: `room:${bucket.accountType}`,
          severity: 'danger',
          category: 'room',
          entityType: 'room',
          entityId: bucket.accountType,
          title: `${bucket.label} over-contributed by $${overAmt.toFixed(0)}`,
          detail: `$${bucket.ytdContributed.toFixed(0)} contributed vs $${bucket.totalRoom.toFixed(0)} available ${roomSummary.taxYear} room.`,
          href: `/investments?tab=contribution&accountType=${bucket.accountType}`,
        });
      }
    }

    // 8. External drive auto-backup disconnected or stale (never expose server paths to demo guests)
    if (!isDemoGuestSession(req)) {
      const driveStatus = getDriveBackupStatus();
      if (driveStatus.configured) {
        if (!driveStatus.driveMounted) {
          alerts.push({
            id: 'backup:drive',
            severity: 'warning',
            category: 'backup',
            entityType: 'backup',
            title: 'External backup drive not connected',
            detail: `Configured backup folder (${driveStatus.backupDir}) is currently unavailable.`,
            href: '/settings?section=drive',
          });
        } else {
          const lastMs = driveStatus.lastBackupAt ? Date.parse(driveStatus.lastBackupAt) : Number.NaN;
          const staleMs = 26 * 60 * 60 * 1000;
          if (!Number.isFinite(lastMs) || Date.now() - lastMs > staleMs) {
            alerts.push({
              id: 'backup:drive',
              severity: 'warning',
              category: 'backup',
              entityType: 'backup',
              title: 'External drive backup is overdue',
              detail: driveStatus.lastBackupAt
                ? `Last snapshot was saved on ${driveStatus.lastBackupAt.slice(0, 10)}.`
                : 'No backup snapshot has been saved to the mounted drive yet.',
              href: '/settings?section=drive',
            });
          }
        }
      }
    }

    const severityOrder = { danger: 0, warning: 1, info: 2 };
    alerts.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

    const response: AlertsResponse = {
      alerts,
      count: alerts.length,
      generatedAt: now.toISOString(),
    };
    res.json(response);
  });

  const generateHouseholdInviteCode = (): string => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 16; attempt++) {
      const bytes = crypto.randomBytes(8);
      let raw = '';
      for (let i = 0; i < 8; i++) {
        raw += alphabet[bytes[i] % alphabet.length];
      }
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      const exists = db
        .prepare(`SELECT 1 FROM households WHERE UPPER(invite_code) = UPPER(?)`)
        .get(code);
      if (!exists) return code;
    }
    return crypto.randomBytes(4).toString('hex').toUpperCase();
  };

  const ensureDefaultHousehold = (now: string): string => {
    const existing = normalizeRow<{ id: string }>(
      db.prepare(`SELECT id FROM households WHERE id = 'hh-default'`).get() as
        | Record<string, unknown>
        | undefined,
    );
    if (existing?.id) return existing.id;
    const code = generateHouseholdInviteCode();
    db.prepare(
      `INSERT INTO households (id, name, invite_code, created_by_user_id, created_at, updated_at)
       VALUES ('hh-default', 'Shared Household', ?, NULL, ?, ?)`,
    ).run(code, now, now);
    return 'hh-default';
  };

  router.patch('/household/opt-in', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to join the shared household.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to update household sharing.');
    }
    const body = z.object({ optedIn: z.boolean() }).parse(req.body);
    const now = new Date().toISOString();
    if (body.optedIn) {
      const selfRow = normalizeRow<{ household_id: string | null }>(
        db.prepare(`SELECT household_id FROM users WHERE id = ?`).get(user.id) as
          | Record<string, unknown>
          | undefined,
      );
      const householdId = selfRow?.household_id || ensureDefaultHousehold(now);
      db.prepare(
        `UPDATE users SET household_id = ?, household_opt_in = 1, updated_at = ? WHERE id = ?`,
      ).run(householdId, now, user.id);
      res.json({ householdOptIn: true, householdId });
      return;
    }
    db.prepare(
      `UPDATE users SET household_id = NULL, household_opt_in = 0, updated_at = ? WHERE id = ?`,
    ).run(now, user.id);
    res.json({ householdOptIn: false, householdId: null });
  });

  router.get('/households', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(403, 'DEMO_RESTRICTED', 'Admin access is disabled in demo mode.');
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to manage households.');
    }
    if (!user.isAdmin) {
      throw new HttpError(403, 'FORBIDDEN', 'Only admins can list all households.');
    }
    const rows = normalizeRows<{
      id: string;
      name: string;
      invite_code: string;
      created_at: string;
      member_count: number;
    }>(
      db
        .prepare(
          `SELECT
             h.id,
             h.name,
             h.invite_code,
             h.created_at,
             COUNT(u.id) AS member_count
           FROM households h
           LEFT JOIN users u ON u.household_id = h.id
           GROUP BY h.id
           ORDER BY h.created_at ASC, LOWER(h.name) ASC`,
        )
        .all() as Record<string, unknown>[],
    );
    const households: HouseholdGroupInfo[] = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      inviteCode: String(r.invite_code),
      memberCount: Number(r.member_count ?? 0),
      createdAt: String(r.created_at),
    }));
    res.json({ households });
  });

  router.post('/households', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to create a household.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to create a household.');
    }
    const body = z
      .object({
        name: z.string().trim().min(1, 'Household name is required.').max(80),
        assignCurrentUser: z.boolean().optional(),
      })
      .parse(req.body);
    const assignSelf = body.assignCurrentUser !== false;
    if (!assignSelf && !user.isAdmin) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Only admins can create a household without joining it.',
      );
    }
    const id = `hh-${crypto.randomUUID()}`;
    const inviteCode = generateHouseholdInviteCode();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO households (id, name, invite_code, created_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, body.name, inviteCode, user.id, now, now);
    if (assignSelf) {
      db.prepare(
        `UPDATE users SET household_id = ?, household_opt_in = 1, updated_at = ? WHERE id = ?`,
      ).run(id, now, user.id);
    }
    const household: HouseholdGroupInfo = {
      id,
      name: body.name,
      inviteCode,
      memberCount: assignSelf ? 1 : 0,
      createdAt: now,
    };
    res.status(201).json({ household });
  });

  router.post('/households/join', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to join a household.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to join a household.');
    }
    const body = z
      .object({ inviteCode: z.string().trim().min(4, 'Enter a valid invite code.').max(32) })
      .parse(req.body);
    const normalizedCode = body.inviteCode.toUpperCase();
    const row = normalizeRow<{ id: string; name: string; invite_code: string; created_at: string }>(
      db
        .prepare(
          `SELECT id, name, invite_code, created_at FROM households WHERE UPPER(invite_code) = ?`,
        )
        .get(normalizedCode) as Record<string, unknown> | undefined,
    );
    if (!row) {
      throw new HttpError(404, 'HOUSEHOLD_NOT_FOUND', 'No household matches that invite code.');
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users SET household_id = ?, household_opt_in = 1, updated_at = ? WHERE id = ?`,
    ).run(row.id, now, user.id);
    res.json({
      household: {
        id: String(row.id),
        name: String(row.name),
        inviteCode: String(row.invite_code),
        createdAt: String(row.created_at),
      },
    });
  });

  router.post('/households/leave', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to leave a household.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to leave a household.');
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users SET household_id = NULL, household_opt_in = 0, updated_at = ? WHERE id = ?`,
    ).run(now, user.id);
    res.json({ householdOptIn: false, householdId: null });
  });

  router.patch('/households/current', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(403, 'DEMO_RESTRICTED', 'Demo profiles cannot rename households.');
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to rename your household.');
    }
    const body = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
    const selfRow = normalizeRow<{ household_id: string | null }>(
      db.prepare(`SELECT household_id FROM users WHERE id = ?`).get(user.id) as
        | Record<string, unknown>
        | undefined,
    );
    if (!selfRow?.household_id) {
      throw new HttpError(404, 'HOUSEHOLD_NOT_FOUND', 'You are not in a household.');
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE households SET name = ?, updated_at = ? WHERE id = ?`).run(
      body.name,
      now,
      selfRow.household_id,
    );
    res.json({ householdId: selfRow.household_id, name: body.name });
  });

  router.post('/households/assign', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(403, 'DEMO_RESTRICTED', 'Admin access is disabled in demo mode.');
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to manage household membership.');
    }
    if (!user.isAdmin) {
      throw new HttpError(403, 'FORBIDDEN', 'Only admins can assign users to households.');
    }
    const body = z
      .object({
        userId: z.string().trim().min(1),
        householdId: z.string().trim().min(1).nullable(),
      })
      .parse(req.body);
    const targetUser = normalizeRow<{ id: string }>(
      db.prepare(`SELECT id FROM users WHERE id = ?`).get(body.userId) as
        | Record<string, unknown>
        | undefined,
    );
    if (!targetUser) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'Target user not found.');
    }
    if (body.householdId !== null) {
      const targetHh = normalizeRow<{ id: string }>(
        db.prepare(`SELECT id FROM households WHERE id = ?`).get(body.householdId) as
          | Record<string, unknown>
          | undefined,
      );
      if (!targetHh) {
        throw new HttpError(404, 'HOUSEHOLD_NOT_FOUND', 'Target household not found.');
      }
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users SET household_id = ?, household_opt_in = ?, updated_at = ? WHERE id = ?`,
    ).run(body.householdId, body.householdId ? 1 : 0, now, body.userId);
    res.json({ userId: body.userId, householdId: body.householdId });
  });

  router.get('/household', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to view the shared household.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to view the shared household.');
    }
    const monthParam =
      typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
        ? req.query.month
        : getLocalIsoDate().slice(0, 7);

    const selfRow = normalizeRow<{
      household_opt_in: number;
      household_id: string | null;
      hh_name: string | null;
      hh_invite_code: string | null;
      hh_created_at: string | null;
    }>(
      db
        .prepare(
          `SELECT
             u.household_opt_in,
             u.household_id,
             h.name AS hh_name,
             h.invite_code AS hh_invite_code,
             h.created_at AS hh_created_at
           FROM users u
           LEFT JOIN households h ON h.id = u.household_id
           WHERE u.id = ?`,
        )
        .get(user.id) as Record<string, unknown> | undefined,
    );
    const householdId = selfRow?.household_id ? String(selfRow.household_id) : null;
    if (!householdId || !selfRow?.hh_name) {
      const empty: HouseholdSummaryResponse = {
        isOptedIn: false,
        household: null,
        month: monthParam,
        memberCount: 0,
        members: [],
        combined: null,
        categoryTotals: [],
      };
      res.json(empty);
      return;
    }

    const householdInfo: HouseholdGroupInfo = {
      id: householdId,
      name: String(selfRow.hh_name),
      inviteCode: String(selfRow.hh_invite_code ?? ''),
      createdAt: selfRow.hh_created_at ? String(selfRow.hh_created_at) : undefined,
    };

    const fxRate = getEffectiveFxRate(db, user.fxOverride).rate;
    const optedInUsers = normalizeRows<{
      id: string;
      username: string;
      display_name: string;
    }>(
      db
        .prepare(
          `SELECT id, username, display_name
           FROM users
           WHERE household_id = ?
           ORDER BY created_at ASC, LOWER(username) ASC`,
        )
        .all(householdId) as Record<string, unknown>[],
    );

    const selfWs = userLiveWorkspace(user.id);
    const selfCategories = normalizeRows<{ id: string; name: string }>(
      db
        .prepare(`SELECT id, name FROM budget_categories WHERE workspace = ?`)
        .all(selfWs) as Record<string, unknown>[],
    );
    const selfCategoryIdByKey = new Map<string, string>();
    for (const c of selfCategories) {
      selfCategoryIdByKey.set(c.name.trim().toLowerCase(), c.id);
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const members: HouseholdMemberSummary[] = [];
    const catMap = new Map<
      string,
      {
        name: string;
        categoryId: string | null;
        bucket: TransactionBucket;
        spentCad: number;
        selfSpentCad: number;
        budgetedCad: number;
        members: Set<string>;
      }
    >();

    let totalAssets = 0;
    let totalLiabilities = 0;
    let totalIncome = 0;
    let totalSpent = 0;
    let totalBudgetLimit = 0;

    for (const member of optedInUsers) {
      const ws = `u:${member.id}:live`;
      const isSelf = member.id === user.id;
      const accounts = normalizeRows<{
        id: string;
        account_class: string;
        currency: string;
        balance: number;
      }>(
        db
          .prepare(
            `SELECT id, account_class, currency, balance
             FROM accounts
             WHERE workspace = ? AND is_hidden = 0`,
          )
          .all(ws) as Record<string, unknown>[],
      );

      let assetsCad = 0;
      let liabilitiesCad = 0;
      for (const acc of accounts) {
        const mult = acc.currency === 'USD' ? fxRate : 1;
        const valCad = (Number(acc.balance) || 0) * mult;
        if (acc.account_class === 'credit' || acc.account_class === 'liability') {
          liabilitiesCad += Math.abs(valCad);
        } else if (valCad >= 0) {
          assetsCad += valCad;
        } else {
          liabilitiesCad += Math.abs(valCad);
        }
      }

      const holdingRows = normalizeRows<{
        quantity: number;
        currency: string;
        effective_price: number;
      }>(
        db
          .prepare(
            `SELECT h.quantity, h.currency, COALESCE(q.price, h.avg_cost) AS effective_price
             FROM holdings h
             INNER JOIN accounts a ON a.id = h.account_id
             LEFT JOIN market_quotes q ON UPPER(q.symbol) = UPPER(h.symbol)
             WHERE h.workspace = ? AND a.workspace = ? AND a.is_hidden = 0`,
          )
          .all(ws, ws) as Record<string, unknown>[],
      );
      for (const h of holdingRows) {
        const qty = Number(h.quantity) || 0;
        const price = Number(h.effective_price) || 0;
        const mult = h.currency === 'USD' ? fxRate : 1;
        assetsCad += qty * price * mult;
      }

      const flowRows = normalizeRows<{
        category: string;
        bucket: TransactionBucket;
        inflow: number;
        outflow: number;
      }>(
        db
          .prepare(
            `SELECT
               category,
               bucket,
               SUM(CASE WHEN bucket = 'income' AND amount_cad > 0 THEN amount_cad ELSE 0 END) AS inflow,
               SUM(CASE WHEN bucket != 'income' THEN -amount_cad ELSE 0 END) AS outflow
             FROM transactions
             WHERE workspace = ?
               AND date LIKE ?
               AND is_transfer = 0
               AND bucket != 'transfer'
             GROUP BY LOWER(category)`,
          )
          .all(ws, `${monthParam}-%`) as Record<string, unknown>[],
      );

      let monthlyIncomeCad = 0;
      let monthlySpentCad = 0;
      for (const row of flowRows) {
        const inflow = Math.max(0, Number(row.inflow) || 0);
        const outflow = Math.max(0, Number(row.outflow) || 0);
        monthlyIncomeCad += inflow;
        monthlySpentCad += outflow;
        if (outflow > 0) {
          const key = String(row.category).trim().toLowerCase();
          const entry = catMap.get(key) ?? {
            name: String(row.category),
            categoryId: selfCategoryIdByKey.get(key) ?? null,
            bucket: row.bucket,
            spentCad: 0,
            selfSpentCad: 0,
            budgetedCad: 0,
            members: new Set<string>(),
          };
          entry.spentCad += outflow;
          if (isSelf) {
            entry.selfSpentCad += outflow;
          }
          entry.members.add(member.id);
          catMap.set(key, entry);
        }
      }

      const budgetRows = normalizeRows<{
        name: string;
        bucket: TransactionBucket;
        monthly_limit: number;
      }>(
        db
          .prepare(
            `SELECT bc.name, bc.bucket, COALESCE(bcl.monthly_limit, bc.monthly_limit) AS monthly_limit
             FROM budget_categories bc
             LEFT JOIN budget_category_limits bcl
               ON bcl.workspace = bc.workspace AND bcl.category_id = bc.id AND bcl.month = ?
             WHERE bc.workspace = ?
               AND COALESCE(bcl.monthly_limit, bc.monthly_limit) > 0
               AND bc.bucket NOT IN ('income', 'transfer')`,
          )
          .all(monthParam, ws) as Record<string, unknown>[],
      );

      let monthlyBudgetLimitCad = 0;
      for (const cat of budgetRows) {
        const limit = Number(cat.monthly_limit) || 0;
        monthlyBudgetLimitCad += limit;
        const key = String(cat.name).trim().toLowerCase();
        const entry = catMap.get(key) ?? {
          name: String(cat.name),
          categoryId: selfCategoryIdByKey.get(key) ?? null,
          bucket: cat.bucket,
          spentCad: 0,
          selfSpentCad: 0,
          budgetedCad: 0,
          members: new Set<string>(),
        };
        entry.budgetedCad += limit;
        entry.members.add(member.id);
        catMap.set(key, entry);
      }

      assetsCad = round2(assetsCad);
      liabilitiesCad = round2(liabilitiesCad);
      const netWorthCad = round2(assetsCad - liabilitiesCad);
      monthlyIncomeCad = round2(monthlyIncomeCad);
      monthlySpentCad = round2(monthlySpentCad);
      monthlyBudgetLimitCad = round2(monthlyBudgetLimitCad);

      totalAssets += assetsCad;
      totalLiabilities += liabilitiesCad;
      totalIncome += monthlyIncomeCad;
      totalSpent += monthlySpentCad;
      totalBudgetLimit += monthlyBudgetLimitCad;

      members.push({
        id: member.id,
        username: member.username,
        displayName: member.display_name,
        netWorthCad,
        assetsCad,
        liabilitiesCad,
        monthlyIncomeCad,
        monthlySpentCad,
        monthlyBudgetLimitCad,
      });
    }

    const categoryTotals: HouseholdCategorySummary[] = Array.from(catMap.values())
      .map((c) => ({
        name: c.name,
        categoryId: c.categoryId,
        bucket: c.bucket,
        spentCad: round2(c.spentCad),
        selfSpentCad: round2(c.selfSpentCad),
        budgetedCad: round2(c.budgetedCad),
        memberCount: c.members.size,
      }))
      .sort((a, b) => b.spentCad - a.spentCad || b.budgetedCad - a.budgetedCad);

    const savingsRatePct =
      totalIncome > 0 ? round2(((totalIncome - totalSpent) / totalIncome) * 100) : 0;

    const response: HouseholdSummaryResponse = {
      isOptedIn: true,
      household: { ...householdInfo, memberCount: members.length },
      month: monthParam,
      memberCount: members.length,
      members,
      combined: {
        netWorthCad: round2(totalAssets - totalLiabilities),
        assetsCad: round2(totalAssets),
        liabilitiesCad: round2(totalLiabilities),
        monthlyIncomeCad: round2(totalIncome),
        monthlySpentCad: round2(totalSpent),
        monthlyBudgetLimitCad: round2(totalBudgetLimit),
        savingsRatePct,
      },
      categoryTotals,
    };
    res.json(response);
  });

  router.post('/workspace', (req, res) => {
    const body = z.object({ workspace: workspaceSchema }).parse(req.body);
    if (isDemoGuestSession(req) && body.workspace === 'live') {
      throw new HttpError(
        403,
        'DEMO_RESTRICTED',
        'Sign in to a personal profile to access live data.',
      );
    }
    const user = getAuthenticatedUser(req, db);
    if (user) {
      db.prepare(`UPDATE users SET active_workspace = ?, updated_at = ? WHERE id = ?`).run(
        body.workspace,
        new Date().toISOString(),
        user.id,
      );
      const updatedUser: AuthenticatedUser = { ...user, activeWorkspace: body.workspace };
      res.json(buildSystemStatus(db, req, true, updatedUser));
      return;
    }
    upsertSetting(db, 'active_workspace', body.workspace);
    res.json(buildSystemStatus(db, req));
  });

  router.patch('/preferences', (req, res) => {
    const body = z
      .object({
        theme: z.enum(['light', 'dark', 'auto']).optional(),
        privacyBlur: z.boolean().optional(),
        fxOverride: z.number().positive().max(100).nullable().optional(),
        fhsaEligible: z.boolean().optional(),
        province: provinceSchema.optional(),
      })
      .parse(req.body);

    const activeWs = resolveWorkspace(db, req);
    const nowIso = new Date().toISOString();
    const user = getAuthenticatedUser(req, db);
    if (user) {
      const nextDbTheme: 'light' | 'dark' =
        body.theme === 'light' || body.theme === 'dark' ? body.theme : user.theme;
      const nextBlur = body.privacyBlur ?? user.privacyBlur;
      const nextFx = body.fxOverride !== undefined ? body.fxOverride : user.fxOverride;
      runInTransaction(db, () => {
        if (body.province !== undefined && activeWs !== 'demo') {
          db.prepare(
            `UPDATE users
             SET theme = ?, privacy_blur = ?, fx_override = ?, province = ?, updated_at = ?
             WHERE id = ?`,
          ).run(nextDbTheme, nextBlur ? 1 : 0, nextFx, body.province, nowIso, user.id);
        } else {
          db.prepare(
            `UPDATE users
             SET theme = ?, privacy_blur = ?, fx_override = ?, updated_at = ?
             WHERE id = ?`,
          ).run(nextDbTheme, nextBlur ? 1 : 0, nextFx, nowIso, user.id);
        }

        if (body.theme !== undefined) {
          upsertSetting(db, `theme_mode_${user.id}`, body.theme);
        }

        if (body.fhsaEligible !== undefined) {
          upsertSetting(db, `fhsa_eligible_${user.id}`, body.fhsaEligible ? '1' : '0');
          db.prepare(
            `UPDATE accounts SET is_hidden = ?, updated_at = ?
             WHERE workspace = ? AND (subtype = 'fhsa' OR LOWER(name) LIKE '%fhsa%')`,
          ).run(body.fhsaEligible ? 0 : 1, nowIso, activeWs);
        }

        if (body.province !== undefined) {
          upsertSetting(db, `province:${activeWs}`, body.province);
          db.prepare(
            `UPDATE salary_profiles SET province = ?, updated_at = ? WHERE workspace = ?`,
          ).run(body.province, nowIso, activeWs);
        }
      });

      const updatedUser: AuthenticatedUser = {
        ...user,
        theme: nextDbTheme,
        privacyBlur: nextBlur,
        fxOverride: nextFx,
      };
      res.json(buildSystemStatus(db, req, true, updatedUser));
      return;
    }

    runInTransaction(db, () => {
      if (body.theme !== undefined) {
        upsertSetting(db, 'theme', body.theme);
      }
      if (body.privacyBlur !== undefined) {
        upsertSetting(db, 'privacy_blur', body.privacyBlur ? '1' : '0');
      }
      if (body.fxOverride !== undefined) {
        upsertSetting(db, 'fx_override', body.fxOverride === null ? 'null' : String(body.fxOverride));
      }
      if (body.fhsaEligible !== undefined) {
        upsertSetting(db, 'fhsa_eligible', body.fhsaEligible ? '1' : '0');
        db.prepare(
          `UPDATE accounts SET is_hidden = ?, updated_at = ?
           WHERE workspace = ? AND (subtype = 'fhsa' OR LOWER(name) LIKE '%fhsa%')`,
        ).run(body.fhsaEligible ? 0 : 1, nowIso, activeWs);
      }
      if (body.province !== undefined) {
        upsertSetting(db, `province:${activeWs}`, body.province);
        db.prepare(
          `UPDATE salary_profiles SET province = ?, updated_at = ? WHERE workspace = ?`,
        ).run(body.province, nowIso, activeWs);
      }
    });

    res.json(buildSystemStatus(db, req));
  });

  router.post('/pin/set', (req, res) => {
    const authMode = getAuthMode();
    if (isPasswordManagedByEnv()) {
      throw new HttpError(
        400,
        'ENV_PASSWORD_LOCKED',
        'Password is managed by environment configuration and cannot be changed via the API',
      );
    }

    const body = z
      .object({
        pin: z.string().max(128),
        currentPin: z.string().optional(),
      })
      .parse(req.body);

    const trimmedLen = body.pin.trim().length;
    if (authMode === 'cloud') {
      if (trimmedLen < 10) {
        throw new HttpError(400, 'WEAK_PASSWORD', 'Cloud password must be at least 10 characters');
      }
    } else if (trimmedLen < 4) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'PIN must be at least 4 characters');
    }

    const existingHash = getEffectiveAuthHash(db);
    if (existingHash) {
      if (!body.currentPin || !verifyPin(body.currentPin, existingHash)) {
        throw new HttpError(
          401,
          'INVALID_PIN',
          authMode === 'cloud'
            ? 'Current password is required and must match'
            : 'Current PIN is required and must match',
        );
      }
    }

    const newHash = hashPin(body.pin);
    upsertSetting(db, 'pin_hash', newHash);
    authRateLimiter.reset(req);
    const token = createSessionToken();
    setSessionCookie(req, res, token);

    const payload: PinActionResponse = {
      ok: true,
      status: buildSystemStatus(db, req, true),
    };
    res.json(payload);
  });

  router.post('/pin/unlock', (req, res) => {
    if (!authRateLimiter.check(req, res)) {
      return;
    }

    const body = z.object({ pin: z.string().min(1) }).parse(req.body);
    const existingHash = getEffectiveAuthHash(db);
    if (!existingHash) {
      throw new HttpError(
        400,
        isAuthBootstrapRequired(db) ? 'AUTH_BOOTSTRAP_REQUIRED' : 'PIN_NOT_ENABLED',
        isAuthBootstrapRequired(db)
          ? 'Initial cloud password must be set before signing in'
          : 'PIN lock is not currently enabled',
      );
    }

    if (!verifyPin(body.pin, existingHash)) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(
        401,
        'INVALID_PIN',
        getAuthMode() === 'cloud' ? 'Incorrect password' : 'Incorrect PIN',
      );
    }

    authRateLimiter.reset(req);
    const token = createSessionToken();
    setSessionCookie(req, res, token);

    const payload: PinActionResponse = {
      ok: true,
      status: buildSystemStatus(db, req, true),
    };
    res.json(payload);
  });

  router.post('/pin/disable', (req, res) => {
    if (getAuthMode() === 'cloud' || isPasswordManagedByEnv()) {
      throw new HttpError(
        400,
        'CLOUD_AUTH_REQUIRED',
        'Password authentication cannot be disabled in cloud mode or when managed by environment configuration',
      );
    }

    const body = z.object({ pin: z.string().min(1) }).parse(req.body);
    const existingHash = getStoredPinHash(db);
    if (!existingHash) {
      throw new HttpError(400, 'PIN_NOT_ENABLED', 'PIN lock is not currently enabled');
    }

    if (!verifyPin(body.pin, existingHash)) {
      throw new HttpError(401, 'INVALID_PIN', 'Incorrect PIN');
    }

    db.prepare(`DELETE FROM app_settings WHERE key = 'pin_hash'`).run();
    clearSessionCookie(req, res);

    const payload: PinActionResponse = {
      ok: true,
      status: buildSystemStatus(db, req, true),
    };
    res.json(payload);
  });

  router.post('/auth/demo', (req, res) => {
    const token = createSessionToken({ scope: 'demo-guest' });
    setSessionCookie(req, res, token);
    const payload: LogoutResponse = {
      ok: true,
      status: buildSystemStatus(db, req, true, null, true),
    };
    res.json(payload);
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    const payload: LogoutResponse = {
      ok: true,
      status: buildSystemStatus(db, req, false, null, false),
    };
    res.json(payload);
  });

  router.post('/auth/register', (req, res) => {
    if (!authRateLimiter.check(req, res)) {
      return;
    }

    const body = z
      .object({
        username: z.string().trim().min(1, 'Username is required').max(40, 'Username must be at most 40 characters'),
        displayName: z.string().trim().max(60).optional(),
        password: z.string().max(128).optional().default(''),
        recoveryPhone: z.string().trim().max(40).optional(),
        recoveryEmail: z.string().trim().max(120).optional(),
      })
      .parse(req.body);

    const username = body.username.trim();
    if (!/^[a-zA-Z0-9 _.'-]+$/.test(username)) {
      throw new HttpError(
        400,
        'INVALID_USERNAME',
        'Username may only contain letters, numbers, spaces, hyphens, underscores, dots, or apostrophes',
      );
    }

    const authMode = getAuthMode();
    const trimmedPassword = body.password.trim();
    const minPasswordLen = authMode === 'cloud' ? 6 : 4;
    if (authMode === 'cloud' || trimmedPassword.length > 0) {
      if (trimmedPassword.length < minPasswordLen) {
        throw new HttpError(
          400,
          authMode === 'cloud' ? 'WEAK_PASSWORD' : 'VALIDATION_ERROR',
          `Password must be at least ${minPasswordLen} characters`,
        );
      }
    }

    const existing = normalizeRow<{ id: string }>(
      db
        .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`)
        .get(username) as Record<string, unknown> | undefined,
    );
    if (existing) {
      throw new HttpError(409, 'USERNAME_TAKEN', `Username "${username}" is already taken`);
    }

    const existingCountRow = normalizeRow<{ cnt: number }>(
      db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as Record<string, unknown> | undefined,
    );
    const isAdmin = !existingCountRow || Number(existingCountRow.cnt) === 0;
    const displayName =
      body.displayName && body.displayName.trim().length > 0 ? body.displayName.trim() : username;
    const recoveryPhone = normalizeRecoveryPhone(body.recoveryPhone);
    const recoveryEmail = normalizeRecoveryEmail(body.recoveryEmail);
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const passwordHash = trimmedPassword.length > 0 ? hashPin(body.password) : '';
    const targetWs = userLiveWorkspace(id);

    let migratedTheme: 'light' | 'dark' = 'light';
    let migratedPrivacyBlur = false;
    let migratedFxOverride: number | null = null;

    runInTransaction(db, () => {
      let initialProvince: ProvinceCode = 'QC';
      if (isAdmin) {
        const rawTheme = readSetting(db, 'theme');
        if (rawTheme === 'dark') migratedTheme = 'dark';
        migratedPrivacyBlur = readSetting(db, 'privacy_blur') === '1';
        const rawFx = readSetting(db, 'fx_override');
        const parsedFx = rawFx && rawFx !== 'null' ? Number(rawFx) : NaN;
        migratedFxOverride = Number.isFinite(parsedFx) && parsedFx > 0 ? parsedFx : null;
        initialProvince = parseProvinceCode(readSetting(db, 'province:live')) ?? 'QC';
      }

      db.prepare(
        `INSERT INTO users (
          id, username, display_name, password_hash, recovery_phone, recovery_email, is_admin,
          active_workspace, theme, privacy_blur, fx_override, province, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'live', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        username,
        displayName,
        passwordHash,
        recoveryPhone,
        recoveryEmail,
        isAdmin ? 1 : 0,
        migratedTheme,
        migratedPrivacyBlur ? 1 : 0,
        migratedFxOverride,
        initialProvince,
        nowIso,
        nowIso,
      );

      // Migrate any existing single-user 'live' data to the first user's workspace
      if (isAdmin) {
        const scopedTables = [
          'investment_activities',
          'holdings',
          'transactions',
          'accounts',
          'connections',
          'portfolio_snapshots',
          'salary_profiles',
          'budget_category_limits',
          'budget_categories',
          'categorization_rules',
          'recurring_items',
          'savings_goals',
          'registered_rooms',
          'planning_scenarios',
          'stock_alerts',
          'stock_plans',
        ];
        for (const table of scopedTables) {
          db.prepare(`UPDATE ${table} SET workspace = ? WHERE workspace = 'live'`).run(targetWs);
        }

        const keyMigrations: Array<[string, string]> = [
          ['snaptrade_user_live', `snaptrade_user_${targetWs}`],
          ['stock_watchlist_live', `stock_watchlist_${targetWs}`],
          ['tx_saved_views_live', `tx_saved_views_${targetWs}`],
          ['budget_split:live', `budget_split:${targetWs}`],
          ['post_retirement:live', `post_retirement:${targetWs}`],
          ['province:live', `province:${targetWs}`],
          ['contribution_room_live', `contribution_room_${targetWs}`],
          ['contribution_room_migrated_live', `contribution_room_migrated_${targetWs}`],
          ['auto_sync_enabled', `auto_sync_enabled_${targetWs}`],
          ['auto_sync_interval_hours', `auto_sync_interval_hours_${targetWs}`],
          ['auto_sync_last_run_at', `auto_sync_last_run_at_${targetWs}`],
          ['auto_sync_last_summary', `auto_sync_last_summary_${targetWs}`],
          ['theme', `theme_mode_${id}`],
          ['fhsa_eligible', `fhsa_eligible_${id}`],
        ];
        for (const [fromKey, toKey] of keyMigrations) {
          const val = readSetting(db, fromKey);
          if (val !== null) {
            db.prepare(
              `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
            ).run(toKey, val, nowIso);
          }
        }
      }
    });

    const newUser: AuthenticatedUser = {
      id,
      username,
      displayName,
      recoveryPhone,
      recoveryEmail,
      isAdmin,
      activeWorkspace: 'live',
      theme: migratedTheme,
      privacyBlur: migratedPrivacyBlur,
      fxOverride: migratedFxOverride,
      createdAt: nowIso,
    };

    authRateLimiter.reset(req);
    const token = createSessionToken({ scope: 'user-session', userId: id });
    setSessionCookie(req, res, token);
    trustDeviceUser(req, res, id);

    const payload: AuthActionResponse = {
      ok: true,
      user: toUserProfile(newUser),
      status: buildSystemStatus(db, req, true, newUser),
    };
    res.status(201).json(payload);
  });

  router.post('/auth/recover-username', (req, res) => {
    if (!authRateLimiter.check(req, res)) {
      return;
    }

    const body = z
      .object({
        identifier: z.string().trim().min(1, 'Enter your phone number or email address').max(120),
      })
      .parse(req.body);

    const normalizedEmail = normalizeRecoveryEmail(body.identifier);
    const normalizedPhone = normalizeRecoveryPhone(body.identifier);

    if (!normalizedEmail && !normalizedPhone) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'Enter a valid phone number or email address.',
      );
    }

    const rows = normalizeRows<{ username: string; display_name: string }>(
      (normalizedEmail
        ? db
            .prepare(
              `SELECT username, display_name FROM users WHERE LOWER(recovery_email) = ? ORDER BY created_at ASC`,
            )
            .all(normalizedEmail)
        : db
            .prepare(
              `SELECT username, display_name FROM users WHERE recovery_phone = ? ORDER BY created_at ASC`,
            )
            .all(normalizedPhone)) as Record<string, unknown>[],
    );

    if (rows.length === 0) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(
        404,
        'NOT_FOUND',
        'No profile matched that phone number or email address.',
      );
    }

    authRateLimiter.reset(req);
    res.json({
      ok: true,
      matches: rows.map((r) => ({
        username: String(r.username),
        displayName: String(r.display_name),
      })),
    });
  });

  router.post('/auth/login', (req, res) => {
    if (!authRateLimiter.check(req, res)) {
      return;
    }

    const body = z
      .object({
        username: z.string().trim().min(1, 'Username is required'),
        password: z.string().optional().default(''),
      })
      .parse(req.body);

    const row = normalizeRow<Record<string, unknown>>(
      db
        .prepare(
          `SELECT id, username, display_name, recovery_phone, recovery_email, date_of_birth, password_hash, is_admin,
                  active_workspace, theme, privacy_blur, fx_override, created_at
           FROM users WHERE LOWER(username) = LOWER(?)`,
        )
        .get(body.username.trim()) as Record<string, unknown> | undefined,
    );

    const storedHash = row ? String(row.password_hash) : '';
    const passwordMatches =
      Boolean(row) &&
      (storedHash === '' ? true : verifyPin(body.password, storedHash));

    if (!row || !passwordMatches) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }

    const user: AuthenticatedUser = {
      id: String(row.id),
      username: String(row.username),
      displayName: String(row.display_name),
      recoveryPhone: row.recovery_phone ? String(row.recovery_phone) : null,
      recoveryEmail: row.recovery_email ? String(row.recovery_email) : null,
      dateOfBirth: row.date_of_birth ? String(row.date_of_birth) : null,
      isAdmin: Boolean(row.is_admin),
      activeWorkspace: row.active_workspace === 'demo' ? 'demo' : 'live',
      theme: row.theme === 'dark' ? 'dark' : 'light',
      privacyBlur: Boolean(row.privacy_blur),
      fxOverride:
        row.fx_override === null || row.fx_override === undefined ? null : Number(row.fx_override),
      createdAt: String(row.created_at),
    };

    authRateLimiter.reset(req);
    const token = createSessionToken({ scope: 'user-session', userId: user.id });
    setSessionCookie(req, res, token);
    trustDeviceUser(req, res, user.id);

    const payload: AuthActionResponse = {
      ok: true,
      user: toUserProfile(user),
      status: buildSystemStatus(db, req, true, user),
    };
    res.json(payload);
  });

  // ── WebAuthn / Biometric Passkey Authentication ─────────────────────────────

  interface PasskeyChallengeEntry {
    challenge: string;
    userId?: string;
    rpID: string;
    origin: string;
    expiresAt: number;
  }

  const passkeyChallenges = new Map<string, PasskeyChallengeEntry>();

  function pruneExpiredChallenges(): void {
    const now = Date.now();
    for (const [token, entry] of passkeyChallenges.entries()) {
      if (entry.expiresAt <= now) {
        passkeyChallenges.delete(token);
      }
    }
  }

  function resolveWebAuthnContext(req: Request): { rpID: string; origin: string } {
    const originHeader = req.get('origin')?.trim();
    if (originHeader) {
      try {
        const parsed = new URL(originHeader);
        return { rpID: parsed.hostname, origin: parsed.origin };
      } catch {
        // Fallback below
      }
    }
    const proto = isHttpsRequest(req) ? 'https' : req.protocol || 'http';
    const host = req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost';
    const fallbackOrigin = `${proto}://${host}`;
    try {
      const parsed = new URL(fallbackOrigin);
      return { rpID: parsed.hostname, origin: parsed.origin };
    } catch {
      return { rpID: 'localhost', origin: 'http://localhost' };
    }
  }

  function derivePasskeyLabel(req: Request, requestedLabel?: string): string {
    const trimmed = requestedLabel?.trim();
    if (trimmed) return trimmed.slice(0, 60);
    const ua = req.get('user-agent') || '';
    if (/iPhone/i.test(ua)) return 'iPhone (Face ID / Touch ID)';
    if (/iPad/i.test(ua)) return 'iPad (Face ID / Touch ID)';
    if (/Android/i.test(ua)) {
      return /SamsungBrowser/i.test(ua) ? 'Android Samsung Internet' : 'Android Chrome';
    }
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac (Touch ID)';
    if (/Windows/i.test(ua)) return 'Windows Hello';
    return 'Biometric Device';
  }

  function mapPasskeyRow(row: Record<string, unknown>): PasskeySummary {
    return {
      id: String(row.id),
      label: String(row.label || 'Biometric Device'),
      deviceType: row.device_type ? String(row.device_type) : null,
      backedUp: Boolean(row.backed_up),
      createdAt: String(row.created_at),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    };
  }

  router.get('/auth/passkeys', (req, res) => {
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to view biometric passkeys');
    }

    const rows = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT id, label, device_type, backed_up, created_at, last_used_at
           FROM passkeys
           WHERE user_id = ?
           ORDER BY datetime(created_at) DESC`,
        )
        .all(user.id) as Record<string, unknown>[],
    );

    const payload: PasskeyListResponse = {
      passkeys: rows.map(mapPasskeyRow),
    };
    res.json(payload);
  });

  router.post('/auth/passkey/register/options', async (req, res) => {
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to register a biometric passkey');
    }

    pruneExpiredChallenges();
    const { rpID, origin } = resolveWebAuthnContext(req);
    const existingRows = normalizeRows<{ credential_id: string; transports: string | null }>(
      db
        .prepare(`SELECT credential_id, transports FROM passkeys WHERE user_id = ?`)
        .all(user.id) as Record<string, unknown>[],
    );

    const options = await generateRegistrationOptions({
      rpName: 'Meridian',
      rpID,
      userID: new TextEncoder().encode(user.id),
      userName: user.username,
      userDisplayName: user.displayName || user.username,
      attestationType: 'none',
      excludeCredentials: existingRows.map((row) => ({
        id: row.credential_id,
        transports: parseTransports(row.transports),
      })),
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    const challengeToken = crypto.randomBytes(24).toString('base64url');
    passkeyChallenges.set(challengeToken, {
      challenge: options.challenge,
      userId: user.id,
      rpID,
      origin,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    const payload: PasskeyOptionsResponse = {
      options: options as unknown as Record<string, unknown>,
      challengeToken,
    };
    res.json(payload);
  });

  router.post('/auth/passkey/register/verify', async (req, res) => {
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to verify a biometric passkey');
    }

    const body = z
      .object({
        challengeToken: z.string().min(1),
        response: z.record(z.string(), z.unknown()),
        label: z.string().max(60).optional(),
      })
      .parse(req.body);

    const pending = passkeyChallenges.get(body.challengeToken);
    passkeyChallenges.delete(body.challengeToken);
    if (!pending || pending.expiresAt <= Date.now() || pending.userId !== user.id) {
      throw new HttpError(400, 'CHALLENGE_EXPIRED', 'Biometric registration session expired. Please try again.');
    }

    const verification = await verifyRegistrationResponse({
      response: body.response as unknown as RegistrationResponseJSON,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: pending.rpID,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new HttpError(400, 'VERIFICATION_FAILED', 'Biometric registration could not be verified');
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const passkeyId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const label = derivePasskeyLabel(req, body.label);
    const publicKeyBase64Url = Buffer.from(credential.publicKey).toString('base64url');
    const transportsJson = credential.transports ? JSON.stringify(credential.transports) : null;

    db.prepare(
      `INSERT INTO passkeys (
         id, user_id, credential_id, public_key, counter, transports,
         device_type, backed_up, label, rp_id, created_at, last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      passkeyId,
      user.id,
      credential.id,
      publicKeyBase64Url,
      credential.counter,
      transportsJson,
      credentialDeviceType ?? null,
      credentialBackedUp ? 1 : 0,
      label,
      pending.rpID,
      nowIso,
      nowIso,
    );

    trustDeviceUser(req, res, user.id);

    const payload: PasskeyRegisterVerifyResponse = {
      ok: true,
      passkey: {
        id: passkeyId,
        label,
        deviceType: credentialDeviceType ?? null,
        backedUp: Boolean(credentialBackedUp),
        createdAt: nowIso,
        lastUsedAt: nowIso,
      },
    };
    res.json(payload);
  });

  router.delete('/auth/passkeys/:id', (req, res) => {
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to remove a biometric passkey');
    }

    const info = db
      .prepare(`DELETE FROM passkeys WHERE id = ? AND user_id = ?`)
      .run(req.params.id, user.id);

    if (info.changes === 0) {
      throw new HttpError(404, 'NOT_FOUND', 'Biometric passkey not found');
    }

    res.json({ ok: true });
  });

  router.post('/auth/passkey/login/options', async (req, res) => {
    pruneExpiredChallenges();
    const trustedIds = getTrustedDeviceUserIds(req);
    if (trustedIds.length === 0) {
      throw new HttpError(
        403,
        'DEVICE_NOT_TRUSTED',
        'First sign-in on a new device requires your password.',
      );
    }

    const body = z
      .object({
        username: z.string().trim().max(60).optional(),
      })
      .parse(req.body ?? {});

    const { rpID, origin } = resolveWebAuthnContext(req);
    let allowCredentials:
      | Array<{ id: string; transports?: AuthenticatorTransport[] }>
      | undefined;

    if (body.username) {
      const targetUser = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`)
          .get(body.username) as Record<string, unknown> | undefined,
      );
      if (!targetUser || !trustedIds.includes(targetUser.id)) {
        throw new HttpError(
          403,
          'DEVICE_NOT_TRUSTED',
          'First sign-in on a new device requires your password.',
        );
      }
      const userKeys = normalizeRows<{ credential_id: string; transports: string | null }>(
        db
          .prepare(
            `SELECT credential_id, transports FROM passkeys WHERE user_id = ? AND (rp_id = ? OR rp_id IS NULL)`,
          )
          .all(targetUser.id, rpID) as Record<string, unknown>[],
      );
      if (userKeys.length === 0) {
        throw new HttpError(
          404,
          'NO_PASSKEY',
          'No Face ID or fingerprint passkey is registered for this profile on this domain yet. Sign in and enable it in Settings.',
        );
      }
      allowCredentials = userKeys.map((row) => ({
        id: row.credential_id,
        transports: parseTransports(row.transports),
      }));
    } else {
      const placeholders = trustedIds.map(() => '?').join(', ');
      const trustedKeys = normalizeRows<{ credential_id: string; transports: string | null }>(
        db
          .prepare(
            `SELECT credential_id, transports FROM passkeys WHERE user_id IN (${placeholders}) AND (rp_id = ? OR rp_id IS NULL)`,
          )
          .all(...trustedIds, rpID) as Record<string, unknown>[],
      );
      if (trustedKeys.length === 0) {
        throw new HttpError(
          404,
          'NO_PASSKEY',
          'No Face ID or fingerprint passkey is registered for this profile on this domain yet. Sign in and enable it in Settings.',
        );
      }
      allowCredentials = trustedKeys.map((row) => ({
        id: row.credential_id,
        transports: parseTransports(row.transports),
      }));
    }

    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
      allowCredentials,
    });

    const challengeToken = crypto.randomBytes(24).toString('base64url');
    passkeyChallenges.set(challengeToken, {
      challenge: options.challenge,
      rpID,
      origin,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    const payload: PasskeyOptionsResponse = {
      options: options as unknown as Record<string, unknown>,
      challengeToken,
    };
    res.json(payload);
  });

  router.post('/auth/passkey/login/verify', async (req, res) => {
    if (!authRateLimiter.check(req, res)) {
      return;
    }

    const body = z
      .object({
        challengeToken: z.string().min(1),
        response: z.record(z.string(), z.unknown()),
      })
      .parse(req.body);

    const pending = passkeyChallenges.get(body.challengeToken);
    passkeyChallenges.delete(body.challengeToken);
    if (!pending || pending.expiresAt <= Date.now()) {
      throw new HttpError(400, 'CHALLENGE_EXPIRED', 'Biometric sign-in session expired. Please try again.');
    }

    const authResp = body.response as unknown as AuthenticationResponseJSON;
    const passkeyRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM passkeys WHERE credential_id = ?`)
        .get(authResp.id) as Record<string, unknown> | undefined,
    );

    if (!passkeyRow) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(401, 'PASSKEY_NOT_FOUND', 'Recognized passkey is not linked to any Meridian profile');
    }

    if (!getTrustedDeviceUserIds(req).includes(String(passkeyRow.user_id))) {
      throw new HttpError(
        403,
        'DEVICE_NOT_TRUSTED',
        'First sign-in on a new device requires your password.',
      );
    }

    const userRow = normalizeRow<Record<string, unknown>>(
      db
        .prepare(`SELECT * FROM users WHERE id = ?`)
        .get(String(passkeyRow.user_id)) as Record<string, unknown> | undefined,
    );

    if (!userRow) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(401, 'USER_NOT_FOUND', 'Profile no longer exists');
    }

    const verification = await verifyAuthenticationResponse({
      response: authResp,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: pending.rpID,
      credential: {
        id: String(passkeyRow.credential_id),
        publicKey: new Uint8Array(Buffer.from(String(passkeyRow.public_key), 'base64url')),
        counter: Number(passkeyRow.counter ?? 0),
        transports: parseTransports(passkeyRow.transports),
      },
      requireUserVerification: false,
    });

    if (!verification.verified) {
      authRateLimiter.recordFailure(req);
      throw new HttpError(401, 'VERIFICATION_FAILED', 'Biometric verification failed');
    }

    db.prepare(
      `UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?`,
    ).run(
      verification.authenticationInfo.newCounter,
      new Date().toISOString(),
      String(passkeyRow.id),
    );

    const user: AuthenticatedUser = {
      id: String(userRow.id),
      username: String(userRow.username),
      displayName: String(userRow.display_name),
      recoveryPhone: userRow.recovery_phone ? String(userRow.recovery_phone) : null,
      recoveryEmail: userRow.recovery_email ? String(userRow.recovery_email) : null,
      dateOfBirth: userRow.date_of_birth ? String(userRow.date_of_birth) : null,
      isAdmin: Boolean(userRow.is_admin),
      activeWorkspace: userRow.active_workspace === 'demo' ? 'demo' : 'live',
      theme: userRow.theme === 'dark' ? 'dark' : 'light',
      privacyBlur: Boolean(userRow.privacy_blur),
      fxOverride:
        userRow.fx_override === null || userRow.fx_override === undefined
          ? null
          : Number(userRow.fx_override),
      createdAt: String(userRow.created_at),
    };

    authRateLimiter.reset(req);
    const token = createSessionToken({ scope: 'user-session', userId: user.id });
    setSessionCookie(req, res, token);

    const payload: AuthActionResponse = {
      ok: true,
      user: toUserProfile(user),
      status: buildSystemStatus(db, req, true, user),
    };
    res.json(payload);
  });

  router.get('/users', (req, res) => {
    const viewer = getAuthenticatedUser(req, db);
    const payload: UsersListResponse = {
      users: listUserProfiles(db, viewer),
    };
    res.json(payload);
  });

  router.patch('/users/me', (req, res) => {
    const user = getAuthenticatedUser(req, db);
    if (!user) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to update your profile');
    }

    const body = z
      .object({
        username: z.string().trim().min(1).max(40).optional(),
        displayName: z.string().trim().min(1).max(60).optional(),
        recoveryPhone: z.string().trim().max(40).nullable().optional(),
        recoveryEmail: z.string().trim().max(120).nullable().optional(),
        dateOfBirth: z
          .union([
            z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD'),
            z.literal(''),
            z.null(),
          ])
          .optional(),
        currentPassword: z.string().optional(),
        newPassword: z.string().max(128).optional(),
      })
      .parse(req.body);

    const nowIso = new Date().toISOString();
    const nextUsername =
      body.username !== undefined ? body.username.trim() : user.username;
    if (nextUsername.toLowerCase() !== user.username.toLowerCase()) {
      const conflict = db
        .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
        .get(nextUsername, user.id) as Record<string, unknown> | undefined;
      if (conflict) {
        throw new HttpError(409, 'USERNAME_TAKEN', `Username "${nextUsername}" is already taken`);
      }
    }

    const nextDisplayName =
      body.displayName !== undefined ? body.displayName.trim() : user.displayName;
    const nextRecoveryPhone =
      body.recoveryPhone !== undefined
        ? normalizeRecoveryPhone(body.recoveryPhone)
        : (user.recoveryPhone ?? null);
    const nextRecoveryEmail =
      body.recoveryEmail !== undefined
        ? normalizeRecoveryEmail(body.recoveryEmail)
        : (user.recoveryEmail ?? null);
    const nextDateOfBirth =
      body.dateOfBirth !== undefined
        ? body.dateOfBirth === null || body.dateOfBirth === ''
          ? null
          : body.dateOfBirth
        : (user.dateOfBirth ?? null);

    if (body.newPassword !== undefined) {
      const authMode = getAuthMode();
      const minPasswordLen = authMode === 'cloud' ? 6 : 4;
      if (body.newPassword.trim().length < minPasswordLen) {
        throw new HttpError(
          400,
          authMode === 'cloud' ? 'WEAK_PASSWORD' : 'VALIDATION_ERROR',
          `Password must be at least ${minPasswordLen} characters`,
        );
      }

      const row = normalizeRow<{ password_hash: string }>(
        db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(user.id) as
          | Record<string, unknown>
          | undefined,
      );
      if (
        !row ||
        (row.password_hash !== '' && (!body.currentPassword || !verifyPin(body.currentPassword, row.password_hash)))
      ) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Current password is required and must match');
      }

      const newHash = hashPin(body.newPassword);
      db.prepare(
        `UPDATE users SET username = ?, display_name = ?, recovery_phone = ?, recovery_email = ?, date_of_birth = ?, password_hash = ?, updated_at = ? WHERE id = ?`,
      ).run(nextUsername, nextDisplayName, nextRecoveryPhone, nextRecoveryEmail, nextDateOfBirth, newHash, nowIso, user.id);
    } else if (
      body.username !== undefined ||
      body.displayName !== undefined ||
      body.recoveryPhone !== undefined ||
      body.recoveryEmail !== undefined ||
      body.dateOfBirth !== undefined
    ) {
      db.prepare(
        `UPDATE users SET username = ?, display_name = ?, recovery_phone = ?, recovery_email = ?, date_of_birth = ?, updated_at = ? WHERE id = ?`,
      ).run(nextUsername, nextDisplayName, nextRecoveryPhone, nextRecoveryEmail, nextDateOfBirth, nowIso, user.id);
    }

    const updatedUser: AuthenticatedUser = {
      ...user,
      username: nextUsername,
      displayName: nextDisplayName,
      recoveryPhone: nextRecoveryPhone,
      recoveryEmail: nextRecoveryEmail,
      dateOfBirth: nextDateOfBirth,
    };
    const payload: AuthActionResponse = {
      ok: true,
      user: toUserProfile(updatedUser),
      status: buildSystemStatus(db, req, true, updatedUser),
    };
    res.json(payload);
  });

  router.delete('/users/:id', (req, res) => {
    const currentUser = getAuthenticatedUser(req, db);
    if (!currentUser) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to manage profiles');
    }

    const targetId = req.params.id;
    if (!currentUser.isAdmin && currentUser.id !== targetId) {
      throw new HttpError(403, 'FORBIDDEN', 'Only an admin or the profile owner can delete a profile');
    }

    const existing = normalizeRow<{ id: string; username?: string }>(
      db.prepare(`SELECT id, username FROM users WHERE id = ?`).get(targetId) as Record<string, unknown> | undefined,
    );
    if (!existing) {
      throw new HttpError(404, 'NOT_FOUND', 'User profile not found');
    }

    const targetWs = userLiveWorkspace(targetId);
    runInTransaction(db, () => {
      const scopedTables = [
        'investment_activities',
        'holdings',
        'transactions',
        'accounts',
        'connections',
        'portfolio_snapshots',
        'salary_profiles',
        'budget_category_limits',
        'budget_categories',
        'categorization_rules',
        'recurring_items',
        'savings_goals',
        'registered_rooms',
        'planning_scenarios',
        'stock_alerts',
        'stock_plans',
      ];
      for (const table of scopedTables) {
        db.prepare(`DELETE FROM ${table} WHERE workspace = ?`).run(targetWs);
      }
      const keysToDelete = [
        `snaptrade_user_${targetWs}`,
        `theme_mode_${targetId}`,
        `fhsa_eligible_${targetId}`,
        `stock_watchlist_${targetWs}`,
        `tx_saved_views_${targetWs}`,
        `budget_split:${targetWs}`,
        `post_retirement:${targetWs}`,
        `province:${targetWs}`,
        `contribution_room_${targetWs}`,
        `contribution_room_migrated_${targetWs}`,
        `auto_sync_enabled_${targetWs}`,
        `auto_sync_interval_hours_${targetWs}`,
        `auto_sync_last_run_at_${targetWs}`,
        `auto_sync_last_summary_${targetWs}`,
      ];
      db.prepare(
        `DELETE FROM app_settings WHERE key IN (${keysToDelete.map(() => '?').join(', ')})`,
      ).run(...keysToDelete);
      db.prepare(`DELETE FROM users WHERE id = ?`).run(targetId);
      db.prepare(
        `INSERT INTO audit_logs (id, actor_user_id, actor_username, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'user_deleted', 'user', ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        currentUser.id,
        currentUser.username,
        targetId,
        `Deleted profile @${existing.username ?? targetId}`,
        new Date().toISOString(),
      );
    });

    if (currentUser.id === targetId) {
      clearSessionCookie(req, res);
      res.json({ ok: true, status: buildSystemStatus(db, req, false, null) });
      return;
    }

    res.json({ ok: true, status: buildSystemStatus(db, req) });
  });

  router.post('/users/:id/reset-password', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(403, 'DEMO_RESTRICTED', 'Demo guests cannot reset passwords.');
    }
    const currentUser = getAuthenticatedUser(req, db);
    if (!currentUser) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to manage profiles');
    }
    if (!currentUser.isAdmin) {
      throw new HttpError(403, 'FORBIDDEN', 'Only an admin can reset another user password');
    }
    const targetId = req.params.id;
    const body = z
      .object({
        newPassword: z.string().min(4, 'Password must be at least 4 characters').max(128),
      })
      .parse(req.body);

    const target = normalizeRow<{ id: string; username: string }>(
      db
        .prepare(`SELECT id, username FROM users WHERE id = ?`)
        .get(targetId) as Record<string, unknown> | undefined,
    );
    if (!target) {
      throw new HttpError(404, 'NOT_FOUND', 'User profile not found');
    }

    const nowIso = new Date().toISOString();
    const newHash = hashPin(body.newPassword);
    runInTransaction(db, () => {
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
        newHash,
        nowIso,
        target.id,
      );
      db.prepare(
        `INSERT INTO audit_logs (id, actor_user_id, actor_username, action, target_type, target_id, detail, created_at)
         VALUES (?, ?, ?, 'admin_password_reset', 'user', ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        currentUser.id,
        currentUser.username,
        target.id,
        `Reset password for @${target.username}`,
        nowIso,
      );
    });

    res.json({ ok: true });
  });

  router.get('/audit-logs', (req, res) => {
    if (isDemoGuestSession(req)) {
      throw new HttpError(403, 'DEMO_RESTRICTED', 'Demo guests cannot view audit logs.');
    }
    const currentUser = getAuthenticatedUser(req, db);
    if (!currentUser) {
      throw new HttpError(401, 'PIN_LOCKED', 'You must be signed in to view audit logs');
    }
    if (!currentUser.isAdmin) {
      throw new HttpError(403, 'FORBIDDEN', 'Only an admin can view the audit trail');
    }
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;

    const logs: AuditLogEntry[] = normalizeRows<Record<string, unknown>>(
      db
        .prepare(
          `SELECT id, actor_user_id, actor_username, action, target_type, target_id, detail, created_at
           FROM audit_logs
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(limit) as Record<string, unknown>[],
    ).map((r) => ({
      id: String(r.id),
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorUsername: String(r.actor_username),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      detail: r.detail ? String(r.detail) : null,
      createdAt: String(r.created_at),
    }));

    const response: AuditLogsResponse = { logs };
    res.json(response);
  });

  router.post('/demo/reset', (req, res) => {
    resetDemoWorkspace(db);

    const accountsCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE workspace = 'demo'`).get() as { cnt: number }
    ).cnt;
    const txCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM transactions WHERE workspace = 'demo'`).get() as { cnt: number }
    ).cnt;
    const holdingsCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM holdings WHERE workspace = 'demo'`).get() as { cnt: number }
    ).cnt;

    const response: DemoResetResponse = {
      ok: true,
      status: buildSystemStatus(db, req),
      counts: {
        accounts: accountsCount,
        transactions: txCount,
        holdings: holdingsCount,
      },
    };
    res.json(response);
  });

  router.get('/backup/export', (req, res) => {
    const workspace = resolveWorkspace(db, req);
    const user = getAuthenticatedUser(req, db);
    const payload = exportWorkspaceBackup(db, workspace, user);
    res.json(payload);
  });

  router.post('/backup/import', (req, res) => {
    const body = z
      .object({
        payload: backupPayloadSchema,
        targetWorkspace: workspaceSchema.optional(),
        mode: z.enum(['replace', 'merge']).optional().default('replace'),
      })
      .parse(req.body);

    const user = getAuthenticatedUser(req, db);
    const targetWorkspace: Workspace =
      body.targetWorkspace === 'live' && user
        ? userLiveWorkspace(user.id)
        : (body.targetWorkspace ?? resolveWorkspace(db, req));
    const { payload, mode } = body;
    const crossWorkspace =
      toPublicWorkspace(targetWorkspace) !== toPublicWorkspace(payload.workspace);

    const counts = runInTransaction(db, () => {
      if (mode === 'replace') {
        const deleteOrder = [
          'transactions',
          'holdings',
          'investment_activities',
          'portfolio_snapshots',
          'recurring_items',
          'savings_goals',
          'budget_category_limits',
          'budget_categories',
          'categorization_rules',
          'salary_profiles',
          'registered_rooms',
          'planning_scenarios',
          'stock_alerts',
          'stock_plans',
          'accounts',
        ];
        for (const table of deleteOrder) {
          db.prepare(`DELETE FROM ${table} WHERE workspace = ?`).run(targetWorkspace);
        }
      }

      const accountIdMap = new Map<string, string>();

      for (const acc of payload.accounts) {
        let mappedId: string | null = null;
        if (acc.externalAccountId) {
          const existingByExt = normalizeRow<{ id: string }>(
            db
              .prepare(`SELECT id FROM accounts WHERE workspace = ? AND external_account_id = ?`)
              .get(targetWorkspace, acc.externalAccountId) as Record<string, unknown> | undefined,
          );
          if (existingByExt) {
            mappedId = existingByExt.id;
          }
        }
        if (!mappedId) {
          mappedId = pickSafeRowId(db, 'accounts', acc.id, targetWorkspace, crossWorkspace);
        }
        accountIdMap.set(acc.id, mappedId);

        const validConnection = acc.connectionId
          ? db
              .prepare(`SELECT 1 FROM connections WHERE id = ? AND workspace = ?`)
              .get(acc.connectionId, targetWorkspace)
          : undefined;

        db.prepare(
          `INSERT INTO accounts (
             id, workspace, connection_id, external_account_id, institution, name, mask,
             account_class, subtype, currency, balance, credit_limit, apr, minimum_payment,
             is_hidden, source, last_synced_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             connection_id = excluded.connection_id,
             external_account_id = excluded.external_account_id,
             institution = excluded.institution,
             name = excluded.name,
             mask = excluded.mask,
             account_class = excluded.account_class,
             subtype = excluded.subtype,
             currency = excluded.currency,
             balance = excluded.balance,
             credit_limit = excluded.credit_limit,
             apr = excluded.apr,
             minimum_payment = excluded.minimum_payment,
             is_hidden = excluded.is_hidden,
             source = excluded.source,
             last_synced_at = excluded.last_synced_at,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          validConnection ? acc.connectionId : null,
          acc.externalAccountId ?? null,
          acc.institution,
          acc.name,
          acc.mask ?? null,
          acc.accountClass,
          acc.subtype,
          acc.currency,
          acc.balance,
          acc.creditLimit ?? null,
          acc.apr ?? null,
          acc.minimumPayment ?? null,
          acc.isHidden ? 1 : 0,
          acc.source,
          acc.lastSyncedAt ?? null,
          acc.createdAt,
          acc.updatedAt,
        );
      }

      const resolveTargetAccountId = (rawId: string | null | undefined): string | null => {
        if (!rawId) {
          return null;
        }
        const mapped = accountIdMap.get(rawId);
        if (mapped) {
          return mapped;
        }
        const exists = db
          .prepare(`SELECT 1 FROM accounts WHERE id = ? AND workspace = ?`)
          .get(rawId, targetWorkspace);
        return exists ? rawId : null;
      };

      const txIdMap = new Map<string, string>();
      for (const tx of payload.transactions) {
        let mappedId: string | null = null;
        if (tx.externalTxId) {
          const existingByExt = normalizeRow<{ id: string }>(
            db
              .prepare(`SELECT id FROM transactions WHERE workspace = ? AND external_tx_id = ?`)
              .get(targetWorkspace, tx.externalTxId) as Record<string, unknown> | undefined,
          );
          if (existingByExt) {
            mappedId = existingByExt.id;
          }
        }
        if (!mappedId) {
          mappedId = pickSafeRowId(db, 'transactions', tx.id, targetWorkspace, crossWorkspace);
        }
        txIdMap.set(tx.id, mappedId);
      }

      let importedTransactions = 0;
      for (const tx of payload.transactions) {
        const targetAccId = resolveTargetAccountId(tx.accountId);
        if (!targetAccId) {
          continue;
        }
        const mappedId = txIdMap.get(tx.id)!;
        const mappedPairId = tx.transferPairId ? (txIdMap.get(tx.transferPairId) ?? null) : null;

        db.prepare(
          `INSERT INTO transactions (
             id, workspace, account_id, external_tx_id, date, description, merchant,
             amount, currency, amount_cad, category, bucket, audit_tag, is_transfer, transfer_pair_id,
             is_recurring, pending, notes, source, import_batch_id, created_at, updated_at,
             display_merchant, review_state, duplicate_dismissed
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             account_id = excluded.account_id,
             external_tx_id = excluded.external_tx_id,
             date = excluded.date,
             description = excluded.description,
             merchant = excluded.merchant,
             amount = excluded.amount,
             currency = excluded.currency,
             amount_cad = excluded.amount_cad,
             category = excluded.category,
             bucket = excluded.bucket,
             audit_tag = excluded.audit_tag,
             is_transfer = excluded.is_transfer,
             transfer_pair_id = excluded.transfer_pair_id,
             is_recurring = excluded.is_recurring,
             pending = excluded.pending,
             notes = excluded.notes,
             source = excluded.source,
             import_batch_id = excluded.import_batch_id,
             display_merchant = excluded.display_merchant,
             review_state = excluded.review_state,
             duplicate_dismissed = excluded.duplicate_dismissed,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          targetAccId,
          tx.externalTxId ?? null,
          tx.date,
          tx.description,
          tx.merchant,
          tx.amount,
          tx.currency,
          tx.amountCad,
          tx.category,
          tx.bucket,
          tx.auditTag ?? null,
          tx.isTransfer ? 1 : 0,
          mappedPairId,
          tx.isRecurring ? 1 : 0,
          tx.pending ? 1 : 0,
          tx.notes ?? null,
          tx.source,
          tx.importBatchId ?? null,
          tx.createdAt,
          tx.updatedAt,
          tx.displayMerchant !== undefined ? tx.displayMerchant : null,
          tx.reviewState !== undefined ? tx.reviewState : null,
          tx.duplicateDismissed ? 1 : 0,
        );
        importedTransactions += 1;
      }
      backfillReviewColumns(db);

      let importedHoldings = 0;
      for (const h of payload.holdings) {
        const targetAccId = resolveTargetAccountId(h.accountId);
        if (!targetAccId) {
          continue;
        }
        const mappedId = pickSafeRowId(db, 'holdings', h.id, targetWorkspace, crossWorkspace);
        db.prepare(
          `INSERT INTO holdings (
             id, workspace, account_id, symbol, name, quantity, avg_cost, currency,
             asset_class, sector, geography, target_weight, annual_dividend_per_share,
             source, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             account_id = excluded.account_id,
             symbol = excluded.symbol,
             name = excluded.name,
             quantity = excluded.quantity,
             avg_cost = excluded.avg_cost,
             currency = excluded.currency,
             asset_class = excluded.asset_class,
             sector = excluded.sector,
             geography = excluded.geography,
             target_weight = excluded.target_weight,
             annual_dividend_per_share = excluded.annual_dividend_per_share,
             source = excluded.source,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          targetAccId,
          h.symbol,
          h.name,
          h.quantity,
          h.avgCost,
          h.currency,
          h.assetClass,
          h.sector,
          h.geography,
          h.targetWeight,
          h.annualDividendPerShare,
          h.source,
          h.createdAt,
          h.updatedAt,
        );
        importedHoldings += 1;
      }

      let importedActivities = 0;
      for (const act of payload.investmentActivities) {
        const targetAccId = resolveTargetAccountId(act.accountId);
        if (!targetAccId) {
          continue;
        }
        let mappedId: string | null = null;
        if (act.externalActivityId) {
          const existing = normalizeRow<{ id: string }>(
            db
              .prepare(
                `SELECT id FROM investment_activities WHERE workspace = ? AND external_activity_id = ?`,
              )
              .get(targetWorkspace, act.externalActivityId) as Record<string, unknown> | undefined,
          );
          if (existing) {
            mappedId = existing.id;
          }
        }
        if (!mappedId) {
          mappedId = pickSafeRowId(db, 'investment_activities', act.id, targetWorkspace, crossWorkspace);
        }

        db.prepare(
          `INSERT INTO investment_activities (
             id, workspace, account_id, date, type, symbol, description, quantity, price,
             amount, currency, fees, external_activity_id, source, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             account_id = excluded.account_id,
             date = excluded.date,
             type = excluded.type,
             symbol = excluded.symbol,
             description = excluded.description,
             quantity = excluded.quantity,
             price = excluded.price,
             amount = excluded.amount,
             currency = excluded.currency,
             fees = excluded.fees,
             external_activity_id = excluded.external_activity_id,
             source = excluded.source`,
        ).run(
          mappedId,
          targetWorkspace,
          targetAccId,
          act.date,
          act.type,
          act.symbol ?? null,
          act.description,
          act.quantity ?? null,
          act.price ?? null,
          act.amount,
          act.currency,
          act.fees,
          act.externalActivityId ?? null,
          act.source,
          act.createdAt,
        );
        importedActivities += 1;
      }

      for (const snap of payload.portfolioSnapshots) {
        const mappedId = pickSafeRowId(
          db,
          'portfolio_snapshots',
          snap.id,
          targetWorkspace,
          crossWorkspace,
        );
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
          mappedId,
          targetWorkspace,
          snap.date,
          snap.totalValueCad,
          snap.contributionsCad,
          snap.cashCad,
          snap.fxRate,
        );
      }

      let importedSalary = 0;
      for (const sp of payload.salaryProfiles) {
        const mappedId = pickSafeRowId(db, 'salary_profiles', sp.id, targetWorkspace, crossWorkspace);
        db.prepare(
          `INSERT INTO salary_profiles (
             id, workspace, name, pay_frequency, gross_per_pay, net_per_pay,
             deductions_json, employer_match_per_pay, province, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             pay_frequency = excluded.pay_frequency,
             gross_per_pay = excluded.gross_per_pay,
             net_per_pay = excluded.net_per_pay,
             deductions_json = excluded.deductions_json,
             employer_match_per_pay = excluded.employer_match_per_pay,
             province = excluded.province,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          sp.name,
          sp.payFrequency,
          sp.grossPerPay,
          sp.netPerPay,
          JSON.stringify(sp.deductions),
          sp.employerMatchPerPay,
          sp.province,
          sp.updatedAt,
        );
        importedSalary += 1;
      }

      const categoryIdMap = new Map<string, string>();
      let importedCategories = 0;
      for (const cat of payload.budgetCategories) {
        const mappedId = pickSafeRowId(
          db,
          'budget_categories',
          cat.id,
          targetWorkspace,
          crossWorkspace,
        );
        db.prepare(
          `INSERT INTO budget_categories (
             id, workspace, name, bucket, parent_id, monthly_limit, color, sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace, name) DO UPDATE SET
             bucket = excluded.bucket,
             monthly_limit = excluded.monthly_limit,
             color = excluded.color,
             sort_order = excluded.sort_order,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          cat.name,
          cat.bucket,
          cat.monthlyLimit,
          cat.color,
          cat.sortOrder,
          cat.createdAt,
          cat.updatedAt,
        );
        const actualRow = normalizeRow<{ id: string }>(
          db
            .prepare(`SELECT id FROM budget_categories WHERE workspace = ? AND name = ?`)
            .get(targetWorkspace, cat.name) as Record<string, unknown> | undefined,
        );
        categoryIdMap.set(cat.id, actualRow?.id ?? mappedId);
        importedCategories += 1;
      }

      for (const cat of payload.budgetCategories) {
        if (!cat.parentId) continue;
        const selfId = categoryIdMap.get(cat.id);
        const mappedParentId = categoryIdMap.get(cat.parentId);
        if (selfId && mappedParentId && selfId !== mappedParentId) {
          db.prepare(
            `UPDATE budget_categories SET parent_id = ? WHERE id = ? AND workspace = ?`,
          ).run(mappedParentId, selfId, targetWorkspace);
        }
      }

      for (const lim of payload.budgetCategoryLimits ?? []) {
        let targetCatId = categoryIdMap.get(lim.categoryId);
        if (!targetCatId) {
          const existingCat = normalizeRow<{ id: string }>(
            db
              .prepare(`SELECT id FROM budget_categories WHERE id = ? AND workspace = ?`)
              .get(lim.categoryId, targetWorkspace) as Record<string, unknown> | undefined,
          );
          targetCatId = existingCat?.id;
        }
        if (!targetCatId) continue;
        db.prepare(
          `INSERT INTO budget_category_limits (workspace, category_id, month, monthly_limit, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(workspace, category_id, month) DO UPDATE SET
             monthly_limit = excluded.monthly_limit,
             updated_at = excluded.updated_at`,
        ).run(targetWorkspace, targetCatId, lim.month, lim.monthlyLimit, lim.updatedAt);
      }

      let importedRules = 0;
      for (const rule of payload.categorizationRules) {
        const mappedId = pickSafeRowId(
          db,
          'categorization_rules',
          rule.id,
          targetWorkspace,
          crossWorkspace,
        );
        db.prepare(
          `INSERT INTO categorization_rules (
             id, workspace, pattern, match_type, category, bucket, merchant_override,
             is_transfer, priority, enabled, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             pattern = excluded.pattern,
             match_type = excluded.match_type,
             category = excluded.category,
             bucket = excluded.bucket,
             merchant_override = excluded.merchant_override,
             is_transfer = excluded.is_transfer,
             priority = excluded.priority,
             enabled = excluded.enabled`,
        ).run(
          mappedId,
          targetWorkspace,
          rule.pattern,
          rule.matchType,
          rule.category,
          rule.bucket,
          rule.merchantOverride ?? null,
          rule.isTransfer ? 1 : 0,
          rule.priority,
          rule.enabled ? 1 : 0,
          rule.createdAt,
        );
        importedRules += 1;
      }

      let importedRecurring = 0;
      for (const rec of payload.recurringItems) {
        const mappedId = pickSafeRowId(db, 'recurring_items', rec.id, targetWorkspace, crossWorkspace);
        const mappedAccId = resolveTargetAccountId(rec.accountId);
        db.prepare(
          `INSERT INTO recurring_items (
             id, workspace, name, merchant, amount, is_income, cadence, category, bucket,
             next_due_date, last_seen_date, account_id, active, auto_detected, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             merchant = excluded.merchant,
             amount = excluded.amount,
             is_income = excluded.is_income,
             cadence = excluded.cadence,
             category = excluded.category,
             bucket = excluded.bucket,
             next_due_date = excluded.next_due_date,
             last_seen_date = excluded.last_seen_date,
             account_id = excluded.account_id,
             active = excluded.active,
             auto_detected = excluded.auto_detected,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          rec.name,
          rec.merchant,
          rec.amount,
          rec.isIncome ? 1 : 0,
          rec.cadence,
          rec.category,
          rec.bucket,
          rec.nextDueDate,
          rec.lastSeenDate ?? null,
          mappedAccId,
          rec.active ? 1 : 0,
          rec.autoDetected ? 1 : 0,
          rec.createdAt,
          rec.updatedAt,
        );
        importedRecurring += 1;
      }

      let importedGoals = 0;
      for (const goal of payload.savingsGoals) {
        const mappedId = pickSafeRowId(db, 'savings_goals', goal.id, targetWorkspace, crossWorkspace);
        const mappedAccId = resolveTargetAccountId(goal.linkedAccountId);
        db.prepare(
          `INSERT INTO savings_goals (
             id, workspace, name, target_amount, current_amount, monthly_contribution,
             target_date, linked_account_id, auto_sync_balance, priority, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             target_amount = excluded.target_amount,
             current_amount = excluded.current_amount,
             monthly_contribution = excluded.monthly_contribution,
             target_date = excluded.target_date,
             linked_account_id = excluded.linked_account_id,
             auto_sync_balance = excluded.auto_sync_balance,
             priority = excluded.priority,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          goal.name,
          goal.targetAmount,
          goal.currentAmount,
          goal.monthlyContribution,
          goal.targetDate ?? null,
          mappedAccId,
          goal.autoSyncBalance ? 1 : 0,
          goal.priority,
          goal.createdAt,
          goal.updatedAt,
        );
        importedGoals += 1;
      }

      let importedRooms = 0;
      for (const room of payload.registeredRooms) {
        const mappedId = pickSafeRowId(
          db,
          'registered_rooms',
          room.id,
          targetWorkspace,
          crossWorkspace,
        );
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
          mappedId,
          targetWorkspace,
          room.taxYear,
          room.accountType,
          room.annualLimit,
          room.carryForwardRoom,
          room.ytdContributions,
          room.ytdWithdrawals,
          room.ytdMode ?? 'auto',
          room.notes ?? null,
          room.updatedAt,
        );
        importedRooms += 1;
      }

      let importedScenarios = 0;
      for (const scen of payload.planningScenarios) {
        const mappedId = pickSafeRowId(
          db,
          'planning_scenarios',
          scen.id,
          targetWorkspace,
          crossWorkspace,
        );
        db.prepare(
          `INSERT INTO planning_scenarios (
             id, workspace, name, description, monthly_income, monthly_expenses,
             monthly_contribution, current_net_worth, current_invested, current_debt,
             debt_apr, monthly_debt_payment, expected_return_pct, inflation_pct,
             horizon_years, extra_monthly_savings, extra_debt_payment,
             tfsa_annual_contribution, rrsp_annual_contribution, fhsa_annual_contribution,
             safe_withdrawal_rate_pct, annual_retirement_spending,
             retirement_age, current_age, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             monthly_income = excluded.monthly_income,
             monthly_expenses = excluded.monthly_expenses,
             monthly_contribution = excluded.monthly_contribution,
             current_net_worth = excluded.current_net_worth,
             current_invested = excluded.current_invested,
             current_debt = excluded.current_debt,
             debt_apr = excluded.debt_apr,
             monthly_debt_payment = excluded.monthly_debt_payment,
             expected_return_pct = excluded.expected_return_pct,
             inflation_pct = excluded.inflation_pct,
             horizon_years = excluded.horizon_years,
             extra_monthly_savings = excluded.extra_monthly_savings,
             extra_debt_payment = excluded.extra_debt_payment,
             tfsa_annual_contribution = excluded.tfsa_annual_contribution,
             rrsp_annual_contribution = excluded.rrsp_annual_contribution,
             fhsa_annual_contribution = excluded.fhsa_annual_contribution,
             safe_withdrawal_rate_pct = excluded.safe_withdrawal_rate_pct,
             annual_retirement_spending = excluded.annual_retirement_spending,
             retirement_age = excluded.retirement_age,
             current_age = excluded.current_age,
             updated_at = excluded.updated_at`,
        ).run(
          mappedId,
          targetWorkspace,
          scen.name,
          scen.description,
          scen.monthlyIncome,
          scen.monthlyExpenses,
          scen.monthlyContribution,
          scen.currentNetWorth,
          scen.currentInvested,
          scen.currentDebt,
          scen.debtApr,
          scen.monthlyDebtPayment,
          scen.expectedReturnPct,
          scen.inflationPct,
          scen.horizonYears,
          scen.extraMonthlySavings,
          scen.extraDebtPayment,
          scen.tfsaAnnualContribution,
          scen.rrspAnnualContribution,
          scen.fhsaAnnualContribution,
          scen.safeWithdrawalRatePct ?? 4,
          scen.annualRetirementSpending ?? null,
          scen.retirementAge ?? null,
          scen.currentAge ?? null,
          scen.createdAt,
          scen.updatedAt,
        );
        importedScenarios += 1;
      }

      let importedStockPlans = 0;
      for (const plan of payload.stockPlans ?? []) {
        const symbol = plan.symbol.trim().toUpperCase();
        if (!symbol) continue;
        db.prepare(
          `INSERT INTO stock_plans (workspace, symbol, target_buy, target_sell, thesis, tags, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace, symbol) DO UPDATE SET
             target_buy = excluded.target_buy,
             target_sell = excluded.target_sell,
             thesis = excluded.thesis,
             tags = excluded.tags,
             updated_at = excluded.updated_at`,
        ).run(
          targetWorkspace,
          symbol,
          plan.targetBuy ?? null,
          plan.targetSell ?? null,
          plan.thesis,
          JSON.stringify(plan.tags ?? []),
          plan.updatedAt,
        );
        importedStockPlans += 1;
      }

      let importedStockAlerts = 0;
      for (const alert of payload.stockAlerts ?? []) {
        const symbol = alert.symbol.trim().toUpperCase();
        if (!symbol) continue;
        const mappedId = pickSafeRowId(db, 'stock_alerts', alert.id, targetWorkspace, crossWorkspace);
        db.prepare(
          `INSERT INTO stock_alerts (
             id, workspace, symbol, kind, threshold, triggered_at, triggered_detail, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             symbol = excluded.symbol,
             kind = excluded.kind,
             threshold = excluded.threshold,
             triggered_at = excluded.triggered_at,
             triggered_detail = excluded.triggered_detail`,
        ).run(
          mappedId,
          targetWorkspace,
          symbol,
          alert.kind,
          alert.threshold,
          alert.triggeredAt ?? null,
          alert.triggeredDetail ?? null,
          alert.createdAt,
        );
        importedStockAlerts += 1;
      }

      if (payload.postRetirementConfig !== undefined) {
        if (payload.postRetirementConfig === null) {
          if (mode === 'replace') {
            db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(
              `post_retirement:${targetWorkspace}`,
            );
          }
        } else {
          upsertSetting(
            db,
            `post_retirement:${targetWorkspace}`,
            JSON.stringify(payload.postRetirementConfig),
          );
        }
      }

      if (payload.stockWatchlist !== undefined && payload.stockWatchlist !== null) {
        upsertSetting(
          db,
          `stock_watchlist_${targetWorkspace}`,
          JSON.stringify(payload.stockWatchlist),
        );
      }

      if (Array.isArray(payload.savedTransactionViews)) {
        upsertSetting(
          db,
          `tx_saved_views_${targetWorkspace}`,
          JSON.stringify(payload.savedTransactionViews),
        );
      }

      if (mode === 'replace' && payload.preferences) {
        const nowIso = new Date().toISOString();
        if (targetWorkspace !== 'demo') {
          if (user && targetWorkspace === userLiveWorkspace(user.id)) {
            const nextDbTheme: 'light' | 'dark' =
              payload.preferences.theme === 'dark' ? 'dark' : 'light';
            db.prepare(
              `UPDATE users
               SET theme = ?, privacy_blur = ?, fx_override = ?, province = COALESCE(?, province), updated_at = ?
               WHERE id = ?`,
            ).run(
              nextDbTheme,
              payload.preferences.privacyBlur ? 1 : 0,
              payload.preferences.fxOverride,
              payload.preferences.province ?? null,
              nowIso,
              user.id,
            );
            upsertSetting(db, `theme_mode_${user.id}`, payload.preferences.theme);
            if (payload.preferences.fhsaEligible !== undefined) {
              upsertSetting(
                db,
                `fhsa_eligible_${user.id}`,
                payload.preferences.fhsaEligible ? '1' : '0',
              );
              db.prepare(
                `UPDATE accounts SET is_hidden = ?, updated_at = ?
                 WHERE workspace = ? AND (subtype = 'fhsa' OR LOWER(name) LIKE '%fhsa%')`,
              ).run(payload.preferences.fhsaEligible ? 0 : 1, nowIso, targetWorkspace);
            }
          } else if (!user && targetWorkspace === 'live') {
            upsertSetting(db, 'theme', payload.preferences.theme);
            upsertSetting(db, 'privacy_blur', payload.preferences.privacyBlur ? '1' : '0');
            upsertSetting(
              db,
              'fx_override',
              payload.preferences.fxOverride === null
                ? 'null'
                : String(payload.preferences.fxOverride),
            );
            if (payload.preferences.fhsaEligible !== undefined) {
              upsertSetting(
                db,
                'fhsa_eligible',
                payload.preferences.fhsaEligible ? '1' : '0',
              );
              db.prepare(
                `UPDATE accounts SET is_hidden = ?, updated_at = ?
                 WHERE workspace = ? AND (subtype = 'fhsa' OR LOWER(name) LIKE '%fhsa%')`,
              ).run(payload.preferences.fhsaEligible ? 0 : 1, nowIso, targetWorkspace);
            }
          }
        }

        if (payload.preferences.province) {
          upsertSetting(db, `province:${targetWorkspace}`, payload.preferences.province);
        }
        if (payload.preferences.budgetSplit) {
          upsertSetting(
            db,
            `budget_split:${targetWorkspace}`,
            JSON.stringify(resolveBudgetSplit(payload.preferences.budgetSplit)),
          );
        }
      }

      return {
        accounts: payload.accounts.length,
        transactions: importedTransactions,
        holdings: importedHoldings,
        categories: importedCategories,
        rules: importedRules,
        recurring: importedRecurring,
        goals: importedGoals,
        scenarios: importedScenarios,
        rooms: importedRooms,
        activities: importedActivities,
        salary: importedSalary,
        stockPlans: importedStockPlans,
        stockAlerts: importedStockAlerts,
      };
    });

    const response: BackupImportResponse = {
      ok: true,
      workspace: toPublicWorkspace(targetWorkspace),
      imported: counts,
    };
    res.json(response);
  });

  router.get('/backup/sqlite', (req, res) => {
    if (hasUsers(db)) {
      const user = getAuthenticatedUser(req, db);
      if (!user?.isAdmin) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Only administrators can download the raw SQLite database backup',
        );
      }
    }

    if (isInMemoryDatabase(db)) {
      throw new HttpError(
        400,
        'SQLITE_BACKUP_UNAVAILABLE',
        'Raw SQLite export is not available when running with an :memory: database',
      );
    }

    const dbPath = getDatabasePath(db);
    if (!dbPath || !fs.existsSync(dbPath)) {
      throw new HttpError(404, 'DB_FILE_NOT_FOUND', 'SQLite database file not found');
    }

    const tempFile = path.join(
      os.tmpdir(),
      `meridian-backup-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.sqlite`,
    );

    let fileToStream = dbPath;
    let shouldCleanupTemp = false;

    try {
      const escaped = tempFile.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      fileToStream = tempFile;
      shouldCleanupTemp = true;
    } catch {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Ignore checkpoint error if DB is read-only or single-file
      }
    }

    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', 'attachment; filename="meridian-backup.sqlite"');

    const stream = fs.createReadStream(fileToStream);
    const cleanup = (): void => {
      if (shouldCleanupTemp) {
        fs.unlink(tempFile, () => {
          // Ignore unlink error
        });
      }
    };
    res.on('finish', cleanup);
    res.on('close', cleanup);
    stream.on('error', (err) => {
      cleanup();
      if (!res.headersSent) {
        res.status(500).json({ error: 'BACKUP_STREAM_ERROR', message: err.message });
      }
    });
    stream.pipe(res);
  });

  router.get('/backup/drive-status', (_req, res) => {
    const status: DriveBackupStatusResponse = getDriveBackupStatus();
    res.json(status);
  });

  router.post('/backup/drive-now', (_req, res) => {
    const result: DriveBackupRunResponse = runDriveBackupNow(db);
    res.json(result);
  });

  router.get('/advisor/settings', (req, res) => {
    const user = getAuthenticatedUser(req, db);
    res.json(getAdvisorAiSettings(db, user?.id));
  });

  router.patch('/advisor/settings', (req, res) => {
    const user = getAuthenticatedUser(req, db);
    const body = z
      .object({
        enabled: z.boolean().optional(),
        apiKey: z.string().trim().max(256).nullable().optional(),
      })
      .parse(req.body);
    if (body.apiKey !== undefined) {
      setAdvisorGeminiApiKey(db, user?.id, body.apiKey);
    }
    if (body.enabled !== undefined) {
      setAdvisorAiEnabled(db, user?.id, body.enabled);
    }
    res.json(getAdvisorAiSettings(db, user?.id));
  });

  router.post('/advisor', async (req, res) => {
    const user = getAuthenticatedUser(req, db);
    const workspace = resolveWorkspace(db, req);
    const body = z
      .object({
        question: z.string().trim().min(1).max(600),
        scope: z.enum(['personal', 'household']).optional(),
        history: z
          .array(
            z.object({
              role: z.enum(['user', 'assistant']),
              content: z.string().trim().min(1).max(4000),
            }),
          )
          .max(20)
          .optional(),
      })
      .parse(req.body);

    res.json(await analyzeFinancialQuestion(db, user, workspace, body.question, body.history));
  });

  return router;
}
