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
      const allowedOrigins = parseAllowedOrigins(process.env.MERIDIAN_ALLOWED_ORIGINS);
      if (!allowedOrigins) {
        callback(null, { origin: true, credentials: true });
        return;
      }

      const requestOrigin = req.headers.origin;
      if (!requestOrigin) {
        callback(null, { origin: true, credentials: true });
        return;
      }

      const normalizedOrigin = requestOrigin.trim().replace(/\/+$/, '');
      const host = req.headers.host;
      const proto = isHttpsRequest(req) ? 'https' : 'http';
      const isSameOrigin = Boolean(host && normalizedOrigin === `${proto}://${host}`);

      callback(null, {
        origin: isSameOrigin || allowedOrigins.has(normalizedOrigin),
        credentials: true,
      });
    }),
  );
  app.use(express.json({ limit: '15mb' }));
  app.use(attachCookiesMiddleware);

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
