import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import { decryptSecret, encryptSecret } from '../security/vault.js';
import { ConnectorError, getStoredApiCredentials } from './plaidService.js';
import type {
  ConnectionSyncResponse,
  SnapTradePortalUrlRequest,
  SnapTradePortalUrlResponse,
} from '@shared/types/api';
import type {
  AccountSubtype,
  ConnectionItem,
  ConnectionStatus,
  Currency,
  HoldingAssetClass,
  HoldingGeography,
  InvestmentActivityType,
  Workspace,
} from '@shared/types/finance';

const SNAPTRADE_BASE_URL = 'https://api.snaptrade.com';

interface StoredSnapTradeUser {
  userId: string;
  userSecret: string;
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

interface SnapTradeAccountPayload {
  id: string;
  brokerage_authorization?: string;
  institution_name?: string;
  name?: string | null;
  number?: string | null;
  meta?: {
    type?: string;
    status?: string;
    institution_name?: string;
    [key: string]: unknown;
  } | null;
  balance?: {
    total?: { amount?: number | null; currency?: string | null } | null;
    cash?: { amount?: number | null; currency?: string | null } | null;
  } | null;
}

interface SnapTradeBalancePayload {
  currency?: { code?: string | null } | string | null;
  cash?: number | null;
  buying_power?: number | null;
}

interface SnapTradeSymbolObject {
  id?: string;
  symbol?: string | SnapTradeSymbolObject;
  raw_symbol?: string;
  description?: string | null;
  currency?: { code?: string | null } | string | null;
  type?: { code?: string | null; description?: string | null } | string | null;
  exchange?: { code?: string | null; suffix?: string | null } | null;
}

interface SnapTradePositionPayload {
  symbol: string | SnapTradeSymbolObject;
  units?: number | null;
  price?: number | null;
  open_pnl?: number | null;
  average_purchase_price?: number | null;
  currency?: { code?: string | null } | string | null;
}

interface SnapTradeActivityPayload {
  id?: string;
  account?: { id?: string; name?: string } | null;
  account_id?: string;
  type?: string;
  trade_date?: string | null;
  settlement_date?: string | null;
  date?: string | null;
  symbol?: string | SnapTradeSymbolObject | null;
  description?: string | null;
  units?: number | null;
  quantity?: number | null;
  price?: number | null;
  amount?: number | null;
  fee?: number | null;
  fees?: number | null;
  currency?: { code?: string | null } | string | null;
}

export type SnapTradeQueryInput =
  | string
  | URLSearchParams
  | Record<string, string | number | boolean | undefined | null>;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${parts.join(',')}}`;
}

export function buildSnapTradeQueryString(query: SnapTradeQueryInput): string {
  if (typeof query === 'string') {
    return query.startsWith('?') ? query.slice(1) : query;
  }
  if (query instanceof URLSearchParams) {
    return query.toString();
  }
  const params = new URLSearchParams();
  for (const key of Object.keys(query)) {
    const val = query[key];
    if (val !== undefined && val !== null) {
      params.set(key, String(val));
    }
  }
  return params.toString();
}

/**
 * SnapTrade API v1 HMAC-SHA256 signature helper.
 * Signs `{ content, path, query }` serialized with canonical sorted keys using `encodeURI(consumerKey)`.
 */
export function signSnapTradeRequest(
  consumerKey: string,
  path: string,
  query: SnapTradeQueryInput,
  body?: unknown,
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const queryString = buildSnapTradeQueryString(query);
  const isEmptyPlainObject =
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body as Record<string, unknown>).length === 0;
  const content = body === undefined || body === null || isEmptyPlainObject ? null : body;

  const sigObject = {
    content,
    path: normalizedPath,
    query: queryString,
  };
  const payload = canonicalJsonStringify(sigObject);

  return crypto
    .createHmac('sha256', encodeURI(consumerKey))
    .update(payload, 'utf8')
    .digest('base64');
}

function getSnapTradeCredentialsOrThrow(db: DatabaseSync): {
  clientId: string;
  consumerKey: string;
} {
  const creds = getStoredApiCredentials(db);
  if (!creds.snaptradeClientId || !creds.snaptradeConsumerKey) {
    throw new ConnectorError(
      400,
      'SNAPTRADE_NOT_CONFIGURED',
      'SnapTrade API credentials are not configured. Add SnapTrade Client ID and Consumer Key first.',
    );
  }
  return {
    clientId: creds.snaptradeClientId,
    consumerKey: creds.snaptradeConsumerKey,
  };
}

function snaptradeUserSettingKey(workspace: Workspace): string {
  return `snaptrade_user_${workspace}`;
}

export function getStoredSnapTradeUser(
  db: DatabaseSync,
  workspace: Workspace,
): StoredSnapTradeUser | null {
  const row = normalizeRow<{ value: string }>(
    db
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(snaptradeUserSettingKey(workspace)) as Record<string, unknown> | undefined,
  );
  if (!row?.value) return null;
  try {
    const parsed = decryptSecret<StoredSnapTradeUser>(row.value);
    if (parsed?.userId && parsed?.userSecret) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveSnapTradeUser(
  db: DatabaseSync,
  workspace: Workspace,
  user: StoredSnapTradeUser,
): void {
  const encrypted = encryptSecret(user as unknown as Record<string, unknown>);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(snaptradeUserSettingKey(workspace), encrypted, now);
}

class SnapTradeHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SnapTradeHttpError';
    this.status = status;
  }
}

async function callSnapTrade<T>(
  method: 'GET' | 'POST',
  apiPath: string,
  clientId: string,
  consumerKey: string,
  extraQuery: Record<string, string | number | undefined> = {},
  body?: Record<string, unknown>,
): Promise<T> {
  const timestamp = Math.round(Date.now() / 1000);
  const queryObj: Record<string, string | number | undefined> = {
    clientId,
    timestamp,
    ...extraQuery,
  };
  const queryString = buildSnapTradeQueryString(queryObj);
  const signature = signSnapTradeRequest(consumerKey, apiPath, queryString, body);

  const url = `${SNAPTRADE_BASE_URL}${apiPath}?${queryString}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        Signature: signature,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });

    const text = await response.text();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { detail: text };
      }
    }

    if (!response.ok) {
      const errObj = parsed as { detail?: string; message?: string };
      throw new SnapTradeHttpError(
        response.status,
        errObj.detail || errObj.message || `SnapTrade API HTTP ${response.status}`,
      );
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof SnapTradeHttpError) throw err;
    throw new SnapTradeHttpError(
      502,
      err instanceof Error ? err.message : 'Network error calling SnapTrade',
    );
  } finally {
    clearTimeout(timer);
  }
}

async function ensureSnapTradeUser(
  db: DatabaseSync,
  workspace: Workspace,
  clientId: string,
  consumerKey: string,
): Promise<StoredSnapTradeUser> {
  const existing = getStoredSnapTradeUser(db, workspace);
  if (existing) {
    return existing;
  }

  const userId = `meridian-${workspace}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    const registered = await callSnapTrade<{ userId?: string; userSecret?: string }>(
      'POST',
      '/api/v1/snapTrade/registerUser',
      clientId,
      consumerKey,
      {},
      { userId },
    );
    if (!registered.userSecret) {
      throw new ConnectorError(
        502,
        'SNAPTRADE_REGISTER_FAILED',
        'SnapTrade did not return a userSecret.',
      );
    }
    const user: StoredSnapTradeUser = {
      userId: registered.userId || userId,
      userSecret: registered.userSecret,
    };
    saveSnapTradeUser(db, workspace, user);
    return user;
  } catch (err) {
    if (err instanceof ConnectorError) throw err;
    throw new ConnectorError(
      502,
      'SNAPTRADE_REGISTER_FAILED',
      err instanceof Error ? err.message : 'Failed to register SnapTrade user',
    );
  }
}

export async function createSnapTradePortalUrl(
  db: DatabaseSync,
  workspace: Workspace,
  req: SnapTradePortalUrlRequest,
): Promise<SnapTradePortalUrlResponse> {
  const { clientId, consumerKey } = getSnapTradeCredentialsOrThrow(db);
  const user = await ensureSnapTradeUser(db, workspace, clientId, consumerKey);

  const brokerInput = req.broker?.trim();
  const body: Record<string, unknown> = {
    connectionType: 'read',
    connectionPortalVersion: req.connectionPortalVersion?.trim() || 'v4',
  };
  if (brokerInput && brokerInput.toUpperCase() !== 'ALL') {
    body.broker = brokerInput;
  } else if (brokerInput === undefined || brokerInput === '') {
    body.broker = 'NATIONAL-BANK-DIRECT-BROKERAGE';
  }

  try {
    const res = await callSnapTrade<{ redirectURI?: string; redirectUri?: string }>(
      'POST',
      '/api/v1/snapTrade/login',
      clientId,
      consumerKey,
      { userId: user.userId, userSecret: user.userSecret },
      body,
    );
    const redirectUri = res.redirectURI || res.redirectUri;
    if (!redirectUri) {
      throw new ConnectorError(
        502,
        'SNAPTRADE_PORTAL_FAILED',
        'SnapTrade did not return a connection portal redirect URI.',
      );
    }
    return { redirectUri };
  } catch (err) {
    if (err instanceof ConnectorError) throw err;
    throw new ConnectorError(
      502,
      'SNAPTRADE_PORTAL_FAILED',
      err instanceof Error ? err.message : 'Failed to generate SnapTrade portal URL',
    );
  }
}

function extractCode(val: { code?: string | null } | string | null | undefined): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.trim() || null;
  return val.code?.trim() || null;
}

function inferSubtypeFromSnapTradeAccount(acct: SnapTradeAccountPayload): AccountSubtype {
  const combined = `${acct.meta?.type || ''} ${acct.name || ''}`.toLowerCase();
  if (combined.includes('tfsa') || combined.includes('celi ')) return 'tfsa';
  if (combined.includes('fhsa') || combined.includes('celiapp')) return 'fhsa';
  if (combined.includes('rrsp') || combined.includes('reer')) return 'rrsp';
  if (combined.includes('resp') || combined.includes('reee')) return 'resp';
  if (combined.includes('celi') && !combined.includes('celiapp')) return 'tfsa';
  return 'non_reg';
}

function normalizeSnapTradeSymbol(raw: string | SnapTradeSymbolObject): {
  symbol: string;
  name: string;
  currency: Currency | null;
  typeCode: string | null;
} {
  if (typeof raw === 'string') {
    const clean = raw.trim().toUpperCase();
    return { symbol: clean, name: clean, currency: null, typeCode: null };
  }

  let current: SnapTradeSymbolObject | undefined = raw;
  let innerSymbol: string | undefined;
  let description: string | null | undefined = raw.description;
  let currencyCode = extractCode(raw.currency);
  let typeCode = typeof raw.type === 'string' ? raw.type : raw.type?.code ?? null;
  let exchangeCode = raw.exchange?.code ?? null;

  // Unwrap nested SnapTrade UniversalSymbol inside PositionSymbol
  while (current) {
    if (typeof current.symbol === 'string') {
      innerSymbol = current.symbol;
      description = current.description ?? description;
      currencyCode = extractCode(current.currency) ?? currencyCode;
      typeCode = (typeof current.type === 'string' ? current.type : current.type?.code) ?? typeCode;
      exchangeCode = current.exchange?.code ?? exchangeCode;
      break;
    } else if (current.symbol && typeof current.symbol === 'object') {
      description = current.description ?? description;
      currencyCode = extractCode(current.currency) ?? currencyCode;
      typeCode = (typeof current.type === 'string' ? current.type : current.type?.code) ?? typeCode;
      exchangeCode = current.exchange?.code ?? exchangeCode;
      current = current.symbol;
    } else {
      innerSymbol = current.raw_symbol;
      break;
    }
  }

  let symbol = (innerSymbol || raw.raw_symbol || '').trim().toUpperCase();
  if (
    symbol &&
    !symbol.includes('.') &&
    exchangeCode &&
    /^(TSX|TSE|XTSE|TSXV|NEO)$/i.test(exchangeCode)
  ) {
    symbol = `${symbol}.TO`;
  }

  const currency: Currency | null =
    currencyCode?.toUpperCase() === 'USD'
      ? 'USD'
      : currencyCode?.toUpperCase() === 'CAD'
        ? 'CAD'
        : null;

  return {
    symbol,
    name: description?.trim() || symbol,
    currency,
    typeCode: typeCode?.toLowerCase() ?? null,
  };
}

function inferAssetClass(symbol: string, typeCode: string | null): HoldingAssetClass {
  const sym = symbol.toUpperCase();
  if (['CASH.TO', 'CBIL.TO', 'PSA.TO', 'CSAV.TO', 'HSAV.TO'].includes(sym)) {
    return 'cash_equiv';
  }
  if (['VAB.TO', 'ZAG.TO', 'XBB.TO', 'BND'].includes(sym) || typeCode === 'bnd') {
    return 'fixed_income';
  }
  if (sym.endsWith('.UN') || typeCode === 'reit') {
    return 'reit';
  }
  if (typeCode === 'crypto') return 'crypto';
  return 'equity';
}

function inferGeography(symbol: string, currency: Currency): HoldingGeography {
  const sym = symbol.toUpperCase();
  if (sym === 'XEQT.TO' || sym === 'VEQT.TO' || sym === 'XGRO.TO' || sym === 'VGRO.TO') {
    return 'Global';
  }
  if (sym === 'VFV.TO' || sym === 'ZSP.TO') {
    return 'US';
  }
  if (sym.endsWith('.TO') || sym.endsWith('.V') || sym.endsWith('.NE') || sym.endsWith('.CN')) {
    return 'Canada';
  }
  if (currency === 'USD') {
    return 'US';
  }
  return 'Canada';
}

function mapSnapTradeActivityType(
  rawType: string | undefined,
  amount: number,
): InvestmentActivityType {
  const t = (rawType || '').trim().toUpperCase();
  if (t === 'BUY' || t === 'PURCHASE') return 'buy';
  if (t === 'SELL' || t === 'SALE') return 'sell';
  if (t === 'DIVIDEND' || t === 'REI' || t === 'DISTRIBUTION') return 'dividend';
  if (t === 'CONTRIBUTION' || t === 'DEPOSIT' || t === 'TRANSFER_IN') return 'deposit';
  if (t === 'WITHDRAWAL' || t === 'TRANSFER_OUT') return 'withdrawal';
  if (t === 'FEE' || t === 'TAX') return 'fee';
  if (t === 'INTEREST') return 'interest';
  if (t === 'SPLIT') return 'split';
  if (t === 'TRANSFER') return amount >= 0 ? 'deposit' : 'withdrawal';
  return amount >= 0 ? 'deposit' : 'withdrawal';
}

function mapConnectionRow(db: DatabaseSync, row: ConnectionRow): ConnectionItem {
  const countRow = normalizeRow<{ cnt: number }>(
    db.prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE connection_id = ?`).get(row.id) as
      | Record<string, unknown>
      | undefined,
  );
  return {
    id: row.id,
    workspace: row.workspace,
    provider: row.provider,
    institutionName: row.institution_name,
    institutionId: row.institution_id,
    status: row.status,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    accountCount: Number(countRow?.cnt ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function syncSnapTradeAccount(
  db: DatabaseSync,
  workspace: Workspace,
): Promise<ConnectionSyncResponse> {
  const { clientId, consumerKey } = getSnapTradeCredentialsOrThrow(db);
  const user = getStoredSnapTradeUser(db, workspace);
  if (!user) {
    throw new ConnectorError(
      400,
      'SNAPTRADE_USER_NOT_REGISTERED',
      'SnapTrade user is not connected yet. Generate a SnapTrade Portal URL and link your brokerage first.',
    );
  }

  const userAuth = { userId: user.userId, userSecret: user.userSecret };
  const now = new Date().toISOString();

  let accounts: SnapTradeAccountPayload[];
  try {
    const raw = await callSnapTrade<SnapTradeAccountPayload[] | { data?: SnapTradeAccountPayload[] }>(
      'GET',
      '/api/v1/accounts',
      clientId,
      consumerKey,
      userAuth,
    );
    accounts = Array.isArray(raw) ? raw : raw.data ?? [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to fetch SnapTrade accounts';
    throw new ConnectorError(502, 'SNAPTRADE_SYNC_FAILED', msg);
  }

  const perAccountDetails = await Promise.all(
    accounts.map(async (acct) => {
      let balances: SnapTradeBalancePayload[] = [];
      try {
        const b = await callSnapTrade<SnapTradeBalancePayload[] | { data?: SnapTradeBalancePayload[] }>(
          'GET',
          `/api/v1/accounts/${encodeURIComponent(acct.id)}/balances`,
          clientId,
          consumerKey,
          userAuth,
        );
        balances = Array.isArray(b) ? b : b.data ?? [];
      } catch {
        // Fallback to acct.balance if balances sub-endpoint unavailable
      }

      let positions: SnapTradePositionPayload[] = [];
      try {
        const p = await callSnapTrade<SnapTradePositionPayload[] | { data?: SnapTradePositionPayload[] }>(
          'GET',
          `/api/v1/accounts/${encodeURIComponent(acct.id)}/positions`,
          clientId,
          consumerKey,
          userAuth,
        );
        positions = Array.isArray(p) ? p : p.data ?? [];
      } catch (err) {
        if (err instanceof SnapTradeHttpError && err.status === 401) {
          throw new ConnectorError(502, 'SNAPTRADE_UNAUTHORIZED', err.message);
        }
      }

      return { acct, balances, positions };
    }),
  );

  // Fetch recent activities (last 365 days)
  let activities: SnapTradeActivityPayload[] = [];
  const endDate = now.slice(0, 10);
  const startDateObj = new Date(now);
  startDateObj.setUTCDate(startDateObj.getUTCDate() - 365);
  const startDate = startDateObj.toISOString().slice(0, 10);

  try {
    const rawActs = await callSnapTrade<
      SnapTradeActivityPayload[] | { data?: SnapTradeActivityPayload[] }
    >('GET', '/api/v1/activities', clientId, consumerKey, {
      ...userAuth,
      startDate,
      endDate,
    });
    activities = Array.isArray(rawActs) ? rawActs : rawActs.data ?? [];
  } catch (err) {
    if (err instanceof SnapTradeHttpError && err.status === 404) {
      for (const { acct } of perAccountDetails) {
        try {
          const perAcctActs = await callSnapTrade<
            SnapTradeActivityPayload[] | { data?: SnapTradeActivityPayload[] }
          >(
            'GET',
            `/api/v1/accounts/${encodeURIComponent(acct.id)}/activities`,
            clientId,
            consumerKey,
            { ...userAuth, startDate, endDate },
          );
          const list = Array.isArray(perAcctActs) ? perAcctActs : perAcctActs.data ?? [];
          activities.push(...list);
        } catch {
          // Non-fatal
        }
      }
    }
  }

  let accountsSynced = 0;
  let holdingsSynced = 0;
  let activitiesSynced = 0;
  let connectionId = '';

  runInTransaction(db, () => {
    const primaryInst =
      accounts.find((a) => a.institution_name || a.meta?.institution_name)?.institution_name ||
      accounts.find((a) => a.meta?.institution_name)?.meta?.institution_name ||
      'National Bank Direct Brokerage';

    const existingConn = normalizeRow<ConnectionRow>(
      db
        .prepare(`SELECT * FROM connections WHERE workspace = ? AND provider = 'snaptrade'`)
        .get(workspace) as Record<string, unknown> | undefined,
    );

    const encryptedCreds = encryptSecret({ userId: user.userId, userSecret: user.userSecret });
    if (existingConn) {
      connectionId = existingConn.id;
      db.prepare(`
        UPDATE connections
        SET institution_name = ?, status = 'connected', encrypted_credentials = ?, last_sync_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ?
      `).run(primaryInst, encryptedCreds, now, now, connectionId);
    } else {
      connectionId = `conn-snaptrade-${crypto.randomUUID()}`;
      db.prepare(`
        INSERT INTO connections
          (id, workspace, provider, institution_name, institution_id, status, encrypted_credentials, cursor, last_sync_at, last_error, created_at, updated_at)
        VALUES (?, ?, 'snaptrade', ?, 'NBDB', 'connected', ?, NULL, ?, NULL, ?, ?)
      `).run(connectionId, workspace, primaryInst, encryptedCreds, now, now, now);
    }

    const extToInternalAcc = new Map<string, { id: string; currency: Currency }>();

    for (const { acct, balances, positions } of perAccountDetails) {
      const subtype = inferSubtypeFromSnapTradeAccount(acct);
      const nameUpper = (acct.name || '').toUpperCase();
      const preferredCurrency: Currency = nameUpper.includes('USD') ? 'USD' : 'CAD';

      const matchedBal =
        balances.find(
          (b) => extractCode(b.currency)?.toUpperCase() === preferredCurrency,
        ) ??
        balances.find((b) => typeof b.cash === 'number' && b.cash !== 0) ??
        balances[0];
      const balCurrencyCode =
        extractCode(matchedBal?.currency) || acct.balance?.total?.currency || acct.balance?.cash?.currency;
      const currency: Currency =
        balCurrencyCode?.toUpperCase() === 'USD' || nameUpper.includes('USD') ? 'USD' : 'CAD';

      const cashBalance =
        matchedBal && typeof matchedBal.cash === 'number'
          ? round2(matchedBal.cash)
          : typeof acct.balance?.cash?.amount === 'number'
            ? round2(acct.balance.cash.amount)
            : 0;

      const institutionName = acct.institution_name || acct.meta?.institution_name || primaryInst;
      const accountName = acct.name?.trim() || `${institutionName} ${subtype.toUpperCase()}`;
      const mask = acct.number ? acct.number.slice(-4) : null;

      const existingAcc = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM accounts WHERE workspace = ? AND external_account_id = ?`)
          .get(workspace, acct.id) as Record<string, unknown> | undefined,
      );

      let internalAccId: string;
      if (existingAcc) {
        internalAccId = existingAcc.id;
        db.prepare(`
          UPDATE accounts
          SET connection_id = ?, institution = ?, name = ?, mask = ?, account_class = 'investment', subtype = ?, currency = ?, balance = ?, source = 'snaptrade', last_synced_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          connectionId,
          institutionName,
          accountName,
          mask,
          subtype,
          currency,
          cashBalance,
          now,
          now,
          internalAccId,
        );
      } else {
        internalAccId = `acc-snap-${crypto.randomUUID()}`;
        db.prepare(`
          INSERT INTO accounts
            (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, credit_limit, apr, minimum_payment, is_hidden, source, last_synced_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'investment', ?, ?, ?, NULL, NULL, NULL, 0, 'snaptrade', ?, ?, ?)
        `).run(
          internalAccId,
          workspace,
          connectionId,
          acct.id,
          institutionName,
          accountName,
          mask,
          subtype,
          currency,
          cashBalance,
          now,
          now,
          now,
        );
      }

      extToInternalAcc.set(acct.id, { id: internalAccId, currency });
      accountsSynced += 1;

      const syncedSymbols = new Set<string>();

      for (const pos of positions) {
        const units = Number(pos.units ?? 0);
        if (!Number.isFinite(units) || units <= 0) continue;

        const norm = normalizeSnapTradeSymbol(pos.symbol);
        if (!norm.symbol) continue;

        const posCurrency: Currency =
          extractCode(pos.currency)?.toUpperCase() === 'USD'
            ? 'USD'
            : extractCode(pos.currency)?.toUpperCase() === 'CAD'
              ? 'CAD'
              : norm.currency ?? currency;

        const avgCost = round4(
          Number(pos.average_purchase_price ?? pos.price ?? 0) || 0,
        );
        syncedSymbols.add(norm.symbol);

        // Preserve existing user `target_weight`, `asset_class`, `sector`, `geography`, `annual_dividend_per_share`
        const existingHolding = normalizeRow<{ id: string }>(
          db
            .prepare(`SELECT id FROM holdings WHERE workspace = ? AND account_id = ? AND symbol = ?`)
            .get(workspace, internalAccId, norm.symbol) as Record<string, unknown> | undefined,
        );

        if (existingHolding) {
          db.prepare(`
            UPDATE holdings
            SET name = ?, quantity = ?, avg_cost = ?, currency = ?, source = 'snaptrade', updated_at = ?
            WHERE id = ?
          `).run(norm.name, units, avgCost, posCurrency, now, existingHolding.id);
        } else {
          db.prepare(`
            INSERT INTO holdings
              (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unclassified', ?, 0, 0, 'snaptrade', ?, ?)
          `).run(
            `hold-snap-${crypto.randomUUID()}`,
            workspace,
            internalAccId,
            norm.symbol,
            norm.name,
            units,
            avgCost,
            posCurrency,
            inferAssetClass(norm.symbol, norm.typeCode),
            inferGeography(norm.symbol, posCurrency),
            now,
            now,
          );
        }

        // Seed quote only if missing in market_quotes
        const posPrice = Number(pos.price ?? 0);
        if (Number.isFinite(posPrice) && posPrice > 0) {
          db.prepare(`
            INSERT OR IGNORE INTO market_quotes
              (symbol, name, price, previous_close, change_pct, currency, asset_type, source, fetched_at)
            VALUES (?, ?, ?, ?, 0, ?, 'equity', 'manual', ?)
          `).run(norm.symbol, norm.name, round2(posPrice), round2(posPrice), posCurrency, now);
        }

        holdingsSynced += 1;
      }

      // Remove SnapTrade-synced holdings that are no longer held in this account (leave manual/import holdings alone)
      const currentSnapHoldings = normalizeRows<{ id: string; symbol: string }>(
        db
          .prepare(
            `SELECT id, symbol FROM holdings WHERE workspace = ? AND account_id = ? AND source = 'snaptrade'`,
          )
          .all(workspace, internalAccId) as Record<string, unknown>[],
      );
      for (const h of currentSnapHoldings) {
        if (!syncedSymbols.has(h.symbol)) {
          db.prepare(`DELETE FROM holdings WHERE id = ?`).run(h.id);
        }
      }
    }

    for (const act of activities) {
      const extAccId = act.account?.id ?? act.account_id;
      const mappedAcc = extAccId
        ? extToInternalAcc.get(extAccId)
        : Array.from(extToInternalAcc.values())[0];
      if (!mappedAcc) continue;

      const rawDate = act.trade_date || act.settlement_date || act.date || now.slice(0, 10);
      const date = rawDate.slice(0, 10);
      const symbolInfo = act.symbol ? normalizeSnapTradeSymbol(act.symbol) : null;
      const symbol = symbolInfo?.symbol || null;
      const rawAmount = Number(act.amount ?? 0);
      const actType = mapSnapTradeActivityType(act.type, rawAmount);
      const quantity =
        act.units !== undefined && act.units !== null
          ? Math.abs(Number(act.units))
          : act.quantity !== undefined && act.quantity !== null
            ? Math.abs(Number(act.quantity))
            : null;
      const price =
        act.price !== undefined && act.price !== null ? Number(act.price) : null;
      const fees = Math.abs(Number(act.fee ?? act.fees ?? 0));
      const currencyCode = extractCode(act.currency);
      const currency: Currency =
        currencyCode?.toUpperCase() === 'USD'
          ? 'USD'
          : currencyCode?.toUpperCase() === 'CAD'
            ? 'CAD'
            : symbolInfo?.currency ?? mappedAcc.currency;
      const description =
        act.description?.trim() || `${actType.toUpperCase()}${symbol ? ` ${symbol}` : ''}`;

      const extId =
        act.id?.trim() ||
        `snap:${crypto
          .createHash('sha256')
          .update(`${mappedAcc.id}|${date}|${actType}|${symbol ?? ''}|${rawAmount}|${description}`)
          .digest('hex')
          .slice(0, 24)}`;

      const existingAct = normalizeRow<{ id: string }>(
        db
          .prepare(
            `SELECT id FROM investment_activities WHERE workspace = ? AND external_activity_id = ?`,
          )
          .get(workspace, extId) as Record<string, unknown> | undefined,
      );

      if (!existingAct) {
        db.prepare(`
          INSERT INTO investment_activities
            (id, workspace, account_id, date, type, symbol, description, quantity, price, amount, currency, fees, external_activity_id, source, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'snaptrade', ?)
        `).run(
          `act-snap-${crypto.randomUUID()}`,
          workspace,
          mappedAcc.id,
          date,
          actType,
          symbol,
          description,
          quantity,
          price,
          round2(rawAmount),
          currency,
          round2(fees),
          extId,
          now,
        );
      }
      activitiesSynced += 1;
    }
  });

  const connRow = normalizeRow<ConnectionRow>(
    db.prepare(`SELECT * FROM connections WHERE id = ?`).get(connectionId) as Record<string, unknown>,
  )!;

  return {
    connection: mapConnectionRow(db, connRow),
    accountsSynced,
    transactionsSynced: 0,
    holdingsSynced,
    activitiesSynced,
  };
}
