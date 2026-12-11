import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow } from '../db/connection.js';
import { verifySessionToken } from '../security/vault.js';

export const SESSION_COOKIE_NAME = 'meridian_session';

const PIN_EXEMPT_PATHS = new Set<string>([
  '/api/system/status',
  '/api/system/pin/unlock',
  '/api/health',
]);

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

export function isRequestPinUnlocked(req: Request, db: DatabaseSync): boolean {
  const pinHash = getStoredPinHash(db);
  if (!pinHash) {
    return true;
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

    if (PIN_EXEMPT_PATHS.has(fullPath)) {
      next();
      return;
    }

    if (!isRequestPinUnlocked(req, db)) {
      res.status(401).json({ error: 'PIN_LOCKED' });
      return;
    }

    next();
  };
}
