import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow } from '../db/connection.js';
import { hashPin, verifySessionToken } from '../security/vault.js';

export const SESSION_COOKIE_NAME = 'meridian_session';

export interface AuthenticatedUser {
  id: string;
  username: string;
  displayName: string;
  recoveryPhone?: string | null;
  recoveryEmail?: string | null;
  dateOfBirth?: string | null;
  isAdmin: boolean;
  activeWorkspace: 'demo' | 'live';
  theme: 'light' | 'dark';
  privacyBlur: boolean;
  fxOverride: number | null;
  createdAt: string;
}

const requestUserRegistry = new WeakMap<Request, AuthenticatedUser | null>();

const PIN_EXEMPT_PATHS = new Set<string>([
  '/api/system/status',
  '/api/system/pin/unlock',
  '/api/system/auth/login',
  '/api/system/auth/register',
  '/api/system/auth/demo',
  '/api/system/auth/logout',
  '/api/system/auth/recover-username',
  '/api/system/auth/passkey/login/options',
  '/api/system/auth/passkey/login/verify',
  '/api/health',
]);

let cachedEnvPassword: string | null = null;
let cachedEnvPasswordHash: string | null = null;

function hashRawSecret(secret: string): string {
  if (secret.trim().length >= 4) {
    return hashPin(secret);
  }
  const salt = crypto.randomBytes(16);
  const n = 16384;
  const r = 8;
  const p = 1;
  const derived = crypto.scryptSync(secret, salt, 64, { N: n, r, p });
  return `scrypt$${n}$${r}$${p}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function isPasswordManagedByEnv(): boolean {
  const envPassword = process.env.MERIDIAN_PASSWORD;
  const envHash = process.env.MERIDIAN_PASSWORD_HASH;
  return Boolean(
    (envPassword && envPassword.trim() !== '') || (envHash && envHash.trim() !== ''),
  );
}

export function getAuthMode(): 'local' | 'cloud' {
  const mode = process.env.MERIDIAN_AUTH_MODE?.trim().toLowerCase();
  if (mode === 'cloud' || isPasswordManagedByEnv()) {
    return 'cloud';
  }
  return 'local';
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }

  return cookies;
}

export function attachCookiesMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const parsed = parseCookieHeader(req.headers.cookie);
  (req as Request & { cookies?: Record<string, string> }).cookies = parsed;
  next();
}

export function getStoredPinHash(db: DatabaseSync): string | null {
  const row = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'pin_hash'`).get() as
      | Record<string, unknown>
      | undefined,
  );
  if (!row || !row.value || row.value.trim() === '') {
    return null;
  }
  return row.value;
}

export function getEffectiveAuthHash(db: DatabaseSync): string | null {
  const envHash = process.env.MERIDIAN_PASSWORD_HASH?.trim();
  if (envHash) {
    return envHash;
  }

  const envPassword = process.env.MERIDIAN_PASSWORD;
  if (envPassword && envPassword.trim() !== '') {
    if (cachedEnvPassword !== envPassword || !cachedEnvPasswordHash) {
      cachedEnvPassword = envPassword;
      cachedEnvPasswordHash = hashRawSecret(envPassword);
    }
    return cachedEnvPasswordHash;
  }

  return getStoredPinHash(db);
}

export function hasUsers(db: DatabaseSync): boolean {
  const row = normalizeRow<{ cnt: number }>(
    db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as Record<string, unknown> | undefined,
  );
  return Boolean(row && Number(row.cnt) > 0);
}

export function getAuthenticatedUser(req: Request, db: DatabaseSync): AuthenticatedUser | null {
  if (requestUserRegistry.has(req)) {
    return requestUserRegistry.get(req) ?? null;
  }

  const reqWithCookies = req as Request & { cookies?: Record<string, string> };
  const cookies = reqWithCookies.cookies ?? parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) {
    requestUserRegistry.set(req, null);
    return null;
  }

  const verified = verifySessionToken(token);
  if (!verified.valid || !verified.userId) {
    requestUserRegistry.set(req, null);
    return null;
  }

  const row = normalizeRow<Record<string, unknown>>(
    db
      .prepare(
        `SELECT id, username, display_name, recovery_phone, recovery_email, date_of_birth, is_admin,
                active_workspace, theme, privacy_blur, fx_override, created_at
         FROM users WHERE id = ?`,
      )
      .get(verified.userId) as Record<string, unknown> | undefined,
  );

  if (!row) {
    requestUserRegistry.set(req, null);
    return null;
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

  requestUserRegistry.set(req, user);
  return user;
}

export function getRequestUser(req: Request): AuthenticatedUser | null {
  return requestUserRegistry.get(req) ?? null;
}

export function isAuthBootstrapRequired(db: DatabaseSync): boolean {
  if (hasUsers(db)) {
    return false;
  }
  return getAuthMode() === 'cloud' && getEffectiveAuthHash(db) === null;
}

export function isDemoGuestSession(req: Request): boolean {
  const reqWithCookies = req as Request & { cookies?: Record<string, string> };
  const cookies = reqWithCookies.cookies ?? parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) {
    return false;
  }
  const verified = verifySessionToken(token);
  return verified.valid && verified.scope === 'demo-guest';
}

const DEMO_RESTRICTED_PREFIXES = [
  '/api/system/users',
  '/api/system/pin/',
  '/api/system/auth/passkey',
  '/api/system/backup/drive',
  '/api/system/backup/sqlite',
  '/api/system/backup/import',
  '/api/connections/credentials',
];

export function isRequestPinUnlocked(req: Request, db: DatabaseSync): boolean {
  if (isDemoGuestSession(req)) {
    return true;
  }

  if (hasUsers(db)) {
    return getAuthenticatedUser(req, db) !== null;
  }

  if (getAuthMode() === 'cloud') {
    if (isAuthBootstrapRequired(db)) {
      return false;
    }
  } else {
    const pinHash = getEffectiveAuthHash(db);
    if (!pinHash) {
      return true;
    }
  }

  const reqWithCookies = req as Request & { cookies?: Record<string, string> };
  const cookies = reqWithCookies.cookies ?? parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) {
    return false;
  }

  return verifySessionToken(token).valid;
}

function normalizeRequestPath(req: Request): string {
  const raw = (req.originalUrl || req.url || req.path || '').split('?')[0];
  if (raw.length > 1 && raw.endsWith('/')) {
    return raw.slice(0, -1);
  }
  return raw;
}

export function pinAuth(db: DatabaseSync) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const fullPath = normalizeRequestPath(req);
    if (!fullPath.startsWith('/api/') && fullPath !== '/api') {
      next();
      return;
    }

    // Populate requestUserRegistry if a valid user session cookie is present
    getAuthenticatedUser(req, db);

    if (PIN_EXEMPT_PATHS.has(fullPath)) {
      next();
      return;
    }

    if (fullPath === '/api/system/pin/set' && isAuthBootstrapRequired(db)) {
      next();
      return;
    }

    if (!isRequestPinUnlocked(req, db)) {
      res.status(401).json({ error: 'PIN_LOCKED' });
      return;
    }

    if (
      isDemoGuestSession(req) &&
      DEMO_RESTRICTED_PREFIXES.some((prefix) => fullPath.startsWith(prefix))
    ) {
      res.status(403).json({
        error: 'DEMO_RESTRICTED',
        message: 'Sign in to a personal profile to access this action.',
      });
      return;
    }

    next();
  };
}
