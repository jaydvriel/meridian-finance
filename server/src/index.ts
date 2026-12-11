import { openDatabase } from './db/connection.js';
import { createApp } from './app.js';

const parsedPort = Number(process.env.PORT ?? 3001);
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;
const host =
  process.env.MERIDIAN_HOST && process.env.MERIDIAN_HOST.trim() !== ''
    ? process.env.MERIDIAN_HOST.trim()
    : '127.0.0.1';

const db = openDatabase();
const app = createApp(db);

const server = app.listen(port, host, () => {
  console.log(`Meridian server listening on http://${host}:${port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down Meridian server...`);
  server.close(() => {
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
