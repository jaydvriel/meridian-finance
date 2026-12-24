import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import { decryptSecret, encryptSecret } from '../security/vault.js';
import {
  ConnectorError,
  countPendingReviewForAccounts,
  getStoredApiCredentials,
  resolveFxOverrideForWorkspace,
} from './plaidService.js';
import { getEffectiveFxRate } from './marketDataService.js';
import { classifySecurity } from './securityClassifier.js';
import type {
  ConnectionSyncResponse,
  SnapTradePortalUrlRequest,
  SnapTradePortalUrlResponse,
} from '@shared/types/api';
import type {
  AccountClass,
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
  mode?: 'personal' | 'commercial';
  clientId?: string;
  userId?: string;
  userSecret?: string;
}

type SnapTradeResolvedAuth =
  | {
      mode: 'personal';
      clientId: string;
      authQuery: Record<string, never>;
      stored: StoredSnapTradeUser;
    }
  | {
      mode: 'commercial';
      clientId: string;
      userId: string;
      userSecret: string;
      authQuery: { userId: string; userSecret: string };
      stored: StoredSnapTradeUser;
    };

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
  kind?: string;
  connection_id?: string;
  brokerage_authorization?: string;
  institution_id?: string;
  institution_name?: string;
  display_name?: string | null;
  name?: string | null;
  masked_account_number?: string | null;
  number?: string | null;
  raw_type?: string | null;
  status?: string | null;
  is_paper?: boolean;
  net_value?: { amount?: number | string | null; currency?: string | null } | null;
  meta?: {
    type?: string;
    status?: string;
    institution_name?: string;
    [key: string]: unknown;
  } | null;
  balance?: {
    total?: { amount?: number | string | null; currency?: string | null } | null;
    cash?: { amount?: number | string | null; currency?: string | null } | null;
  } | null;
}

interface SnapTradeAuthorizationPayload {
  id?: string;
  name?: string | null;
  brokerage?: {
    name?: string | null;
    slug?: string | null;
  } | null;
}

interface SnapTradeBalancePayload {
  currency?: { code?: string | null } | string | null;
  cash?: number | string | null;
  amount?: number | string | null;
  buying_power?: number | string | null;
}

interface SnapTradeBalancesV2Payload {
  cash?: SnapTradeBalancePayload[] | null;
  results?: SnapTradeBalancePayload[] | null;
  data?: SnapTradeBalancePayload[] | null;
  net_value?: { amount?: number | string | null; currency?: string | null } | null;
}

interface SnapTradeSymbolObject {
  id?: string;
  symbol?: string | SnapTradeSymbolObject;
  raw_symbol?: string;
  description?: string | null;
  currency?: { code?: string | null } | string | null;
  type?: { code?: string | null; description?: string | null } | string | null;
  exchange?: { code?: string | null; suffix?: string | null } | string | null;
}

interface SnapTradeV2Instrument {
  kind?: string | null;
  id?: string;
  code?: string | null;
  symbol?: string | null;
  raw_symbol?: string | null;
  description?: string | null;
  currency?: { code?: string | null } | string | null;
  exchange?: string | { code?: string | null } | null;
}

interface SnapTradePositionPayload {
  instrument?: SnapTradeV2Instrument | null;
  symbol?: string | SnapTradeSymbolObject;
  units?: number | string | null;
  price?: number | string | null;
  cost_basis?: number | string | null;
  average_purchase_price?: number | string | null;
  open_pnl?: number | string | null;
  currency?: { code?: string | null } | string | null;
  cash_equivalent?: boolean;
}

interface SnapTradeActivityPayload {
  id?: string;
  transaction_id?: string | null;
  account?: { id?: string; name?: string } | null;
  account_id?: string;
  type?: string;
  trade_date?: string | null;
  settlement_date?: string | null;
  date?: string | null;
  instrument?: SnapTradeV2Instrument | null;
  priced_in?: { kind?: string | null; code?: string | null; symbol?: string | null } | null;
  symbol?: string | SnapTradeSymbolObject | null;
  description?: string | null;
  units?: number | string | null;
  quantity?: number | string | null;
  price?: number | string | null;
  amount?: number | string | null;
  fee?: number | string | null;
  fees?: number | string | null;
  currency?: { code?: string | null } | string | null;
}

export type SnapTradeQueryInput =
  | string
  | URLSearchParams
  | Record<string, string | number | boolean | undefined | null>;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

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

export function getStoredSnapTradeAuth(
  db: DatabaseSync,
  workspace: Workspace,
  currentClientId?: string,
): SnapTradeResolvedAuth | null {
  const row = normalizeRow<{ value: string }>(
    db
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(snaptradeUserSettingKey(workspace)) as Record<string, unknown> | undefined,
  );
  if (!row?.value) return null;
  try {
    const parsed = decryptSecret<StoredSnapTradeUser>(row.value);
    if (!parsed) return null;
    if (currentClientId && parsed.clientId && parsed.clientId !== currentClientId) {
      return null;
    }
    const effectiveClientId = parsed.clientId || currentClientId || '';
    if (parsed.mode === 'personal') {
      return {
        mode: 'personal',
        clientId: effectiveClientId,
        authQuery: {},
        stored: { mode: 'personal', clientId: effectiveClientId },
      };
    }
    if (parsed.userId && parsed.userSecret) {
      return {
        mode: 'commercial',
        clientId: effectiveClientId,
        userId: parsed.userId,
        userSecret: parsed.userSecret,
        authQuery: { userId: parsed.userId, userSecret: parsed.userSecret },
        stored: {
          mode: 'commercial',
          clientId: effectiveClientId,
          userId: parsed.userId,
          userSecret: parsed.userSecret,
        },
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getStoredSnapTradeUser(
  db: DatabaseSync,
  workspace: Workspace,
): { userId: string; userSecret: string } | null {
  const auth = getStoredSnapTradeAuth(db, workspace);
  if (auth?.mode === 'commercial') {
    return { userId: auth.userId, userSecret: auth.userSecret };
  }
  return null;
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

function isPersonalKeyRegisterError(err: unknown): boolean {
  if (!(err instanceof SnapTradeHttpError)) return false;
  if (err.status !== 400 && err.status !== 403) return false;
  return /personal|registerUser is not available|provisioned.*automatically/i.test(err.message);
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
      const errObj = parsed as { detail?: unknown; message?: unknown };
      const detailMsg =
        typeof errObj.detail === 'string'
          ? errObj.detail
          : typeof errObj.message === 'string'
            ? errObj.message
            : `SnapTrade API HTTP ${response.status}`;
      throw new SnapTradeHttpError(response.status, detailMsg);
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

async function ensureSnapTradeAuth(
  db: DatabaseSync,
  workspace: Workspace,
  clientId: string,
  consumerKey: string,
): Promise<SnapTradeResolvedAuth> {
  const existing = getStoredSnapTradeAuth(db, workspace, clientId);
  if (existing) {
    return existing;
  }

  const userId = `meridian-${workspace}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    const registered = await callSnapTrade<{ userId?: string; userSecret?: string }>(
      'POST',
      '/snapTrade/registerUser',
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
    const stored: StoredSnapTradeUser = {
      mode: 'commercial',
      clientId,
      userId: registered.userId || userId,
      userSecret: registered.userSecret,
    };
    saveSnapTradeUser(db, workspace, stored);
    return {
      mode: 'commercial',
      clientId,
      userId: stored.userId!,
      userSecret: stored.userSecret!,
      authQuery: { userId: stored.userId!, userSecret: stored.userSecret! },
      stored,
    };
  } catch (err) {
    if (isPersonalKeyRegisterError(err)) {
      const stored: StoredSnapTradeUser = { mode: 'personal', clientId };
      saveSnapTradeUser(db, workspace, stored);
      return {
        mode: 'personal',
        clientId,
        authQuery: {},
        stored,
      };
    }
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
  const auth = await ensureSnapTradeAuth(db, workspace, clientId, consumerKey);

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
      '/snapTrade/login',
      clientId,
      consumerKey,
      auth.authQuery,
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
  const combined =
    `${acct.raw_type || ''} ${acct.meta?.type || ''} ${acct.display_name || ''} ${acct.name || ''}`.toLowerCase();
  if (combined.includes('tfsa') || combined.includes('celi ')) return 'tfsa';
  if (combined.includes('fhsa') || combined.includes('celiapp')) return 'fhsa';
  if (combined.includes('rrsp') || combined.includes('reer')) return 'rrsp';
  if (combined.includes('resp') || combined.includes('reee')) return 'resp';
  if (combined.includes('celi') && !combined.includes('celiapp')) return 'tfsa';
  return 'non_reg';
}

function inferAccountClassAndSubtype(acct: SnapTradeAccountPayload): {
  accountClass: AccountClass;
  subtype: AccountSubtype;
} {
  const combined =
    `${acct.raw_type || ''} ${acct.meta?.type || ''} ${acct.display_name || ''} ${acct.name || ''}`.toLowerCase();
  if (acct.kind === 'deposit') {
    return {
      accountClass: 'banking',
      subtype: /(saving|epargne|hisa)/i.test(combined) ? 'savings' : 'chequing',
    };
  }
  if (acct.kind === 'line_of_credit') {
    return { accountClass: 'liability', subtype: 'loc' };
  }
  if (acct.kind === 'mortgage') {
    return { accountClass: 'liability', subtype: 'mortgage' };
  }
  return {
    accountClass: 'investment',
    subtype: inferSubtypeFromSnapTradeAccount(acct),
  };
}

function applyExchangeSuffix(symbol: string, exchangeCode: string | null): string {
  if (!symbol || symbol.includes('.') || !exchangeCode) {
    return symbol;
  }
  const ex = exchangeCode.trim().toUpperCase();
  if (/^(TSX|TSE|XTSE|NEO|NEOE)$/.test(ex)) {
    return `${symbol}.TO`;
  }
  if (/^(TSXV|XTSX)$/.test(ex)) {
    return `${symbol}.V`;
  }
  return symbol;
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
  let exchangeCode = typeof raw.exchange === 'string' ? raw.exchange : raw.exchange?.code ?? null;

  // Unwrap nested SnapTrade UniversalSymbol inside PositionSymbol
  while (current) {
    if (typeof current.symbol === 'string') {
      innerSymbol = current.symbol;
      description = current.description ?? description;
      currencyCode = extractCode(current.currency) ?? currencyCode;
      typeCode = (typeof current.type === 'string' ? current.type : current.type?.code) ?? typeCode;
      exchangeCode =
        (typeof current.exchange === 'string' ? current.exchange : current.exchange?.code) ??
        exchangeCode;
      break;
    } else if (current.symbol && typeof current.symbol === 'object') {
      description = current.description ?? description;
      currencyCode = extractCode(current.currency) ?? currencyCode;
      typeCode = (typeof current.type === 'string' ? current.type : current.type?.code) ?? typeCode;
      exchangeCode =
        (typeof current.exchange === 'string' ? current.exchange : current.exchange?.code) ??
        exchangeCode;
      current = current.symbol;
    } else {
      innerSymbol = current.raw_symbol;
      break;
    }
  }

  const baseSymbol = (innerSymbol || raw.raw_symbol || '').trim().toUpperCase();
  const symbol = applyExchangeSuffix(baseSymbol, exchangeCode);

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

function normalizeSnapTradeInstrument(inst: SnapTradeV2Instrument): {
  symbol: string;
  name: string;
  currency: Currency | null;
  typeCode: string | null;
  isCashInstrument: boolean;
} {
  const kind = inst.kind?.trim().toLowerCase() ?? null;
  const curCode = (
    extractCode(inst.currency) ||
    inst.code?.trim() ||
    (kind === 'cash' ? inst.symbol?.trim() : null)
  )?.toUpperCase();
  const currency: Currency | null = curCode === 'USD' ? 'USD' : curCode === 'CAD' ? 'CAD' : null;

  if (kind === 'cash') {
    return {
      symbol: '',
      name: 'Cash',
      currency,
      typeCode: 'cash',
      isCashInstrument: true,
    };
  }
  const exchangeCode =
    typeof inst.exchange === 'string' ? inst.exchange : inst.exchange?.code ?? null;
  const baseSymbol = (inst.symbol || inst.raw_symbol || '').trim().toUpperCase();
  const symbol = applyExchangeSuffix(baseSymbol, exchangeCode);
  return {
    symbol,
    name: inst.description?.trim() || symbol,
    currency,
    typeCode: kind,
    isCashInstrument: false,
  };
}

function normalizeSnapTradePositionSymbol(pos: SnapTradePositionPayload): {
  symbol: string;
  name: string;
  currency: Currency | null;
  typeCode: string | null;
  isCashInstrument: boolean;
} {
  if (pos.instrument) {
    return normalizeSnapTradeInstrument(pos.instrument);
  }

  if (pos.symbol) {
    return { ...normalizeSnapTradeSymbol(pos.symbol), isCashInstrument: false };
  }

  return {
    symbol: '',
    name: '',
    currency: null,
    typeCode: null,
    isCashInstrument: false,
  };
}

function inferAssetClass(symbol: string, typeCode: string | null): HoldingAssetClass {
  const sym = symbol.toUpperCase();
  if (['CASH.TO', 'CBIL.TO', 'PSA.TO', 'CSAV.TO', 'HSAV.TO'].includes(sym)) {
    return 'cash_equiv';
  }
  if (['VAB.TO', 'ZAG.TO', 'XBB.TO', 'BND'].includes(sym) || typeCode === 'bnd' || typeCode === 'bond') {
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
  if (t === 'BUY' || t === 'BUY_TO_OPEN' || t === 'BUY_TO_CLOSE' || t === 'PURCHASE') {
    return 'buy';
  }
  if (t === 'SELL' || t === 'SELL_TO_OPEN' || t === 'SELL_TO_CLOSE' || t === 'SALE') {
    return 'sell';
  }
  if (
    t === 'DIVIDEND' ||
    t === 'SUBSTITUTE_DIVIDEND' ||
    t === 'STOCK_DIVIDEND' ||
    t === 'REI' ||
    t === 'DISTRIBUTION' ||
    t === 'CAPITAL_GAINS_LONG' ||
    t === 'CAPITAL_GAINS_SHORT'
  ) {
    return 'dividend';
  }
  if (
    t === 'CONTRIBUTION' ||
    t === 'DEPOSIT' ||
    t === 'TRANSFER_IN' ||
    t === 'EXTERNAL_ASSET_TRANSFER_IN'
  ) {
    return 'deposit';
  }
  if (t === 'WITHDRAWAL' || t === 'TRANSFER_OUT' || t === 'EXTERNAL_ASSET_TRANSFER_OUT') {
    return 'withdrawal';
  }
  if (t === 'FEE' || t === 'TAX') return 'fee';
  if (t === 'INTEREST') return 'interest';
  if (t === 'SPLIT') return 'split';
  if (t === 'TRANSFER' || t === 'ADJUSTMENT') return amount >= 0 ? 'deposit' : 'withdrawal';
  return amount >= 0 ? 'deposit' : 'withdrawal';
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

function extractBalancesArray(raw: unknown): SnapTradeBalancePayload[] {
  if (Array.isArray(raw)) {
    return raw as SnapTradeBalancePayload[];
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as SnapTradeBalancesV2Payload;
    if (Array.isArray(obj.cash)) return obj.cash;
    if (Array.isArray(obj.results)) return obj.results;
    if (Array.isArray(obj.data)) return obj.data;
  }
  return [];
}

export async function syncSnapTradeAccount(
  db: DatabaseSync,
  workspace: Workspace,
  opts?: { fxOverride?: number | null },
): Promise<ConnectionSyncResponse> {
  const { clientId, consumerKey } = getSnapTradeCredentialsOrThrow(db);
  const storedAuth = getStoredSnapTradeAuth(db, workspace, clientId);
  const resolvedAuth: SnapTradeResolvedAuth =
    storedAuth ?? {
      mode: 'personal',
      clientId,
      authQuery: {},
      stored: { mode: 'personal', clientId },
    };

  const now = new Date().toISOString();

  let accounts: SnapTradeAccountPayload[];
  try {
    let raw:
      | SnapTradeAccountPayload[]
      | { results?: SnapTradeAccountPayload[]; data?: SnapTradeAccountPayload[] };
    try {
      raw = await callSnapTrade<
        SnapTradeAccountPayload[] | { results?: SnapTradeAccountPayload[]; data?: SnapTradeAccountPayload[] }
      >('GET', '/accounts/all', clientId, consumerKey, resolvedAuth.authQuery);
    } catch (allErr) {
      if (allErr instanceof SnapTradeHttpError && (allErr.status === 404 || allErr.status === 405)) {
        raw = await callSnapTrade<
          SnapTradeAccountPayload[] | { results?: SnapTradeAccountPayload[]; data?: SnapTradeAccountPayload[] }
        >('GET', '/accounts', clientId, consumerKey, resolvedAuth.authQuery);
      } else {
        throw allErr;
      }
    }
    accounts = Array.isArray(raw) ? raw : raw.results ?? raw.data ?? [];
    if (!storedAuth) {
      saveSnapTradeUser(db, workspace, resolvedAuth.stored);
    }
  } catch (err) {
    if (
      !storedAuth &&
      err instanceof SnapTradeHttpError &&
      (err.status === 400 || err.status === 401 || err.status === 403)
    ) {
      throw new ConnectorError(
        400,
        'SNAPTRADE_USER_NOT_REGISTERED',
        'SnapTrade user is not connected yet. Generate a SnapTrade Portal URL and link your brokerage first.',
      );
    }
    const msg = err instanceof Error ? err.message : 'Failed to fetch SnapTrade accounts';
    throw new ConnectorError(502, 'SNAPTRADE_SYNC_FAILED', msg);
  }

  // Best-effort connection lookup so V2 accounts (which carry connection_id) resolve institution names cleanly
  const connIdToInstitution = new Map<string, string>();
  try {
    const rawAuths = await callSnapTrade<
      | SnapTradeAuthorizationPayload[]
      | { results?: SnapTradeAuthorizationPayload[]; data?: SnapTradeAuthorizationPayload[] }
    >('GET', '/authorizations', clientId, consumerKey, resolvedAuth.authQuery);
    const authList = Array.isArray(rawAuths)
      ? rawAuths
      : rawAuths.results ?? rawAuths.data ?? [];
    for (const a of authList) {
      const name = a.brokerage?.name?.trim() || a.name?.trim();
      if (a.id && name) {
        connIdToInstitution.set(a.id, name);
      }
    }

    // Trigger a live brokerage refresh on each authorization so SnapTrade pulls
    // newly executed trades instead of returning only its cached daily snapshot.
    await Promise.allSettled(
      authList
        .filter((a): a is SnapTradeAuthorizationPayload & { id: string } => Boolean(a.id))
        .map((a) =>
          callSnapTrade<unknown>(
            'POST',
            `/authorizations/${encodeURIComponent(a.id)}/refresh`,
            clientId,
            consumerKey,
            resolvedAuth.authQuery,
          ).catch(() => null),
        ),
    );
  } catch {
    // Non-fatal: institution name falls back to account fields or default
  }

  const perAccountDetails = await Promise.all(
    accounts.map(async (acct) => {
      let balances: SnapTradeBalancePayload[] = [];
      let netValue: { amount?: number | string | null; currency?: string | null } | null = null;
      try {
        let b: unknown;
        try {
          b = await callSnapTrade<unknown>(
            'GET',
            `/accounts/${encodeURIComponent(acct.id)}/balances/v2`,
            clientId,
            consumerKey,
            resolvedAuth.authQuery,
          );
        } catch (v2Err) {
          if (
            v2Err instanceof SnapTradeHttpError &&
            (v2Err.status === 403 ||
              v2Err.status === 404 ||
              v2Err.status === 405 ||
              v2Err.status === 410)
          ) {
            b = await callSnapTrade<unknown>(
              'GET',
              `/accounts/${encodeURIComponent(acct.id)}/balances`,
              clientId,
              consumerKey,
              resolvedAuth.authQuery,
            );
          } else {
            throw v2Err;
          }
        }
        balances = extractBalancesArray(b);
        if (b && typeof b === 'object' && !Array.isArray(b)) {
          netValue = (b as SnapTradeBalancesV2Payload).net_value ?? null;
        }
      } catch {
        // Fallback to acct.net_value / acct.balance if balances sub-endpoint unavailable
      }

      let positions: SnapTradePositionPayload[] = [];
      let positionsFetched = false;
      const isInvestmentAccount =
        inferAccountClassAndSubtype(acct).accountClass === 'investment';
      if (isInvestmentAccount) {
        try {
          const p = await callSnapTrade<
            | SnapTradePositionPayload[]
            | { results?: SnapTradePositionPayload[]; data?: SnapTradePositionPayload[] }
          >(
            'GET',
            `/accounts/${encodeURIComponent(acct.id)}/positions/all`,
            clientId,
            consumerKey,
            resolvedAuth.authQuery,
          );
          positions = Array.isArray(p) ? p : p.results ?? p.data ?? [];
          positionsFetched = true;
        } catch (err) {
          if (err instanceof SnapTradeHttpError && err.status === 401) {
            throw new ConnectorError(502, 'SNAPTRADE_UNAUTHORIZED', err.message);
          }
          if (err instanceof SnapTradeHttpError && (err.status === 404 || err.status === 405)) {
            try {
              const legacy = await callSnapTrade<
                | SnapTradePositionPayload[]
                | { results?: SnapTradePositionPayload[]; data?: SnapTradePositionPayload[] }
              >(
                'GET',
                `/accounts/${encodeURIComponent(acct.id)}/positions`,
                clientId,
                consumerKey,
                resolvedAuth.authQuery,
              );
              positions = Array.isArray(legacy) ? legacy : legacy.results ?? legacy.data ?? [];
              positionsFetched = true;
            } catch (legacyErr) {
              if (legacyErr instanceof SnapTradeHttpError && legacyErr.status === 401) {
                throw new ConnectorError(502, 'SNAPTRADE_UNAUTHORIZED', legacyErr.message);
              }
              console.warn(
                `[SnapTrade] Failed to fetch legacy positions for account ${acct.id}; skipping holding cleanup:`,
                legacyErr instanceof Error ? legacyErr.message : String(legacyErr),
              );
            }
          } else {
            console.warn(
              `[SnapTrade] Failed to fetch positions for account ${acct.id}; skipping holding cleanup:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }

      return { acct, balances, netValue, positions, positionsFetched };
    }),
  );

  // Fetch recent transactions / activities (last 365 days)
  const activities: SnapTradeActivityPayload[] = [];
  const endDate = now.slice(0, 10);
  const startDateObj = new Date(now);
  startDateObj.setUTCDate(startDateObj.getUTCDate() - 365);
  const startDate = startDateObj.toISOString().slice(0, 10);

  let perAccountNotFoundCount = 0;
  for (const { acct } of perAccountDetails) {
    try {
      const rawTx = await callSnapTrade<
        | SnapTradeActivityPayload[]
        | { data?: SnapTradeActivityPayload[]; results?: SnapTradeActivityPayload[] }
      >(
        'GET',
        `/accounts/${encodeURIComponent(acct.id)}/transactions`,
        clientId,
        consumerKey,
        { ...resolvedAuth.authQuery, startDate, endDate, limit: 1000 },
      );
      const list = Array.isArray(rawTx) ? rawTx : rawTx.data ?? rawTx.results ?? [];
      for (const item of list) {
        activities.push({
          ...item,
          account_id: item.account_id ?? item.account?.id ?? acct.id,
        });
      }
    } catch (txErr) {
      if (
        txErr instanceof SnapTradeHttpError &&
        (txErr.status === 403 ||
          txErr.status === 404 ||
          txErr.status === 405 ||
          txErr.status === 410)
      ) {
        try {
          const perAcctActs = await callSnapTrade<
            | SnapTradeActivityPayload[]
            | { data?: SnapTradeActivityPayload[]; results?: SnapTradeActivityPayload[] }
          >(
            'GET',
            `/accounts/${encodeURIComponent(acct.id)}/activities`,
            clientId,
            consumerKey,
            { ...resolvedAuth.authQuery, startDate, endDate, limit: 1000 },
          );
          const list = Array.isArray(perAcctActs)
            ? perAcctActs
            : perAcctActs.data ?? perAcctActs.results ?? [];
          for (const item of list) {
            activities.push({
              ...item,
              account_id: item.account_id ?? item.account?.id ?? acct.id,
            });
          }
        } catch (actErr) {
          if (
            actErr instanceof SnapTradeHttpError &&
            (actErr.status === 404 || actErr.status === 405)
          ) {
            perAccountNotFoundCount += 1;
          }
        }
      }
    }
  }

  if (perAccountDetails.length > 0 && perAccountNotFoundCount === perAccountDetails.length) {
    try {
      const rawActs = await callSnapTrade<
        | SnapTradeActivityPayload[]
        | { data?: SnapTradeActivityPayload[]; results?: SnapTradeActivityPayload[] }
      >('GET', '/activities', clientId, consumerKey, {
        ...resolvedAuth.authQuery,
        startDate,
        endDate,
      });
      const list = Array.isArray(rawActs) ? rawActs : rawActs.data ?? rawActs.results ?? [];
      activities.push(...list);
    } catch {
      // Non-fatal
    }
  }

  let accountsSynced = 0;
  let holdingsSynced = 0;
  let activitiesSynced = 0;
  let connectionId = '';
  const syncedAccountIds: string[] = [];

  const effectiveFxOverride = resolveFxOverrideForWorkspace(db, workspace, opts?.fxOverride);
  const fxRate = getEffectiveFxRate(db, effectiveFxOverride).rate;

  runInTransaction(db, () => {
    const resolveAccountInstitution = (a: SnapTradeAccountPayload): string | undefined =>
      a.institution_name ||
      a.meta?.institution_name ||
      connIdToInstitution.get(a.connection_id || a.brokerage_authorization || '') ||
      undefined;

    const primaryInst =
      accounts.map(resolveAccountInstitution).find((v): v is string => Boolean(v && v.trim())) ||
      'National Bank Direct Brokerage';

    const existingConn = normalizeRow<ConnectionRow>(
      db
        .prepare(`SELECT * FROM connections WHERE workspace = ? AND provider = 'snaptrade'`)
        .get(workspace) as Record<string, unknown> | undefined,
    );

    const encryptedCreds = encryptSecret(resolvedAuth.stored as unknown as Record<string, unknown>);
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

    for (const { acct, balances, netValue, positions, positionsFetched } of perAccountDetails) {
      const { accountClass, subtype } = inferAccountClassAndSubtype(acct);
      const accountLabelUpper = (acct.display_name || acct.name || '').toUpperCase();
      const preferredCurrency: Currency = accountLabelUpper.includes('USD') ? 'USD' : 'CAD';

      const matchedBal =
        balances.find(
          (b) => extractCode(b.currency)?.toUpperCase() === preferredCurrency,
        ) ??
        balances.find((b) => {
          const val = toFiniteNumber(b.cash) ?? toFiniteNumber(b.amount);
          return val !== null && val !== 0;
        }) ??
        balances[0];
      const balCurrencyCode =
        extractCode(matchedBal?.currency) ||
        netValue?.currency ||
        acct.net_value?.currency ||
        acct.balance?.total?.currency ||
        acct.balance?.cash?.currency;
      const currency: Currency =
        balCurrencyCode?.toUpperCase() === 'USD' || accountLabelUpper.includes('USD')
          ? 'USD'
          : 'CAD';

      let cashVal: number | null = null;
      if (balances.length > 0) {
        let sum = 0;
        let hasCashEntry = false;
        for (const b of balances) {
          const val = toFiniteNumber(b.cash) ?? toFiniteNumber(b.amount);
          if (val === null) continue;
          hasCashEntry = true;
          const entryCode = extractCode(b.currency)?.toUpperCase();
          if (entryCode === 'USD' && currency === 'CAD') {
            sum += val * fxRate;
          } else if (entryCode === 'CAD' && currency === 'USD') {
            sum += fxRate > 0 ? val / fxRate : val;
          } else {
            sum += val;
          }
        }
        cashVal = hasCashEntry ? sum : null;
      }
      if (cashVal === null) {
        cashVal = toFiniteNumber(acct.balance?.cash?.amount);
      }
      const netVal =
        toFiniteNumber(netValue?.amount) ??
        toFiniteNumber(acct.net_value?.amount) ??
        toFiniteNumber(acct.balance?.total?.amount);

      let storedBalance: number;
      if (accountClass === 'investment') {
        storedBalance = cashVal !== null ? round2(cashVal) : 0;
      } else if (accountClass === 'liability') {
        const liabilityVal = netVal ?? cashVal;
        storedBalance =
          liabilityVal !== null && liabilityVal !== 0 ? -Math.abs(round2(liabilityVal)) : 0;
      } else {
        const depositVal = cashVal ?? netVal;
        storedBalance = depositVal !== null ? round2(depositVal) : 0;
      }

      const institutionName = resolveAccountInstitution(acct) || primaryInst;
      const accountName =
        acct.display_name?.trim() || acct.name?.trim() || `${institutionName} ${subtype.toUpperCase()}`;
      const rawMaskSource = (acct.masked_account_number || acct.number || '').replace(
        /[^a-zA-Z0-9]/g,
        '',
      );
      const mask = rawMaskSource ? rawMaskSource.slice(-4) : null;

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
          SET connection_id = ?, institution = ?, name = ?, mask = ?, account_class = ?, subtype = ?, currency = ?, balance = ?, source = 'snaptrade', last_synced_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          connectionId,
          institutionName,
          accountName,
          mask,
          accountClass,
          subtype,
          currency,
          storedBalance,
          now,
          now,
          internalAccId,
        );
      } else {
        internalAccId = `acc-snap-${crypto.randomUUID()}`;
        db.prepare(`
          INSERT INTO accounts
            (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, credit_limit, apr, minimum_payment, is_hidden, source, last_synced_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, 'snaptrade', ?, ?, ?)
        `).run(
          internalAccId,
          workspace,
          connectionId,
          acct.id,
          institutionName,
          accountName,
          mask,
          accountClass,
          subtype,
          currency,
          storedBalance,
          now,
          now,
          now,
        );
      }

      extToInternalAcc.set(acct.id, { id: internalAccId, currency });
      syncedAccountIds.push(internalAccId);
      accountsSynced += 1;

      const syncedSymbols = new Set<string>();

      for (const pos of positions) {
        const units = toFiniteNumber(pos.units);
        if (units === null || units <= 0) continue;

        const norm = normalizeSnapTradePositionSymbol(pos);
        if (norm.isCashInstrument || !norm.symbol) continue;

        const posCurrency: Currency =
          extractCode(pos.currency)?.toUpperCase() === 'USD'
            ? 'USD'
            : extractCode(pos.currency)?.toUpperCase() === 'CAD'
              ? 'CAD'
              : norm.currency ?? currency;

        const posPrice = toFiniteNumber(pos.price);
        const avgCost = round4(
          toFiniteNumber(pos.average_purchase_price) ?? toFiniteNumber(pos.cost_basis) ?? posPrice ?? 0,
        );
        syncedSymbols.add(norm.symbol);

        const classified = classifySecurity(norm.symbol, norm.name, posCurrency, norm.typeCode);

        // Preserve existing user `target_weight`, `asset_class`, `sector`, `geography`, `annual_dividend_per_share`
        // unless `sector` is still 'Unclassified' / 'Other' / empty.
        const existingHolding = normalizeRow<{ id: string; sector: string }>(
          db
            .prepare(
              `SELECT id, sector FROM holdings WHERE workspace = ? AND account_id = ? AND symbol = ?`,
            )
            .get(workspace, internalAccId, norm.symbol) as Record<string, unknown> | undefined,
        );

        if (existingHolding) {
          const needsClassification =
            !existingHolding.sector ||
            existingHolding.sector === 'Unclassified' ||
            existingHolding.sector === 'Other';
          if (needsClassification) {
            db.prepare(`
              UPDATE holdings
              SET name = ?, quantity = ?, avg_cost = ?, currency = ?, asset_class = ?, sector = ?, geography = ?, source = 'snaptrade', updated_at = ?
              WHERE id = ?
            `).run(
              norm.name,
              units,
              avgCost,
              posCurrency,
              classified.assetClass,
              classified.sector,
              classified.geography,
              now,
              existingHolding.id,
            );
          } else {
            db.prepare(`
              UPDATE holdings
              SET name = ?, quantity = ?, avg_cost = ?, currency = ?, source = 'snaptrade', updated_at = ?
              WHERE id = ?
            `).run(norm.name, units, avgCost, posCurrency, now, existingHolding.id);
          }
        } else {
          db.prepare(`
            INSERT INTO holdings
              (id, workspace, account_id, symbol, name, quantity, avg_cost, currency, asset_class, sector, geography, target_weight, annual_dividend_per_share, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'snaptrade', ?, ?)
          `).run(
            `hold-snap-${crypto.randomUUID()}`,
            workspace,
            internalAccId,
            norm.symbol,
            norm.name,
            units,
            avgCost,
            posCurrency,
            classified.assetClass,
            classified.sector,
            classified.geography,
            now,
            now,
          );
        }

        // Seed quote only if missing in market_quotes
        if (posPrice !== null && posPrice > 0) {
          db.prepare(`
            INSERT OR IGNORE INTO market_quotes
              (symbol, name, price, previous_close, change_pct, currency, asset_type, source, fetched_at)
            VALUES (?, ?, ?, ?, 0, ?, 'equity', 'manual', ?)
          `).run(norm.symbol, norm.name, round2(posPrice), round2(posPrice), posCurrency, now);
        }

        holdingsSynced += 1;
      }

      // Remove holdings that are no longer held in this SnapTrade-synced account
      if (accountClass === 'investment' && positionsFetched) {
        const currentAccountHoldings = normalizeRows<{ id: string; symbol: string }>(
          db
            .prepare(
              `SELECT id, symbol FROM holdings WHERE workspace = ? AND account_id = ?`,
            )
            .all(workspace, internalAccId) as Record<string, unknown>[],
        );
        for (const h of currentAccountHoldings) {
          if (!syncedSymbols.has(h.symbol)) {
            db.prepare(`DELETE FROM holdings WHERE id = ?`).run(h.id);
          }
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
      const symbolInfo = act.instrument
        ? normalizeSnapTradeInstrument(act.instrument)
        : act.symbol
          ? normalizeSnapTradeSymbol(act.symbol)
          : null;
      const symbol = symbolInfo?.symbol || null;
      const rawAmount = toFiniteNumber(act.amount) ?? 0;
      const actType = mapSnapTradeActivityType(act.type, rawAmount);
      const parsedQty = toFiniteNumber(act.units) ?? toFiniteNumber(act.quantity);
      const quantity = parsedQty !== null ? Math.abs(parsedQty) : null;
      const price = toFiniteNumber(act.price);
      const fees = Math.abs(toFiniteNumber(act.fee) ?? toFiniteNumber(act.fees) ?? 0);
      const currencyCode =
        extractCode(act.currency) ||
        (act.priced_in?.kind === 'cash' ? act.priced_in.code?.trim() || null : null);
      const currency: Currency =
        currencyCode?.toUpperCase() === 'USD'
          ? 'USD'
          : currencyCode?.toUpperCase() === 'CAD'
            ? 'CAD'
            : symbolInfo?.currency ?? mappedAcc.currency;
      const description =
        act.description?.trim() || `${actType.toUpperCase()}${symbol ? ` ${symbol}` : ''}`;

      const extId =
        act.transaction_id?.trim() ||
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
        activitiesSynced += 1;
      }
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
    syncedAccountIds,
    pendingReviewCount: countPendingReviewForAccounts(db, workspace, syncedAccountIds),
    dateRange: null,
  };
}
