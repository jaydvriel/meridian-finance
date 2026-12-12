import os from 'node:os';
import { openDatabase } from './db/connection.js';
import { createApp } from './app.js';
import { getAuthMode } from './middleware/pinAuth.js';
import { getDriveBackupStatus, startAutoBackupScheduler } from './services/autoBackup.js';
import { getAutoSyncStatus, startAutoSyncScheduler } from './services/autoSync.js';

function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function getNetworkIpv4Addresses(): Array<{ ip: string; kind: 'Tailscale' | 'LAN' }> {
  const interfaces = os.networkInterfaces();
  const seen = new Set<string>();
  const results: Array<{ ip: string; kind: 'Tailscale' | 'LAN' }> = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const iface of entries) {
      const isIpv4 = iface.family === 'IPv4' || String(iface.family) === '4';
      if (!isIpv4 || iface.internal || !iface.address || iface.address === '127.0.0.1') {
        continue;
      }
      if (seen.has(iface.address)) {
        continue;
      }
      seen.add(iface.address);
      results.push({
        ip: iface.address,
        kind: isTailscaleIpv4(iface.address) ? 'Tailscale' : 'LAN',
      });
    }
  }

  return results;
}

const parsedPort = Number(process.env.PORT ?? 3001);
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;
const host =
  process.env.MERIDIAN_HOST && process.env.MERIDIAN_HOST.trim() !== ''
    ? process.env.MERIDIAN_HOST.trim()
    : '127.0.0.1';

const db = openDatabase();
const app = createApp(db);
const autoBackup = startAutoBackupScheduler(db);
const autoSync = startAutoSyncScheduler(db);

const server = app.listen(port, host, () => {
  const authMode = getAuthMode();
  if (host === '0.0.0.0' || host === '::') {
    console.log(`Meridian server listening on all interfaces (authMode=${authMode}):`);
    console.log(`  Local:     http://localhost:${port}`);
    const addresses = getNetworkIpv4Addresses();
    for (const addr of addresses) {
      const label = addr.kind === 'Tailscale' ? 'Tailscale' : 'LAN      ';
      console.log(`  ${label}: http://${addr.ip}:${port}`);
    }
  } else {
    console.log(`Meridian server listening on http://${host}:${port} (authMode=${authMode})`);
  }

  const backupStatus = getDriveBackupStatus();
  if (backupStatus.configured) {
    console.log(
      `  AutoBackup: ${backupStatus.backupDir} (${backupStatus.driveMounted ? 'mounted' : 'drive not mounted'}, keep=${backupStatus.keepCount})`,
    );
  }

  const syncStatus = getAutoSyncStatus(db);
  if (syncStatus.enabled) {
    console.log(
      `  AutoSync:   enabled (every ${syncStatus.intervalHours}h, ${syncStatus.eligibleConnections} eligible connection(s))`,
    );
  }
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down Meridian server...`);
  autoBackup.stop();
  autoSync.stop();
  server.closeIdleConnections?.();
  server.close(() => {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore WAL checkpoint error on shutdown
    }
    try {
      db.close();
    } catch {
      // Ignore DB close error on shutdown
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
