import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from './db/connection.js';
import { createApp } from './app.js';
import { getAuthMode } from './middleware/pinAuth.js';
import { getDriveBackupStatus, startAutoBackupScheduler } from './services/autoBackup.js';
import { getAutoSyncStatus, startAutoSyncScheduler } from './services/autoSync.js';
import { startStockAlertScheduler } from './services/stockAlerts.js';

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

function resolveTlsCredentials(): { certPath: string; keyPath: string; cert: Buffer; key: Buffer } | null {
  const envCert = process.env.MERIDIAN_TLS_CERT?.trim();
  const envKey = process.env.MERIDIAN_TLS_KEY?.trim();
  const defaultDir = path.join(os.homedir(), 'Library', 'Application Support', 'Meridian');
  const certPath = envCert || path.join(defaultDir, 'ts.crt');
  const keyPath = envKey || path.join(defaultDir, 'ts.key');

  try {
    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
      return null;
    }
    return {
      certPath,
      keyPath,
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath),
    };
  } catch {
    return null;
  }
}

const parsedPort = Number(process.env.PORT ?? 3001);
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;
const parsedHttpsPort = Number(process.env.MERIDIAN_HTTPS_PORT ?? 3443);
const httpsPort = Number.isFinite(parsedHttpsPort) && parsedHttpsPort > 0 ? parsedHttpsPort : 3443;
const host =
  process.env.MERIDIAN_HOST && process.env.MERIDIAN_HOST.trim() !== ''
    ? process.env.MERIDIAN_HOST.trim()
    : '127.0.0.1';

const db = openDatabase();
const app = createApp(db);
const autoBackup = startAutoBackupScheduler(db);
const autoSync = startAutoSyncScheduler(db);
const stockAlerts = startStockAlertScheduler(db);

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

let httpsServer: https.Server | null = null;
const tlsCreds = resolveTlsCredentials();
if (tlsCreds) {
  httpsServer = https.createServer({ cert: tlsCreds.cert, key: tlsCreds.key }, app);
  httpsServer.listen(httpsPort, host, () => {
    console.log(`  HTTPS:      https://${host === '0.0.0.0' ? 'localhost' : host}:${httpsPort} (cert=${tlsCreds.certPath})`);
  });
}

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down Meridian server...`);
  autoBackup.stop();
  autoSync.stop();
  stockAlerts.stop();
  httpsServer?.closeIdleConnections?.();
  httpsServer?.close();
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
