import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import { ensureSeeded } from '../server/src/db/seedDemo.js';
import { getVaultKey } from '../server/src/security/vault.js';
import {
  getDriveBackupStatus,
  isBackupMountAccessible,
  resolveBackupKeepCount,
  runDriveBackupNow,
  startAutoBackupScheduler,
} from '../server/src/services/autoBackup.js';
import type {
  DriveBackupRunResponse,
  DriveBackupStatusResponse,
} from '../shared/src/types/api.js';

const BACKUP_ENV_KEYS = [
  'MERIDIAN_BACKUP_DIR',
  'MERIDIAN_BACKUP_KEEP',
  'MERIDIAN_KEY_PATH',
  'MERIDIAN_DB_PATH',
] as const;

describe('External Drive Auto-Backup Service & Endpoints', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const tempDirs: string[] = [];
  const openDbs: DatabaseSync[] = [];

  function makeTempDir(prefix = 'meridian-auto-backup-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function openTrackedDb(dbPath: string): DatabaseSync {
    const db = openDatabase(dbPath);
    openDbs.push(db);
    return db;
  }

  beforeEach(() => {
    for (const key of BACKUP_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();

    for (const db of openDbs.splice(0, openDbs.length)) {
      try {
        db.close();
      } catch {
        // Ignore already closed DB
      }
    }

    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup errors
      }
    }

    for (const key of BACKUP_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  describe('Mount accessibility & keep-count clamping', () => {
    it('safely detects unmounted macOS /Volumes, Linux mount roots, Windows drives, and missing parents', () => {
      expect(isBackupMountAccessible('')).toBe(false);
      expect(isBackupMountAccessible('/Volumes')).toBe(false);
      expect(isBackupMountAccessible('/Volumes/MissingDrive')).toBe(false);
      expect(isBackupMountAccessible('/Volumes/MissingDrive/MeridianBackups')).toBe(false);
      expect(isBackupMountAccessible('/media/MissingDrive')).toBe(false);
      expect(isBackupMountAccessible('/mnt/MissingDrive')).toBe(false);

      if (process.platform !== 'win32') {
        expect(isBackupMountAccessible('Q:\\MeridianBackups')).toBe(false);
      }

      const mountRoot = makeTempDir();
      expect(isBackupMountAccessible(path.join(mountRoot, 'MeridianBackups'))).toBe(true);
      expect(
        isBackupMountAccessible(path.join(mountRoot, 'missing-parent', 'MeridianBackups')),
      ).toBe(false);

      // Existing directory is accessible
      const existingDir = path.join(mountRoot, 'ExistingBackupDir');
      fs.mkdirSync(existingDir);
      expect(isBackupMountAccessible(existingDir)).toBe(true);

      // Keep count clamping (1..90, default 14)
      expect(resolveBackupKeepCount()).toBe(14);
      expect(resolveBackupKeepCount(0)).toBe(1);
      expect(resolveBackupKeepCount(500)).toBe(90);
      process.env.MERIDIAN_BACKUP_KEEP = '7';
      expect(resolveBackupKeepCount()).toBe(7);
      process.env.MERIDIAN_BACKUP_KEEP = 'not-a-number';
      expect(resolveBackupKeepCount()).toBe(14);
    });
  });

  describe('runDriveBackupNow', () => {
    it('creates an atomic standalone SQLite snapshot, backs up vault key, and prunes beyond keepCount', () => {
      const tmpRoot = makeTempDir();
      const dbPath = path.join(tmpRoot, 'data', 'meridian.sqlite');
      const keyPath = path.join(tmpRoot, 'data', '.meridian-key');
      const driveRoot = path.join(tmpRoot, 'lacie-drive');
      const backupDir = path.join(driveRoot, 'MeridianBackups');
      fs.mkdirSync(driveRoot, { recursive: true });

      const db = openTrackedDb(dbPath);
      ensureSeeded(db);
      getVaultKey({ keyFilePath: keyPath });
      expect(fs.existsSync(keyPath)).toBe(true);

      // Run initial backup
      const firstRun = runDriveBackupNow(db, { backupDir, keepCount: 5, keyPath });
      expect(firstRun.ok).toBe(true);
      expect(firstRun.skipped).toBeUndefined();
      expect(firstRun.fileName).toMatch(/^meridian-backup-\d{4}-\d{2}-\d{2}-\d{6}(?:-\d{2})?\.sqlite$/);
      expect(firstRun.sizeBytes).toBeGreaterThan(0);
      expect(firstRun.createdAt).toBeTruthy();
      expect(firstRun.status.configured).toBe(true);
      expect(firstRun.status.driveMounted).toBe(true);
      expect(firstRun.status.backupCount).toBe(1);
      expect(firstRun.status.lastBackupFile).toBe(firstRun.fileName);

      // Snapshot opens cleanly standalone in DatabaseSync without WAL sidecars
      const snapshotPath = path.join(backupDir, firstRun.fileName!);
      expect(fs.existsSync(snapshotPath)).toBe(true);
      const snapshotDb = openTrackedDb(snapshotPath);
      const integrity = snapshotDb.prepare('PRAGMA integrity_check;').get() as {
        integrity_check: string;
      };
      expect(integrity.integrity_check).toBe('ok');
      const demoAccounts = snapshotDb
        .prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE workspace = 'demo'`)
        .get() as { cnt: number };
      expect(demoAccounts.cnt).toBe(9);
      snapshotDb.close();

      // Vault key backup exists and matches original byte-for-byte
      const backedUpKeyPath = path.join(backupDir, 'meridian-key.backup');
      expect(fs.existsSync(backedUpKeyPath)).toBe(true);
      expect(Buffer.compare(fs.readFileSync(backedUpKeyPath), fs.readFileSync(keyPath))).toBe(0);

      // Seed 3 synthetic older snapshots to verify pruning keeps keepCount newest files
      const nowSec = Math.floor(Date.now() / 1000);
      const olderNames = [
        { name: 'meridian-backup-2026-01-01-010000.sqlite', ageSec: 3000 },
        { name: 'meridian-backup-2026-01-02-010000.sqlite', ageSec: 2000 },
        { name: 'meridian-backup-2026-01-03-010000.sqlite', ageSec: 1000 },
      ];
      for (const item of olderNames) {
        const filePath = path.join(backupDir, item.name);
        fs.writeFileSync(filePath, 'placeholder');
        const ts = nowSec - item.ageSec;
        fs.utimesSync(filePath, ts, ts);
      }

      // Remove firstRun file or keep it — with 4 existing + 1 new = 5 files, keepCount=2 should keep newest 2
      const pruneRun = runDriveBackupNow(db, { backupDir, keepCount: 2, keyPath });
      expect(pruneRun.ok).toBe(true);
      expect(pruneRun.status.backupCount).toBe(2);
      expect(pruneRun.status.keepCount).toBe(2);

      const remainingSqlite = fs
        .readdirSync(backupDir)
        .filter((f) => f.endsWith('.sqlite'))
        .sort();
      expect(remainingSqlite).toHaveLength(2);
      expect(remainingSqlite).toContain(pruneRun.fileName);
      expect(remainingSqlite).toContain(firstRun.fileName);
      expect(remainingSqlite).not.toContain('meridian-backup-2026-01-01-010000.sqlite');
      expect(remainingSqlite).not.toContain('meridian-backup-2026-01-02-010000.sqlite');
      expect(remainingSqlite).not.toContain('meridian-backup-2026-01-03-010000.sqlite');
      expect(fs.existsSync(backedUpKeyPath)).toBe(true);
    });

    it('skips safely on DRIVE_NOT_MOUNTED, NOT_CONFIGURED, and IN_MEMORY_DB without creating fake folders', () => {
      const tmpRoot = makeTempDir();
      const dbPath = path.join(tmpRoot, 'meridian.sqlite');
      const db = openTrackedDb(dbPath);
      ensureSeeded(db);

      // NOT_CONFIGURED
      const notConfigured = runDriveBackupNow(db);
      expect(notConfigured.ok).toBe(false);
      expect(notConfigured.skipped).toBe(true);
      expect(notConfigured.reason).toBe('NOT_CONFIGURED');
      expect(notConfigured.status.configured).toBe(false);

      // DRIVE_NOT_MOUNTED on /Volumes/MissingDrive/...
      const missingMacDrive = runDriveBackupNow(db, {
        backupDir: '/Volumes/MissingDrive/MeridianBackups',
      });
      expect(missingMacDrive.ok).toBe(false);
      expect(missingMacDrive.skipped).toBe(true);
      expect(missingMacDrive.reason).toBe('DRIVE_NOT_MOUNTED');
      expect(missingMacDrive.status.configured).toBe(true);
      expect(missingMacDrive.status.driveMounted).toBe(false);
      expect(fs.existsSync('/Volumes/MissingDrive')).toBe(false);

      // DRIVE_NOT_MOUNTED on missing parent mount
      const missingParent = path.join(tmpRoot, 'unmounted-lacie', 'MeridianBackups');
      const missingParentRun = runDriveBackupNow(db, { backupDir: missingParent });
      expect(missingParentRun.ok).toBe(false);
      expect(missingParentRun.skipped).toBe(true);
      expect(missingParentRun.reason).toBe('DRIVE_NOT_MOUNTED');
      expect(fs.existsSync(path.join(tmpRoot, 'unmounted-parent'))).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, 'unmounted-lacie'))).toBe(false);

      // IN_MEMORY_DB
      const memDb = openTrackedDb(':memory:');
      const memRun = runDriveBackupNow(memDb, {
        backupDir: path.join(tmpRoot, 'MeridianBackups'),
      });
      expect(memRun.ok).toBe(false);
      expect(memRun.skipped).toBe(true);
      expect(memRun.reason).toBe('IN_MEMORY_DB');
    });

    it('runs automatic backup check 15s after boot when due and stops cleanly', () => {
      vi.useFakeTimers();

      const tmpRoot = makeTempDir();
      const dbPath = path.join(tmpRoot, 'meridian.sqlite');
      const keyPath = path.join(tmpRoot, '.meridian-key');
      const backupDir = path.join(tmpRoot, 'LaCieBackups');
      process.env.MERIDIAN_BACKUP_DIR = backupDir;
      process.env.MERIDIAN_BACKUP_KEEP = '4';
      process.env.MERIDIAN_KEY_PATH = keyPath;

      const db = openTrackedDb(dbPath);
      ensureSeeded(db);
      getVaultKey({ keyFilePath: keyPath });

      const scheduler = startAutoBackupScheduler(db);
      expect(getDriveBackupStatus().backupCount).toBe(0);

      vi.advanceTimersByTime(15_000);
      const statusAfterBoot = getDriveBackupStatus();
      expect(statusAfterBoot.backupCount).toBe(1);
      expect(statusAfterBoot.lastBackupFile).toBeTruthy();

      scheduler.stop();
    });
  });

  describe('System Drive Backup HTTP endpoints', () => {
    it('serves GET /api/system/backup/drive-status and POST /api/system/backup/drive-now', async () => {
      const tmpRoot = makeTempDir();
      const dbPath = path.join(tmpRoot, 'data', 'meridian.sqlite');
      const keyPath = path.join(tmpRoot, 'data', '.meridian-key');
      const backupDir = path.join(tmpRoot, 'external-lacie', 'MeridianBackups');
      fs.mkdirSync(path.dirname(backupDir), { recursive: true });

      const db = openTrackedDb(dbPath);
      const app = createApp(db);
      getVaultKey({ keyFilePath: keyPath });

      // 1. Unconfigured status + safe skip
      const unconfStatusRes = await request(app)
        .get('/api/system/backup/drive-status')
        .expect(200);
      const unconfStatus = unconfStatusRes.body as DriveBackupStatusResponse;
      expect(unconfStatus.configured).toBe(false);
      expect(unconfStatus.backupDir).toBeNull();
      expect(unconfStatus.driveMounted).toBe(false);
      expect(unconfStatus.backupCount).toBe(0);
      expect(unconfStatus.keepCount).toBe(14);

      const unconfRunRes = await request(app)
        .post('/api/system/backup/drive-now')
        .expect(200);
      const unconfRun = unconfRunRes.body as DriveBackupRunResponse;
      expect(unconfRun.ok).toBe(false);
      expect(unconfRun.skipped).toBe(true);
      expect(unconfRun.reason).toBe('NOT_CONFIGURED');

      // 2. Configured and mounted
      process.env.MERIDIAN_BACKUP_DIR = backupDir;
      process.env.MERIDIAN_BACKUP_KEEP = '3';
      process.env.MERIDIAN_KEY_PATH = keyPath;

      const mountedStatusRes = await request(app)
        .get('/api/system/backup/drive-status')
        .expect(200);
      const mountedStatus = mountedStatusRes.body as DriveBackupStatusResponse;
      expect(mountedStatus.configured).toBe(true);
      expect(mountedStatus.backupDir).toBe(backupDir);
      expect(mountedStatus.driveMounted).toBe(true);
      expect(mountedStatus.keepCount).toBe(3);
      expect(mountedStatus.backupCount).toBe(0);

      const runRes = await request(app)
        .post('/api/system/backup/drive-now')
        .expect(200);
      const runBody = runRes.body as DriveBackupRunResponse;
      expect(runBody.ok).toBe(true);
      expect(runBody.fileName).toMatch(/^meridian-backup-\d{4}-\d{2}-\d{2}-\d{6}/);
      expect(runBody.sizeBytes).toBeGreaterThan(0);
      expect(runBody.status.backupCount).toBe(1);
      expect(runBody.status.lastBackupFile).toBe(runBody.fileName);

      // Snapshot created via HTTP endpoint opens cleanly in DatabaseSync
      const snapshotDb = openTrackedDb(path.join(backupDir, runBody.fileName!));
      const row = snapshotDb
        .prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE workspace = 'demo'`)
        .get() as { cnt: number };
      expect(row.cnt).toBe(9);
      snapshotDb.close();

      expect(fs.existsSync(path.join(backupDir, 'meridian-key.backup'))).toBe(true);

      const postStatusRes = await request(app)
        .get('/api/system/backup/drive-status')
        .expect(200);
      const postStatus = postStatusRes.body as DriveBackupStatusResponse;
      expect(postStatus.backupCount).toBe(1);
      expect(postStatus.lastBackupFile).toBe(runBody.fileName);
      expect(postStatus.lastBackupAt).toBeTruthy();

      // 3. Respects PIN lock middleware when PIN is set
      await request(app).post('/api/system/pin/set').send({ pin: '4242' }).expect(200);
      await request(app).get('/api/system/backup/drive-status').expect(401);
      await request(app).post('/api/system/backup/drive-now').expect(401);
    });
  });
});
