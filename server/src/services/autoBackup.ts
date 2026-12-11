import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isInMemoryDatabase } from '../db/connection.js';
import type { DriveBackupRunResponse, DriveBackupStatusResponse } from '@shared/types/api';

const DEFAULT_KEEP_COUNT = 14;
const MIN_KEEP_COUNT = 1;
const MAX_KEEP_COUNT = 90;
const INITIAL_BOOT_DELAY_MS = 15_000;
const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STALE_BACKUP_THRESHOLD_MS = 20 * 60 * 60 * 1000;
const BACKUP_FILENAME_RE = /^meridian-backup-.*\.sqlite$/;
const DIRECT_MOUNT_PARENTS = new Set(['/', '/Volumes', '/media', '/mnt', '/run/media']);

export interface RunDriveBackupOptions {
  backupDir?: string;
  keepCount?: number;
  keyPath?: string;
}

export interface AutoBackupSchedulerHandle {
  stop: () => void;
}

interface BackupFileEntry {
  name: string;
  fullPath: string;
  mtimeMs: number;
  sizeBytes: number;
}

function isExistingDirectory(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

export function resolveBackupDir(override?: string | null): string | null {
  const raw = override !== undefined ? override : process.env.MERIDIAN_BACKUP_DIR;
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveBackupKeepCount(override?: number): number {
  const raw = override !== undefined ? override : process.env.MERIDIAN_BACKUP_KEEP;
  if (raw === undefined || raw === null) {
    return DEFAULT_KEEP_COUNT;
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return DEFAULT_KEEP_COUNT;
  }
  const parsed = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isFinite(parsed)) {
    return DEFAULT_KEEP_COUNT;
  }
  return Math.min(MAX_KEEP_COUNT, Math.max(MIN_KEEP_COUNT, Math.trunc(parsed)));
}

export function isBackupMountAccessible(backupDir: string): boolean {
  const trimmed = backupDir.trim();
  if (!trimmed) {
    return false;
  }

  // macOS volume paths: /Volumes/<VolName>(/...)
  const posixNormalized = trimmed.replace(/\/+$/, '') || '/';
  if (posixNormalized === '/Volumes') {
    return false;
  }
  const macVolumeMatch = /^\/Volumes\/([^/]+)(?:\/.*)?$/.exec(posixNormalized);
  if (macVolumeMatch) {
    const volName = macVolumeMatch[1];
    if (!volName || volName === '.' || volName === '..') {
      return false;
    }
    const volumeRoot = `/Volumes/${volName}`;
    if (!isExistingDirectory(volumeRoot)) {
      return false;
    }
    if (fs.existsSync(posixNormalized)) {
      return isExistingDirectory(posixNormalized);
    }
    return true;
  }

  // Windows drive-letter paths: C:\... or E:\...
  const winDriveMatch = /^([A-Za-z]:)(?:[\\/]|$)/.exec(trimmed);
  if (winDriveMatch) {
    const driveRoot = `${winDriveMatch[1]}\\`;
    if (!isExistingDirectory(driveRoot)) {
      return false;
    }
    if (fs.existsSync(trimmed)) {
      return isExistingDirectory(trimmed);
    }
    return true;
  }

  const resolved = path.resolve(trimmed);
  if (fs.existsSync(resolved)) {
    return isExistingDirectory(resolved);
  }

  const parent = path.dirname(resolved);
  const normalizedParent = parent.replace(/\/+$/, '') || '/';
  if (DIRECT_MOUNT_PARENTS.has(normalizedParent)) {
    return false;
  }

  return isExistingDirectory(parent);
}

function listBackupFiles(backupDir: string): BackupFileEntry[] {
  if (!isExistingDirectory(backupDir)) {
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(backupDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: BackupFileEntry[] = [];
  for (const entry of entries) {
    if (!BACKUP_FILENAME_RE.test(entry.name)) {
      continue;
    }
    const fullPath = path.join(backupDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile()) {
        files.push({
          name: entry.name,
          fullPath,
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        });
      }
    } catch {
      // Ignore unreadable or disappearing file
    }
  }

  files.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) {
      return b.mtimeMs - a.mtimeMs;
    }
    const aStem = a.name.replace(/\.sqlite$/, '');
    const bStem = b.name.replace(/\.sqlite$/, '');
    return bStem.localeCompare(aStem);
  });

  return files;
}

export function getDriveBackupStatus(
  backupDirOverride?: string | null,
  keepCountOverride?: number,
): DriveBackupStatusResponse {
  const backupDir = resolveBackupDir(backupDirOverride);
  const configured = backupDir !== null;
  const keepCount = resolveBackupKeepCount(keepCountOverride);
  const driveMounted = configured ? isBackupMountAccessible(backupDir) : false;

  const files = configured && driveMounted ? listBackupFiles(backupDir) : [];
  const latest = files[0] ?? null;

  return {
    configured,
    backupDir,
    driveMounted,
    lastBackupAt: latest ? new Date(latest.mtimeMs).toISOString() : null,
    lastBackupFile: latest ? latest.name : null,
    backupCount: files.length,
    keepCount,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatBackupTimestamp(now: Date): string {
  const yyyy = now.getFullYear();
  const mm = pad2(now.getMonth() + 1);
  const dd = pad2(now.getDate());
  const hh = pad2(now.getHours());
  const min = pad2(now.getMinutes());
  const ss = pad2(now.getSeconds());
  return `${yyyy}-${mm}-${dd}-${hh}${min}${ss}`;
}

function allocateBackupFileName(backupDir: string, now: Date = new Date()): string {
  const stamp = formatBackupTimestamp(now);
  const baseName = `meridian-backup-${stamp}.sqlite`;
  if (!fs.existsSync(path.join(backupDir, baseName))) {
    return baseName;
  }
  for (let seq = 2; seq <= 999; seq += 1) {
    const candidate = `meridian-backup-${stamp}-${pad2(seq)}.sqlite`;
    if (!fs.existsSync(path.join(backupDir, candidate))) {
      return candidate;
    }
  }
  return `meridian-backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.sqlite`;
}

function resolveSourceKeyPath(keyPathOverride?: string): string {
  if (keyPathOverride && keyPathOverride.trim() !== '') {
    return path.resolve(keyPathOverride.trim());
  }
  if (process.env.MERIDIAN_KEY_PATH && process.env.MERIDIAN_KEY_PATH.trim() !== '') {
    return path.resolve(process.env.MERIDIAN_KEY_PATH.trim());
  }
  return path.resolve(process.cwd(), 'data/.meridian-key');
}

function backupVaultKeyIfPresent(backupDir: string, keyPathOverride?: string): void {
  const sourceKeyPath = resolveSourceKeyPath(keyPathOverride);
  try {
    if (!fs.existsSync(sourceKeyPath) || !fs.statSync(sourceKeyPath).isFile()) {
      return;
    }
  } catch {
    return;
  }

  const targetKeyPath = path.join(backupDir, 'meridian-key.backup');
  if (path.resolve(sourceKeyPath) === path.resolve(targetKeyPath)) {
    return;
  }

  const sourceBuf = fs.readFileSync(sourceKeyPath);
  if (fs.existsSync(targetKeyPath)) {
    try {
      const existingBuf = fs.readFileSync(targetKeyPath);
      if (Buffer.compare(sourceBuf, existingBuf) === 0) {
        return;
      }
    } catch {
      // Rewrite if unreadable
    }
  }

  const stagingKeyPath = path.join(
    backupDir,
    `.tmp-meridian-key.${crypto.randomBytes(4).toString('hex')}`,
  );
  try {
    fs.copyFileSync(sourceKeyPath, stagingKeyPath);
    fs.renameSync(stagingKeyPath, targetKeyPath);
    try {
      fs.chmodSync(targetKeyPath, 0o600);
    } catch {
      // Best-effort chmod (exFAT/FAT32/Windows may not support POSIX mode bits)
    }
  } finally {
    if (fs.existsSync(stagingKeyPath)) {
      try {
        fs.unlinkSync(stagingKeyPath);
      } catch {
        // Ignore staging cleanup error
      }
    }
  }
}

export function runDriveBackupNow(
  db: DatabaseSync,
  options: RunDriveBackupOptions = {},
): DriveBackupRunResponse {
  const backupDir = resolveBackupDir(options.backupDir);
  const keepCount = resolveBackupKeepCount(options.keepCount);

  if (!backupDir) {
    return {
      ok: false,
      skipped: true,
      reason: 'NOT_CONFIGURED',
      status: getDriveBackupStatus(options.backupDir ?? null, keepCount),
    };
  }

  if (isInMemoryDatabase(db)) {
    return {
      ok: false,
      skipped: true,
      reason: 'IN_MEMORY_DB',
      status: getDriveBackupStatus(backupDir, keepCount),
    };
  }

  if (!isBackupMountAccessible(backupDir)) {
    return {
      ok: false,
      skipped: true,
      reason: 'DRIVE_NOT_MOUNTED',
      status: getDriveBackupStatus(backupDir, keepCount),
    };
  }

  fs.mkdirSync(backupDir, { recursive: true });

  const tempVacuumFile = path.join(
    os.tmpdir(),
    `meridian-drive-vacuum-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.sqlite`,
  );
  const fileName = allocateBackupFileName(backupDir);
  const targetPath = path.join(backupDir, fileName);
  const stagingPath = path.join(
    backupDir,
    `.tmp-${fileName}.${crypto.randomBytes(4).toString('hex')}`,
  );

  try {
    const escapedTemp = tempVacuumFile.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedTemp}'`);
    fs.copyFileSync(tempVacuumFile, stagingPath);
    fs.renameSync(stagingPath, targetPath);

    backupVaultKeyIfPresent(backupDir, options.keyPath);

    const files = listBackupFiles(backupDir);
    for (const stale of files.slice(keepCount)) {
      try {
        fs.unlinkSync(stale.fullPath);
      } catch {
        // Ignore individual prune error
      }
    }

    const stat = fs.statSync(targetPath);
    const status = getDriveBackupStatus(backupDir, keepCount);

    return {
      ok: true,
      fileName,
      sizeBytes: stat.size,
      createdAt: new Date(stat.mtimeMs).toISOString(),
      status,
    };
  } finally {
    for (const candidate of [tempVacuumFile, stagingPath]) {
      if (fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {
          // Ignore cleanup error
        }
      }
    }
  }
}

export function startAutoBackupScheduler(db: DatabaseSync): AutoBackupSchedulerHandle {
  const backupDir = resolveBackupDir();
  if (!backupDir || isInMemoryDatabase(db)) {
    return { stop: () => {} };
  }

  let stopped = false;
  let running = false;

  const runCheckIfDue = (): void => {
    if (stopped || running) {
      return;
    }
    running = true;
    try {
      const status = getDriveBackupStatus();
      if (!status.configured || !status.driveMounted) {
        return;
      }

      const lastMs = status.lastBackupAt ? Date.parse(status.lastBackupAt) : Number.NaN;
      const isDue = !Number.isFinite(lastMs) || Date.now() - lastMs > STALE_BACKUP_THRESHOLD_MS;
      if (!isDue) {
        return;
      }

      const result = runDriveBackupNow(db);
      if (result.ok) {
        console.log(
          `[meridian-backup] Automatic snapshot saved: ${result.fileName} (${result.sizeBytes ?? 0} bytes)`,
        );
      }
    } catch (error) {
      console.warn('[meridian-backup] Automatic backup failed:', error);
    } finally {
      running = false;
    }
  };

  const initialTimer = setTimeout(runCheckIfDue, INITIAL_BOOT_DELAY_MS);
  initialTimer.unref();

  const intervalTimer = setInterval(runCheckIfDue, BACKUP_INTERVAL_MS);
  intervalTimer.unref();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    },
  };
}
