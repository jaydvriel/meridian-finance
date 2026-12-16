import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import { decryptSecret, encryptSecret, isVaultKeyPresent } from '../security/vault.js';
import { getEffectiveFxRate } from './marketDataService.js';
import { cleanMerchantName } from '@shared/analytics/merchantCleaner';
import type {
  ConnectionSyncResponse,
  CredentialsStatusResponse,
  PlaidExchangeRequest,
  PlaidLinkTokenRequest,
  PlaidLinkTokenResponse,
  SaveCredentialsRequest,
} from '@shared/types/api';
import type {
  AccountClass,
  AccountSubtype,
  CategorizationRule,
  ConnectionItem,
  ConnectionStatus,
  Currency,
  TransactionBucket,
  Workspace,
} from '@shared/types/finance';

export class ConnectorError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ConnectorError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StoredApiCredentials {
  plaidClientId?: string;
  plaidSecret?: string;
  plaidEnv?: 'sandbox' | 'development' | 'production';
  snaptradeClientId?: string;
  snaptradeConsumerKey?: string;
}

interface StoredPlaidConnectionSecret {
  accessToken?: string;
  access_token?: string;
  itemId?: string;
  item_id?: string;
}

interface ConnectionRow {
  id: string;
  workspace: Workspace;
  provider: 'plaid' | 'snaptrade';
  institution_name: string;
  institution_id: string | null;
  status: ConnectionStatus;
  encrypted_credentials: string;
  cursor: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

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

interface PlaidApiErrorBody {
  error_type?: string;
  error_code?: string;
  error_message?: string;
  display_message?: string | null;
}

interface PlaidAccountPayload {
  account_id: string;
  name: string;
  official_name?: string | null;
  mask?: string | null;
  type: string;
  subtype?: string | null;
  balances?: {
    available?: number | null;
    current?: number | null;
    limit?: number | null;
    iso_currency_code?: string | null;
    unofficial_currency_code?: string | null;
  };
}

interface PlaidTransactionPayload {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code?: string | null;
  unofficial_currency_code?: string | null;
  date: string;
  authorized_date?: string | null;
  name: string;
  merchant_name?: string | null;
  pending?: boolean;
  personal_finance_category?: {
    primary?: string;
    detailed?: string;
  } | null;
  category?: string[] | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function maskClientId(id: string | undefined): string | null {
  if (!id || id.trim() === '') return null;
  const trimmed = id.trim();
  if (trimmed.length <= 4) {
    return '••••';
  }
  if (trimmed.length <= 8) {
    return `•••${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

function normalizePlaidEnv(env: string | undefined): 'sandbox' | 'development' | 'production' {
  if (env === 'development' || env === 'production' || env === 'sandbox') {
    return env;
  }
  return 'sandbox';
}

function getPlaidBaseUrl(env: 'sandbox' | 'development' | 'production'): string {
  switch (env) {
    case 'production':
      return 'https://production.plaid.com';
    case 'development':
      return 'https://development.plaid.com';
    case 'sandbox':
    default:
      return 'https://sandbox.plaid.com';
  }
}

export function readStoredDbCredentials(db: DatabaseSync): StoredApiCredentials {
  const row = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'api_credentials_encrypted'`).get() as
      | Record<string, unknown>
      | undefined,
  );
  if (!row?.value) {
    return {};
  }
  try {
    return decryptSecret<StoredApiCredentials>(row.value) ?? {};
  } catch {
    return {};
  }
}

export function getStoredApiCredentials(db: DatabaseSync): StoredApiCredentials {
  const stored = readStoredDbCredentials(db);
  return {
    plaidClientId: stored.plaidClientId || process.env.PLAID_CLIENT_ID || undefined,
    plaidSecret: stored.plaidSecret || process.env.PLAID_SECRET || undefined,
    plaidEnv: normalizePlaidEnv(stored.plaidEnv ?? process.env.PLAID_ENV),
    snaptradeClientId: stored.snaptradeClientId || process.env.SNAPTRADE_CLIENT_ID || undefined,
    snaptradeConsumerKey: stored.snaptradeConsumerKey || process.env.SNAPTRADE_CONSUMER_KEY || undefined,
  };
}

export function getCredentialsStatus(db: DatabaseSync): CredentialsStatusResponse {
  const creds = getStoredApiCredentials(db);
  return {
    plaidConfigured: Boolean(creds.plaidClientId && creds.plaidSecret),
    plaidEnv: normalizePlaidEnv(creds.plaidEnv),
    plaidClientIdMasked: maskClientId(creds.plaidClientId),
    snaptradeConfigured: Boolean(creds.snaptradeClientId && creds.snaptradeConsumerKey),
    snaptradeClientIdMasked: maskClientId(creds.snaptradeClientId),
    vaultKeyPresent: isVaultKeyPresent(),
  };
}

export function saveApiCredentials(
  db: DatabaseSync,
  req: SaveCredentialsRequest,
): CredentialsStatusResponse {
  const current = readStoredDbCredentials(db);
  const next: StoredApiCredentials = { ...current };

  if (req.plaidClientId !== undefined) {
    const trimmed = req.plaidClientId.trim();
    if (trimmed === '') delete next.plaidClientId;
    else next.plaidClientId = trimmed;
  }
  if (req.plaidSecret !== undefined) {
    const trimmed = req.plaidSecret.trim();
    if (trimmed === '') delete next.plaidSecret;
    else next.plaidSecret = trimmed;
  }
  if (req.plaidEnv !== undefined) {
    next.plaidEnv = normalizePlaidEnv(req.plaidEnv);
  }
  if (req.snaptradeClientId !== undefined) {
    const trimmed = req.snaptradeClientId.trim();
    if (trimmed === '') delete next.snaptradeClientId;
    else next.snaptradeClientId = trimmed;
  }
  if (req.snaptradeConsumerKey !== undefined) {
    const trimmed = req.snaptradeConsumerKey.trim();
    if (trimmed === '') delete next.snaptradeConsumerKey;
    else next.snaptradeConsumerKey = trimmed;
  }

  const encrypted = encryptSecret(next as Record<string, unknown>);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ('api_credentials_encrypted', ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(encrypted, now);

  return getCredentialsStatus(db);
}

function getPlaidCredentialsOrThrow(db: DatabaseSync): {
  clientId: string;
  secret: string;
  env: 'sandbox' | 'development' | 'production';
  baseUrl: string;
} {
  const creds = getStoredApiCredentials(db);
  if (!creds.plaidClientId || !creds.plaidSecret) {
    throw new ConnectorError(
      400,
      'PLAID_NOT_CONFIGURED',
      'Plaid API credentials are not configured. Add Plaid Client ID and Secret first.',
    );
  }
  const env = normalizePlaidEnv(creds.plaidEnv);
  return {
    clientId: creds.plaidClientId,
    secret: creds.plaidSecret,
    env,
    baseUrl: getPlaidBaseUrl(env),
  };
}

class PlaidApiRequestError extends Error {
  status: number;
  errorCode: string;
  errorType: string;

  constructor(status: number, errorCode: string, errorType: string, message: string) {
    super(message);
    this.name = 'PlaidApiRequestError';
    this.status = status;
    this.errorCode = errorCode;
    this.errorType = errorType;
  }
}

async function callPlaid<T>(
  baseUrl: string,
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error_message: text };
      }
    }

    if (!response.ok) {
      const errBody = parsed as PlaidApiErrorBody;
      throw new PlaidApiRequestError(
        response.status,
        errBody.error_code || 'PLAID_API_ERROR',
        errBody.error_type || 'API_ERROR',
        errBody.display_message || errBody.error_message || `Plaid API HTTP ${response.status}`,
      );
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof PlaidApiRequestError) {
      throw err;
    }
    throw new PlaidApiRequestError(
      502,
      'PLAID_NETWORK_ERROR',
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Network error calling Plaid',
    );
  } finally {
    clearTimeout(timer);
  }
}

export function resolveFxOverrideForWorkspace(
  db: DatabaseSync,
  workspace: string,
  explicitOverride?: number | null,
): number | null {
  if (explicitOverride !== undefined) {
    return explicitOverride;
  }
  if (workspace.startsWith('u:') && workspace.endsWith(':live')) {
    const userId = workspace.slice(2, -5);
    if (userId) {
      const row = normalizeRow<{ fx_override: number | null }>(
        db.prepare(`SELECT fx_override FROM users WHERE id = ?`).get(userId) as
          | Record<string, unknown>
          | undefined,
      );
      if (row && row.fx_override !== null && row.fx_override !== undefined) {
        const parsed = Number(row.fx_override);
        if (Number.isFinite(parsed) && parsed > 0) {
          return parsed;
        }
      }
    }
  }
  return null;
}

export function countPendingReviewForAccounts(
  db: DatabaseSync,
  workspace: Workspace,
  accountIds?: readonly string[],
): number {
  if (accountIds && accountIds.length > 0) {
    const placeholders = accountIds.map(() => '?').join(', ');
    const row = normalizeRow<{ c: number }>(
      db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM transactions
           WHERE workspace = ?
             AND account_id IN (${placeholders})
             AND review_state = 'pending'
             AND is_transfer = 0
             AND bucket != 'transfer'`,
        )
        .get(workspace, ...accountIds) as Record<string, unknown> | undefined,
    );
    return Number(row?.c ?? 0);
  }
  const row = normalizeRow<{ c: number }>(
    db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM transactions
         WHERE workspace = ?
           AND review_state = 'pending'
           AND is_transfer = 0
           AND bucket != 'transfer'`,
      )
      .get(workspace) as Record<string, unknown> | undefined,
  );
  return Number(row?.c ?? 0);
}

function mapConnectionRow(db: DatabaseSync, row: ConnectionRow): ConnectionItem {
  const accountRows = normalizeRows<{ id: string }>(
    db
      .prepare(
        `SELECT id FROM accounts WHERE workspace = ? AND connection_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(row.workspace, row.id) as Record<string, unknown>[],
  );
  const accountIds = accountRows.map((a) => a.id);
  return {
    id: row.id,
    workspace: row.workspace,
    provider: row.provider,
    institutionName: row.institution_name,
    institutionId: row.institution_id,
    status: row.status,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    accountCount: accountIds.length,
    accountIds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function decryptPlaidAccessToken(encryptedCredentials: string): { accessToken: string; itemId?: string } {
  const decrypted = decryptSecret<StoredPlaidConnectionSecret | string>(encryptedCredentials);
  if (typeof decrypted === 'string') {
    return { accessToken: decrypted };
  }
  const accessToken = decrypted.accessToken ?? decrypted.access_token;
  if (!accessToken) {
    throw new ConnectorError(500, 'INVALID_CREDENTIALS', 'Stored Plaid access token is missing.');
  }
  return {
    accessToken,
    itemId: decrypted.itemId ?? decrypted.item_id,
  };
}

export async function createLinkToken(
  db: DatabaseSync,
  req: PlaidLinkTokenRequest & { workspace: Workspace },
): Promise<PlaidLinkTokenResponse> {
  const { clientId, secret, baseUrl } = getPlaidCredentialsOrThrow(db);

  const basePayload: Record<string, unknown> = {
    client_id: clientId,
    secret,
    user: {
      client_user_id: `meridian-${req.workspace}`,
    },
    client_name: 'Meridian',
    language: 'en',
    country_codes: ['CA', 'US'],
  };

  if (req.mode === 'update') {
    if (!req.connectionId) {
      throw new ConnectorError(
        400,
        'CONNECTION_ID_REQUIRED',
        'connectionId is required when creating a Plaid update-mode link token.',
      );
    }

    const conn = normalizeRow<ConnectionRow>(
      db
        .prepare(
          `SELECT * FROM connections WHERE id = ? AND workspace = ? AND provider = 'plaid'`,
        )
        .get(req.connectionId, req.workspace) as Record<string, unknown> | undefined,
    );
    if (!conn) {
      throw new ConnectorError(404, 'CONNECTION_NOT_FOUND', 'Plaid connection not found.');
    }

    const { accessToken } = decryptPlaidAccessToken(conn.encrypted_credentials);
    // CRITICAL: Never pass `products` in Update Mode so reconnecting 2FA never consumes a slot of the 10-Item lifetime cap.
    basePayload.access_token = accessToken;
  } else {
    basePayload.products = ['transactions'];
  }

  let data: { link_token: string; expiration: string };
  try {
    data = await callPlaid<{ link_token: string; expiration: string }>(
      baseUrl,
      '/link/token/create',
      basePayload,
    );
  } catch (err) {
    if (err instanceof PlaidApiRequestError) {
      throw new ConnectorError(
        err.status >= 400 && err.status < 500 ? 400 : 502,
        err.errorCode,
        err.message,
      );
    }
    throw err;
  }

  return {
    linkToken: data.link_token,
    expiration: data.expiration,
    mode: req.mode,
  };
}

export async function exchangePublicToken(
  db: DatabaseSync,
  req: PlaidExchangeRequest & { workspace: Workspace; fxOverride?: number | null },
): Promise<ConnectionSyncResponse> {
  if (!req.publicToken || req.publicToken.trim() === '') {
    throw new ConnectorError(400, 'MISSING_PUBLIC_TOKEN', 'publicToken is required.');
  }

  const { clientId, secret, baseUrl } = getPlaidCredentialsOrThrow(db);

  // Guard against duplicate items for the same institution_id BEFORE consuming/storing another Item
  if (req.institutionId && req.institutionId.trim() !== '') {
    const existing = normalizeRow<ConnectionRow>(
      db
        .prepare(
          `SELECT * FROM connections WHERE workspace = ? AND provider = 'plaid' AND institution_id = ? AND status != 'disconnected'`,
        )
        .get(req.workspace, req.institutionId.trim()) as Record<string, unknown> | undefined,
    );
    if (existing) {
      throw new ConnectorError(
        409,
        'DUPLICATE_INSTITUTION',
        `A Plaid connection for ${existing.institution_name} (${req.institutionId}) already exists. Use Update Mode to reconnect.`,
      );
    }
  }

  let exchanged: { access_token: string; item_id: string };
  try {
    exchanged = await callPlaid<{ access_token: string; item_id: string }>(
      baseUrl,
      '/item/public_token/exchange',
      {
        client_id: clientId,
        secret,
        public_token: req.publicToken.trim(),
      },
    );
  } catch (err) {
    if (err instanceof PlaidApiRequestError) {
      throw new ConnectorError(
        err.status >= 400 && err.status < 500 ? 400 : 502,
        err.errorCode,
        err.message,
      );
    }
    throw err;
  }

  // Also prevent duplicate Item IDs in the same workspace
  const existingPlaidConns = normalizeRows<ConnectionRow>(
    db
      .prepare(`SELECT * FROM connections WHERE workspace = ? AND provider = 'plaid'`)
      .all(req.workspace) as Record<string, unknown>[],
  );
  for (const conn of existingPlaidConns) {
    try {
      const creds = decryptPlaidAccessToken(conn.encrypted_credentials);
      if (creds.itemId && creds.itemId === exchanged.item_id) {
        throw new ConnectorError(
          409,
          'DUPLICATE_PLAID_ITEM',
          `Plaid item ${exchanged.item_id} is already connected.`,
        );
      }
    } catch (e) {
      if (e instanceof ConnectorError && e.statusCode === 409) {
        throw e;
      }
    }
  }

  const now = new Date().toISOString();
  const connectionId = `conn-plaid-${crypto.randomUUID()}`;
  const encrypted = encryptSecret({
    accessToken: exchanged.access_token,
    itemId: exchanged.item_id,
  });

  db.prepare(`
    INSERT INTO connections
      (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, cursor, last_sync_at, last_error, created_at, updated_at)
    VALUES (?, ?, 'plaid', ?, ?, 'connected', ?, NULL, NULL, NULL, ?, ?)
  `).run(
    connectionId,
    req.workspace,
    req.institutionName?.trim() || 'National Bank of Canada',
    req.institutionId?.trim() || null,
    encrypted,
    now,
    now,
  );

  return syncPlaidConnection(db, connectionId, { fxOverride: req.fxOverride });
}

function mapPlaidAccountType(
  type: string,
  subtype: string | null | undefined,
  name: string,
): { accountClass: AccountClass; subtype: AccountSubtype } {
  const t = type.toLowerCase();
  const s = (subtype || '').toLowerCase();
  const n = name.toLowerCase();

  if (t === 'depository') {
    if (s.includes('sav') || s.includes('hisa') || n.includes('savings') || n.includes('épargne')) {
      return { accountClass: 'banking', subtype: 'savings' };
    }
    return { accountClass: 'banking', subtype: 'chequing' };
  }

  if (t === 'credit') {
    if (s.includes('line') || s === 'loc') {
      return { accountClass: 'credit', subtype: 'loc' };
    }
    return { accountClass: 'credit', subtype: 'credit_card' };
  }

  if (t === 'loan') {
    if (s.includes('mortgage')) {
      return { accountClass: 'liability', subtype: 'mortgage' };
    }
    if (s.includes('line') || s === 'loc') {
      return { accountClass: 'liability', subtype: 'loc' };
    }
    return { accountClass: 'liability', subtype: 'loan' };
  }

  if (t === 'investment') {
    if (s.includes('tfsa') || n.includes('tfsa') || n.includes('celi')) {
      return { accountClass: 'investment', subtype: 'tfsa' };
    }
    if (s.includes('rrsp') || n.includes('rrsp') || n.includes('reer')) {
      return { accountClass: 'investment', subtype: 'rrsp' };
    }
    if (s.includes('fhsa') || n.includes('fhsa') || n.includes('celiapp')) {
      return { accountClass: 'investment', subtype: 'fhsa' };
    }
    if (s.includes('resp') || n.includes('resp') || n.includes('reee')) {
      return { accountClass: 'investment', subtype: 'resp' };
    }
    return { accountClass: 'investment', subtype: 'non_reg' };
  }

  return { accountClass: 'asset', subtype: 'other' };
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

function matchRule(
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

function mapPlaidCategoryFallback(
  tx: PlaidTransactionPayload,
  meridianAmount: number,
): { category: string; bucket: TransactionBucket; isTransfer: boolean } {
  const primary = (tx.personal_finance_category?.primary || tx.category?.[0] || '').toUpperCase();
  const descUpper = `${tx.name} ${tx.merchant_name || ''}`.toUpperCase();

  if (
    primary.includes('TRANSFER') ||
    primary.includes('LOAN_PAYMENTS') ||
    /VIREMENT|TRANSFER|PAIEMENT MASTERCARD|CREDIT CARD PAYMENT|NBDB/.test(descUpper)
  ) {
    if (primary.includes('LOAN_PAYMENTS') && !descUpper.includes('MASTERCARD')) {
      return { category: 'Debt Payment', bucket: 'needs', isTransfer: false };
    }
    const detailed = (tx.personal_finance_category?.detailed || '').toUpperCase();
    if (
      detailed.includes('SAVINGS') ||
      /SAVING|EPARGNE|ÉPARGNE|TFSA|CELI|RRSP|REER|FHSA|CELIAPP/.test(descUpper)
    ) {
      return { category: 'Savings & Investing', bucket: 'savings', isTransfer: true };
    }
    return { category: 'Transfer', bucket: 'transfer', isTransfer: true };
  }

  if (primary.includes('INCOME') || meridianAmount > 0) {
    return { category: primary.includes('INCOME') ? 'Payroll' : 'Income', bucket: 'income', isTransfer: false };
  }

  if (primary.includes('FOOD_AND_DRINK')) {
    const detailed = (tx.personal_finance_category?.detailed || '').toUpperCase();
    if (detailed.includes('GROCER')) {
      return { category: 'Groceries', bucket: 'needs', isTransfer: false };
    }
    return { category: 'Dining & Coffee', bucket: 'wants', isTransfer: false };
  }
  if (primary.includes('RENT_AND_UTILITIES')) {
    const detailed = (tx.personal_finance_category?.detailed || '').toUpperCase();
    if (detailed.includes('RENT')) {
      return { category: 'Housing & Rent', bucket: 'needs', isTransfer: false };
    }
    return { category: 'Utilities', bucket: 'needs', isTransfer: false };
  }
  if (primary.includes('TRANSPORTATION')) {
    return { category: 'Transit', bucket: 'needs', isTransfer: false };
  }
  if (primary.includes('MEDICAL')) {
    return { category: 'Healthcare', bucket: 'needs', isTransfer: false };
  }
  if (primary.includes('ENTERTAINMENT')) {
    return { category: 'Entertainment', bucket: 'wants', isTransfer: false };
  }
  if (primary.includes('GENERAL_MERCHANDISE')) {
    return { category: 'Shopping', bucket: 'wants', isTransfer: false };
  }

  return { category: 'Uncategorized', bucket: 'wants', isTransfer: false };
}

function linkTransferPairsForWorkspace(db: DatabaseSync, workspace: Workspace): void {
  const candidates = normalizeRows<{
    id: string;
    account_id: string;
    date: string;
    amount_cad: number;
    is_transfer: number;
    transfer_pair_id: string | null;
  }>(
    db
      .prepare(
        `SELECT id, account_id, date, amount_cad, is_transfer, transfer_pair_id
         FROM transactions
         WHERE workspace = ? AND transfer_pair_id IS NULL
         ORDER BY date ASC`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  const paired = new Set<string>();
  const updateStmt = db.prepare(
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

      if (Math.abs(Math.abs(a.amount_cad) - Math.abs(b.amount_cad)) <= 0.02 && (a.is_transfer === 1 || b.is_transfer === 1)) {
        paired.add(a.id);
        paired.add(b.id);
        updateStmt.run(b.id, now, a.id);
        updateStmt.run(a.id, now, b.id);
        break;
      }
    }
  }
}

export async function syncPlaidConnection(
  db: DatabaseSync,
  connectionId: string,
  opts?: { fxOverride?: number | null },
): Promise<ConnectionSyncResponse> {
  const conn = normalizeRow<ConnectionRow>(
    db.prepare(`SELECT * FROM connections WHERE id = ? AND provider = 'plaid'`).get(connectionId) as
      | Record<string, unknown>
      | undefined,
  );
  if (!conn) {
    throw new ConnectorError(404, 'CONNECTION_NOT_FOUND', 'Plaid connection not found.');
  }

  const { clientId, secret, baseUrl } = getPlaidCredentialsOrThrow(db);
  const { accessToken } = decryptPlaidAccessToken(conn.encrypted_credentials);
  const now = new Date().toISOString();

  const markNeedsReauth = (message: string): ConnectionSyncResponse => {
    db.prepare(
      `UPDATE connections SET status = 'needs_reauth', last_error = ?, updated_at = ? WHERE id = ?`,
    ).run(message, now, conn.id);
    const updated = normalizeRow<ConnectionRow>(
      db.prepare(`SELECT * FROM connections WHERE id = ?`).get(conn.id) as Record<string, unknown>,
    )!;
    const connection = mapConnectionRow(db, updated);
    return {
      connection,
      accountsSynced: 0,
      transactionsSynced: 0,
      holdingsSynced: 0,
      activitiesSynced: 0,
      syncedAccountIds: [],
      pendingReviewCount: countPendingReviewForAccounts(db, conn.workspace, connection.accountIds),
      dateRange: null,
    };
  };

  let accountsResp: { accounts: PlaidAccountPayload[] };
  try {
    accountsResp = await callPlaid<{ accounts: PlaidAccountPayload[] }>(baseUrl, '/accounts/get', {
      client_id: clientId,
      secret,
      access_token: accessToken,
    });
  } catch (err) {
    if (err instanceof PlaidApiRequestError && err.errorCode === 'ITEM_LOGIN_REQUIRED') {
      return markNeedsReauth(err.message);
    }
    const msg = err instanceof Error ? err.message : 'Failed to fetch Plaid accounts';
    db.prepare(
      `UPDATE connections SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
    ).run(msg, now, conn.id);
    throw new ConnectorError(502, 'PLAID_SYNC_FAILED', msg);
  }

  // Paginated /transactions/sync loop
  const initialCursor = conn.cursor || undefined;
  let cursor = initialCursor;
  let txPendingNote: string | null = null;
  const addedTxs: PlaidTransactionPayload[] = [];
  const modifiedTxs: PlaidTransactionPayload[] = [];
  const removedTxIds: string[] = [];

  try {
    let hasMore = true;
    let pages = 0;
    while (hasMore && pages < 50) {
      pages += 1;
      const syncBody: Record<string, unknown> = {
        client_id: clientId,
        secret,
        access_token: accessToken,
        count: 500,
      };
      if (cursor) {
        syncBody.cursor = cursor;
      }

      const page = await callPlaid<{
        added?: PlaidTransactionPayload[];
        modified?: PlaidTransactionPayload[];
        removed?: Array<{ transaction_id: string }>;
        next_cursor: string;
        has_more: boolean;
      }>(baseUrl, '/transactions/sync', syncBody);

      if (page.added) addedTxs.push(...page.added);
      if (page.modified) modifiedTxs.push(...page.modified);
      if (page.removed) {
        for (const r of page.removed) {
          if (r.transaction_id) removedTxIds.push(r.transaction_id);
        }
      }

      hasMore = Boolean(page.has_more) && page.next_cursor !== cursor;
      cursor = page.next_cursor;
    }
  } catch (err) {
    if (err instanceof PlaidApiRequestError && err.errorCode === 'ITEM_LOGIN_REQUIRED') {
      return markNeedsReauth(err.message);
    }
    if (
      err instanceof PlaidApiRequestError &&
      (err.errorCode === 'PRODUCT_NOT_READY' ||
        err.errorCode === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION')
    ) {
      addedTxs.length = 0;
      modifiedTxs.length = 0;
      removedTxIds.length = 0;
      cursor = initialCursor;
      txPendingNote =
        'Accounts & balances synced. Bank transactions are still preparing — click Sync Now again in ~30 seconds.';
    } else {
      const msg = err instanceof Error ? err.message : 'Failed to sync Plaid transactions';
      db.prepare(
        `UPDATE connections SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
      ).run(msg, now, conn.id);
      throw new ConnectorError(502, 'PLAID_SYNC_FAILED', msg);
    }
  }

  const effectiveFxOverride = resolveFxOverrideForWorkspace(db, conn.workspace, opts?.fxOverride);
  const fxRate = getEffectiveFxRate(db, effectiveFxOverride).rate;
  const rules = loadEnabledRules(db, conn.workspace);
  let accountsSynced = 0;
  let transactionsSynced = 0;
  const syncedAccountIdSet = new Set<string>();
  let minTxDate: string | null = null;
  let maxTxDate: string | null = null;

  runInTransaction(db, () => {
    const extToInternalAccount = new Map<string, { id: string; currency: Currency }>();

    for (const acct of accountsResp.accounts ?? []) {
      const { accountClass, subtype } = mapPlaidAccountType(acct.type, acct.subtype, acct.name);
      const currency: Currency =
        (acct.balances?.iso_currency_code ?? acct.balances?.unofficial_currency_code ?? 'CAD').toUpperCase() ===
        'USD'
          ? 'USD'
          : 'CAD';
      const rawCurrent = Number(acct.balances?.current ?? acct.balances?.available ?? 0);
      const balance =
        accountClass === 'credit' || accountClass === 'liability'
          ? round2(rawCurrent > 0 ? -rawCurrent : rawCurrent)
          : round2(rawCurrent);
      const creditLimit =
        acct.balances?.limit !== null && acct.balances?.limit !== undefined
          ? round2(Number(acct.balances.limit))
          : null;

      const existingAcc = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM accounts WHERE workspace = ? AND external_account_id = ?`)
          .get(conn.workspace, acct.account_id) as Record<string, unknown> | undefined,
      );

      let internalId: string;
      if (existingAcc) {
        internalId = existingAcc.id;
        db.prepare(`
          UPDATE accounts
          SET connection_id = ?, institution = ?, name = ?, mask = ?, account_class = ?, subtype = ?, currency = ?, balance = ?, credit_limit = ?, source = 'plaid', last_synced_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          conn.id,
          conn.institution_name,
          acct.official_name || acct.name,
          acct.mask ?? null,
          accountClass,
          subtype,
          currency,
          balance,
          creditLimit,
          now,
          now,
          internalId,
        );
      } else {
        internalId = `acc-plaid-${crypto.randomUUID()}`;
        db.prepare(`
          INSERT INTO accounts
            (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, credit_limit, apr, minimum_payment, is_hidden, source, last_synced_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 'plaid', ?, ?, ?)
        `).run(
          internalId,
          conn.workspace,
          conn.id,
          acct.account_id,
          conn.institution_name,
          acct.official_name || acct.name,
          acct.mask ?? null,
          accountClass,
          subtype,
          currency,
          balance,
          creditLimit,
          now,
          now,
          now,
        );
      }

      extToInternalAccount.set(acct.account_id, { id: internalId, currency });
      syncedAccountIdSet.add(internalId);
      accountsSynced += 1;
    }

    const upsertTx = (tx: PlaidTransactionPayload): void => {
      let acctInfo = extToInternalAccount.get(tx.account_id);
      if (!acctInfo) {
        const dbAcc = normalizeRow<{ id: string; currency: Currency }>(
          db
            .prepare(`SELECT id, currency FROM accounts WHERE workspace = ? AND external_account_id = ?`)
            .get(conn.workspace, tx.account_id) as Record<string, unknown> | undefined,
        );
        if (!dbAcc) return;
        acctInfo = dbAcc;
      }
      syncedAccountIdSet.add(acctInfo.id);

      const currency: Currency =
        (tx.iso_currency_code ?? tx.unofficial_currency_code ?? acctInfo.currency).toUpperCase() ===
        'USD'
          ? 'USD'
          : 'CAD';
      // Plaid positive = outflow; Meridian negative = outflow
      const amount = round2(-Number(tx.amount));
      const amountCad = currency === 'USD' ? round2(amount * fxRate) : amount;

      const description = tx.name?.trim() || tx.merchant_name?.trim() || 'Transaction';
      let merchant = tx.merchant_name?.trim() || description;

      const matched = matchRule(rules, description, merchant);
      let category: string;
      let bucket: TransactionBucket;
      let isTransfer: boolean;

      if (matched) {
        category = matched.category;
        bucket = matched.bucket;
        isTransfer = matched.isTransfer || matched.bucket === 'transfer';
        if (matched.merchantOverride) {
          merchant = matched.merchantOverride;
        }
      } else {
        const fallback = mapPlaidCategoryFallback(tx, amount);
        category = fallback.category;
        bucket = fallback.bucket;
        isTransfer = fallback.isTransfer;
      }

      const displayMerchant = matched?.merchantOverride || cleanMerchantName(merchant);
      const reviewState =
        !isTransfer && (category === 'Uncategorized' || (!matched && category === 'Shopping'))
          ? 'pending'
          : 'done';

      const existingTx = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM transactions WHERE workspace = ? AND external_tx_id = ?`)
          .get(conn.workspace, tx.transaction_id) as Record<string, unknown> | undefined,
      );

      if (existingTx) {
        db.prepare(`
          UPDATE transactions
          SET account_id = ?, date = ?, description = ?, merchant = ?, amount = ?, currency = ?, amount_cad = ?, category = ?, bucket = ?, is_transfer = ?, pending = ?, source = 'plaid', updated_at = ?,
              display_merchant = ?
          WHERE id = ?
        `).run(
          acctInfo.id,
          tx.date,
          description,
          merchant,
          amount,
          currency,
          amountCad,
          category,
          bucket,
          isTransfer ? 1 : 0,
          tx.pending ? 1 : 0,
          now,
          displayMerchant,
          existingTx.id,
        );
      } else {
        db.prepare(`
          INSERT INTO transactions
            (id, workspace, account_id, external_tx_id, date, description, merchant, amount, currency, amount_cad, category, bucket, is_transfer, transfer_pair_id, is_recurring, pending, notes, source, import_batch_id, created_at, updated_at, display_merchant, review_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, NULL, 'plaid', NULL, ?, ?, ?, ?)
        `).run(
          `tx-plaid-${crypto.randomUUID()}`,
          conn.workspace,
          acctInfo.id,
          tx.transaction_id,
          tx.date,
          description,
          merchant,
          amount,
          currency,
          amountCad,
          category,
          bucket,
          isTransfer ? 1 : 0,
          tx.pending ? 1 : 0,
          now,
          now,
          displayMerchant,
          reviewState,
        );
      }

      if (tx.date) {
        if (!minTxDate || tx.date < minTxDate) minTxDate = tx.date;
        if (!maxTxDate || tx.date > maxTxDate) maxTxDate = tx.date;
      }
      transactionsSynced += 1;
    };

    for (const tx of addedTxs) upsertTx(tx);
    for (const tx of modifiedTxs) upsertTx(tx);

    if (removedTxIds.length > 0) {
      const delStmt = db.prepare(
        `DELETE FROM transactions WHERE workspace = ? AND external_tx_id = ?`,
      );
      for (const txId of removedTxIds) {
        delStmt.run(conn.workspace, txId);
      }
    }

    linkTransferPairsForWorkspace(db, conn.workspace);

    db.prepare(`
      UPDATE connections
      SET status = 'connected', cursor = ?, last_sync_at = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(cursor ?? conn.cursor ?? null, now, txPendingNote, now, conn.id);
  });

  const refreshed = normalizeRow<ConnectionRow>(
    db.prepare(`SELECT * FROM connections WHERE id = ?`).get(conn.id) as Record<string, unknown>,
  )!;

  const syncedAccountIds = Array.from(syncedAccountIdSet);
  const pendingReviewCount = countPendingReviewForAccounts(db, conn.workspace, syncedAccountIds);

  return {
    connection: mapConnectionRow(db, refreshed),
    accountsSynced,
    transactionsSynced,
    holdingsSynced: 0,
    activitiesSynced: 0,
    syncedAccountIds,
    pendingReviewCount,
    dateRange: minTxDate && maxTxDate ? { from: minTxDate, to: maxTxDate } : null,
  };
}
