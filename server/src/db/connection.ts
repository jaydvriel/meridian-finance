import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPathRegistry = new WeakMap<DatabaseSync, string>();
const txDepthRegistry = new WeakMap<DatabaseSync, number>();

export function resolveDatabasePath(dbPath?: string): string {
  const target = dbPath ?? process.env.MERIDIAN_DB_PATH;
  if (!target || target.trim() === '') {
    return path.resolve(process.cwd(), 'data/meridian.sqlite');
  }
  if (target === ':memory:') {
    return ':memory:';
  }
  return path.resolve(target);
}

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolved = resolveDatabasePath(dbPath);
  const isMemory = resolved === ':memory:';

  if (!isMemory) {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new DatabaseSync(resolved, { timeout: 5000 });
  dbPathRegistry.set(db, resolved);
  txDepthRegistry.set(db, 0);

  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  return db;
}

export function getDatabasePath(db: DatabaseSync): string | undefined {
  return dbPathRegistry.get(db);
}

export function isInMemoryDatabase(db: DatabaseSync): boolean {
  return dbPathRegistry.get(db) === ':memory:';
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepthRegistry.get(db) ?? 0;
  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT meridian_sp_${depth}`);
  }
  txDepthRegistry.set(db, depth + 1);

  try {
    const result = fn();
    if (depth === 0) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT meridian_sp_${depth}`);
    }
    return result;
  } catch (error) {
    if (depth === 0) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore secondary rollback error
      }
    } else {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT meridian_sp_${depth}`);
        db.exec(`RELEASE SAVEPOINT meridian_sp_${depth}`);
      } catch {
        // Ignore secondary savepoint rollback error
      }
    }
    throw error;
  } finally {
    txDepthRegistry.set(db, depth);
  }
}

export function normalizeRow<T = Record<string, unknown>>(row: Record<string, unknown>): T;
export function normalizeRow<T = Record<string, unknown>>(
  row: Record<string, unknown> | undefined | null,
): T | null;
export function normalizeRow<T = Record<string, unknown>>(
  row: Record<string, unknown> | undefined | null,
): T | null {
  if (!row) {
    return null;
  }
  return { ...row } as T;
}

export function normalizeRows<T = Record<string, unknown>>(
  rows: ReadonlyArray<Record<string, unknown>>,
): T[] {
  return rows.map((row) => ({ ...row }) as T);
}
