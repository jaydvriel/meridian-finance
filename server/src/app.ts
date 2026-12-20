import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { ZodError } from 'zod';
import { ensureSeeded } from './db/seedDemo.js';
import { attachCookiesMiddleware, getAuthMode, pinAuth } from './middleware/pinAuth.js';
import { isHttpsRequest, securityHeadersMiddleware } from './middleware/securityHeaders.js';
import { createAccountsRouter } from './routes/accounts.js';
import { createBudgetRouter } from './routes/budget.js';
import { createConnectionsRouter } from './routes/connections.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createInvestmentsRouter } from './routes/investments.js';
import { createStocksRouter } from './routes/stocks.js';
import { createPlannerRouter } from './routes/planner.js';
import { HttpError, createSystemRouter } from './routes/system.js';
import { createTransactionsRouter } from './routes/transactions.js';

function resolveClientDistDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'dist/client'),
    path.resolve(import.meta.dirname, '../../dist/client'),
    path.resolve(import.meta.dirname, '../client'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function parseAllowedOrigins(raw: string | undefined): Set<string> | null {
  if (!raw || raw.trim() === '') {
    return null;
  }
  const entries = raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
  return entries.length > 0 ? new Set(entries) : null;
}

function isPrivateOrLocalOrigin(originUrl: string): boolean {
  try {
    const parsed = new URL(originUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
    if (h.endsWith('.ts.net') || h.endsWith('.local')) return true;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!ipv4) return false;
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
    return false;
  } catch {
    return false;
  }
}

function isRequestOriginAllowed(req: Request, rawOrigin: string): boolean {
  const normalizedOrigin = rawOrigin.trim().replace(/\/+$/, '');
  const host = req.headers.host;
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  if (host && normalizedOrigin === `${proto}://${host}`) {
    return true;
  }
  const allowedOrigins = parseAllowedOrigins(process.env.MERIDIAN_ALLOWED_ORIGINS);
  if (allowedOrigins) {
    return allowedOrigins.has(normalizedOrigin);
  }
  return isPrivateOrLocalOrigin(normalizedOrigin);
}

export function createApp(db: DatabaseSync): express.Express {
  ensureSeeded(db);

  const app = express();
  app.disable('x-powered-by');

  if (
    process.env.MERIDIAN_TRUST_PROXY === 'true' ||
    getAuthMode() === 'cloud' ||
    process.env.NODE_ENV === 'production'
  ) {
    app.set('trust proxy', 1);
  }

  app.use(securityHeadersMiddleware);

  app.use(
    cors<Request>((req, callback) => {
      const requestOrigin = req.headers.origin;
      if (!requestOrigin) {
        callback(null, { origin: true, credentials: true });
        return;
      }
      callback(null, {
        origin: isRequestOriginAllowed(req, requestOrigin),
        credentials: true,
      });
    }),
  );
  app.use(express.json({ limit: '15mb' }));
  app.use(attachCookiesMiddleware);

  // Explicit CSRF Origin check for state-changing API requests
  app.use('/api', (req, res, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    const requestOrigin = req.headers.origin;
    if (typeof requestOrigin === 'string' && requestOrigin.trim() !== '') {
      if (!isRequestOriginAllowed(req, requestOrigin)) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Cross-origin state-changing request rejected.',
          },
        });
        return;
      }
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.use('/api', pinAuth(db));

  app.use('/api/system', createSystemRouter(db));
  app.use('/api/dashboard', createDashboardRouter(db));
  app.use('/api/accounts', createAccountsRouter(db));
  app.use('/api/transactions', createTransactionsRouter(db));
  app.use('/api/budget', createBudgetRouter(db));
  app.use('/api/investments', createInvestmentsRouter(db));
  app.use('/api/stocks', createStocksRouter(db));
  app.use('/api/planner', createPlannerRouter(db));
  app.use('/api/connections', createConnectionsRouter(db));

  // Unmatched /api/* routes return structured JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'API route not found' });
  });

  // Serve built client static assets & SPA fallback when dist/client/index.html exists
  const clientDistDir = resolveClientDistDir();
  if (clientDistDir) {
    const indexHtmlPath = path.join(clientDistDir, 'index.html');
    app.use(
      express.static(clientDistDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'sw.js') {
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Service-Worker-Allowed', '/');
          } else if (base === 'manifest.webmanifest') {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: err.issues
          .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
          .join('; '),
        details: err.issues,
      });
      return;
    }

    if (err instanceof HttpError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as unknown as { status?: unknown }).status === 400
    ) {
      res.status(400).json({
        error: 'INVALID_JSON',
        message: 'Malformed JSON request payload',
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[meridian-server]', err);
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message,
    });
  });

  return app;
}
