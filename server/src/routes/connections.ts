import type { DatabaseSync } from 'node:sqlite';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import {
  ConnectorError,
  createLinkToken,
  exchangePublicToken,
  getCredentialsStatus,
  saveApiCredentials,
  syncPlaidConnection,
} from '../services/plaidService.js';
import {
  createSnapTradePortalUrl,
  syncSnapTradeAccount,
} from '../services/snaptradeService.js';
import {
  getAutoSyncStatus,
  runAutoSyncNow,
  updateAutoSyncConfig,
} from '../services/autoSync.js';
import { confirmImport, previewImport } from '../services/importers/index.js';
import { getAuthenticatedUser, hasUsers } from '../middleware/pinAuth.js';
import { resolveWorkspace } from './system.js';
import type {
  ConnectionsListResponse,
  ImportConfirmRequest,
} from '@shared/types/api';
import type {
  ConnectionItem,
  ConnectionProvider,
  ConnectionStatus,
  Workspace,
} from '@shared/types/finance';

interface ConnectionDbRow {
  id: string;
  workspace: Workspace;
  provider: ConnectionProvider;
  institution_name: string;
  institution_id: string | null;
  status: ConnectionStatus;
  last_sync_at: string | null;
  last_error: string | null;
  account_count: number;
  created_at: string;
  updated_at: string;
}

const SaveCredentialsSchema = z.object({
  plaidClientId: z.string().optional(),
  plaidSecret: z.string().optional(),
  plaidEnv: z.enum(['sandbox', 'development', 'production']).optional(),
  snaptradeClientId: z.string().optional(),
  snaptradeConsumerKey: z.string().optional(),
});

const PlaidLinkTokenSchema = z.object({
  mode: z.enum(['connect', 'update']),
  connectionId: z.string().min(1).optional(),
});

const PlaidExchangeSchema = z.object({
  publicToken: z.string().min(1),
  institutionId: z.string().optional(),
  institutionName: z.string().optional(),
});

const SnapTradePortalUrlSchema = z.object({
  broker: z.string().optional(),
  connectionPortalVersion: z.string().optional(),
});

const UpdateAutoSyncSchema = z.object({
  enabled: z.boolean().optional(),
  intervalHours: z.number().int().min(1).max(168).optional(),
});

const ImportPreviewSchema = z.object({
  content: z.string().min(1),
  fileName: z.string().optional(),
  sourceType: z.enum(['nbc_csv', 'nbc_ofx', 'nbdb_csv', 'generic_csv']).optional(),
  accountId: z.string().nullable().optional(),
});

const ImportRowSchema = z.object({
  rowIndex: z.number(),
  date: z.string().min(1),
  description: z.string(),
  merchant: z.string(),
  amount: z.number(),
  currency: z.enum(['CAD', 'USD']),
  category: z.string(),
  bucket: z.enum(['needs', 'wants', 'savings', 'income', 'transfer']),
  isTransfer: z.boolean(),
  duplicateOfId: z.string().nullable(),
  isDuplicate: z.boolean(),
  selected: z.boolean(),
  activityType: z
    .enum(['buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'fee', 'interest', 'split'])
    .nullable()
    .optional(),
  symbol: z.string().nullable().optional(),
  quantity: z.number().nullable().optional(),
  price: z.number().nullable().optional(),
});

const ImportConfirmSchema = z.object({
  accountId: z.string().min(1),
  sourceType: z.enum(['nbc_csv', 'nbc_ofx', 'nbdb_csv', 'generic_csv']),
  rows: z.array(ImportRowSchema),
  skipDuplicates: z.boolean().optional(),
});

function handleError(res: Response, err: unknown): void {
  if (err instanceof ConnectorError) {
    res.status(err.statusCode).json({ error: err.code, message: err.message });
    return;
  }
  if (err instanceof Error) {
    const status = err.message.includes('not found') ? 404 : 400;
    res.status(status).json({ error: 'CONNECTION_ERROR', message: err.message });
    return;
  }
  res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected error' });
}

function parseBody<T>(schema: z.ZodType<T>, req: Request, res: Response): T | null {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
    });
    return null;
  }
  return result.data;
}

export function createConnectionsRouter(db: DatabaseSync): Router {
  const router = Router();

  // GET /api/connections
  router.get('/', (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const accRows = normalizeRows<{ id: string; connection_id: string }>(
        db
          .prepare(
            `SELECT id, connection_id
             FROM accounts
             WHERE workspace = ? AND connection_id IS NOT NULL
             ORDER BY created_at ASC, id ASC`,
          )
          .all(workspace) as Record<string, unknown>[],
      );
      const accountIdsByConn = new Map<string, string[]>();
      for (const acc of accRows) {
        const list = accountIdsByConn.get(acc.connection_id) ?? [];
        list.push(acc.id);
        accountIdsByConn.set(acc.connection_id, list);
      }

      const rows = normalizeRows<ConnectionDbRow>(
        db
          .prepare(`
            SELECT
              c.id,
              c.workspace,
              c.provider,
              c.institution_name,
              c.institution_id,
              c.status,
              c.last_sync_at,
              c.last_error,
              c.created_at,
              c.updated_at,
              COUNT(a.id) AS account_count
            FROM connections c
            LEFT JOIN accounts a ON a.connection_id = c.id
            WHERE c.workspace = ?
            GROUP BY c.id
            ORDER BY c.created_at DESC
          `)
          .all(workspace) as Record<string, unknown>[],
      );

      const connections: ConnectionItem[] = rows.map((r) => ({
        id: r.id,
        workspace: r.workspace,
        provider: r.provider,
        institutionName: r.institution_name,
        institutionId: r.institution_id,
        status: r.status,
        lastSyncAt: r.last_sync_at,
        lastError: r.last_error,
        accountCount: Number(r.account_count ?? 0),
        accountIds: accountIdsByConn.get(r.id) ?? [],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));

      const payload: ConnectionsListResponse = {
        connections,
        credentials: getCredentialsStatus(db),
      };
      res.json(payload);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/credentials
  router.post('/credentials', (req, res) => {
    try {
      if (hasUsers(db)) {
        const user = getAuthenticatedUser(req, db);
        if (!user?.isAdmin) {
          res.status(403).json({
            error: 'FORBIDDEN',
            message: 'Only administrators can update API credentials.',
          });
          return;
        }
      }
      const parsed = parseBody(SaveCredentialsSchema, req, res);
      if (!parsed) return;
      const status = saveApiCredentials(db, parsed);
      res.json(status);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/plaid/link-token
  router.post('/plaid/link-token', async (req, res) => {
    try {
      const parsed = parseBody(PlaidLinkTokenSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      const response = await createLinkToken(db, { ...parsed, workspace });
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/plaid/exchange
  router.post('/plaid/exchange', async (req, res) => {
    try {
      const parsed = parseBody(PlaidExchangeSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      const fxOverride = getAuthenticatedUser(req, db)?.fxOverride;
      const response = await exchangePublicToken(db, { ...parsed, workspace, fxOverride });
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/plaid/:id/sync
  router.post('/plaid/:id/sync', async (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const fxOverride = getAuthenticatedUser(req, db)?.fxOverride;
      const connId = String(req.params.id);
      const existing = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM connections WHERE id = ? AND workspace = ? AND provider = 'plaid'`)
          .get(connId, workspace) as Record<string, unknown> | undefined,
      );
      if (!existing) {
        res.status(404).json({ error: 'CONNECTION_NOT_FOUND', message: 'Plaid connection not found.' });
        return;
      }
      const response = await syncPlaidConnection(db, connId, { fxOverride });
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/snaptrade/portal-url
  router.post('/snaptrade/portal-url', async (req, res) => {
    try {
      const parsed = parseBody(SnapTradePortalUrlSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      const response = await createSnapTradePortalUrl(db, workspace, parsed);
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/snaptrade/sync
  router.post('/snaptrade/sync', async (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const fxOverride = getAuthenticatedUser(req, db)?.fxOverride;
      const response = await syncSnapTradeAccount(db, workspace, { fxOverride });
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/import/preview
  router.post('/import/preview', (req, res) => {
    try {
      const parsed = parseBody(ImportPreviewSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      const response = previewImport(db, workspace, parsed);
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/import/confirm
  router.post('/import/confirm', (req, res) => {
    try {
      const parsed = parseBody(ImportConfirmSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      const fxOverride = getAuthenticatedUser(req, db)?.fxOverride;
      const confirmReq: ImportConfirmRequest = {
        accountId: parsed.accountId,
        sourceType: parsed.sourceType,
        rows: parsed.rows,
        skipDuplicates: parsed.skipDuplicates,
      };
      const response = confirmImport(db, workspace, confirmReq, { fxOverride });
      res.json(response);
    } catch (err) {
      handleError(res, err);
    }
  });

  // GET /api/connections/auto-sync
  router.get('/auto-sync', (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      res.json(getAutoSyncStatus(db, workspace));
    } catch (err) {
      handleError(res, err);
    }
  });

  // PATCH /api/connections/auto-sync
  router.patch('/auto-sync', (req, res) => {
    try {
      const parsed = parseBody(UpdateAutoSyncSchema, req, res);
      if (!parsed) return;
      const workspace = resolveWorkspace(db, req);
      res.json(updateAutoSyncConfig(db, parsed, workspace));
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/connections/auto-sync/run
  router.post('/auto-sync/run', async (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const fxOverride = getAuthenticatedUser(req, db)?.fxOverride;
      const result = await runAutoSyncNow(db, { workspace, fxOverride });
      res.json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // DELETE /api/connections/:id
  router.delete('/:id', (req, res) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const connId = String(req.params.id);
      const existing = normalizeRow<{ id: string }>(
        db
          .prepare(`SELECT id FROM connections WHERE id = ? AND workspace = ?`)
          .get(connId, workspace) as Record<string, unknown> | undefined,
      );
      if (!existing) {
        res.status(404).json({ error: 'CONNECTION_NOT_FOUND', message: 'Connection not found.' });
        return;
      }

      const now = new Date().toISOString();
      runInTransaction(db, () => {
        db.prepare(`
          UPDATE accounts
          SET connection_id = NULL,
              source = CASE WHEN source IN ('plaid', 'snaptrade') THEN 'manual' ELSE source END,
              updated_at = ?
          WHERE connection_id = ? AND workspace = ?
        `).run(now, connId, workspace);

        db.prepare(`DELETE FROM connections WHERE id = ? AND workspace = ?`).run(connId, workspace);
      });

      res.json({ ok: true, id: connId });
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
