import type { DatabaseSync } from 'node:sqlite';
import { fetchDailySnapshot, type StockBatchQuote } from '../routes/stocks.js';

const POLL_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 20 * 1000;
/** "Near" a 52-week extreme means within this percentage of it. */
export const NEAR_52W_PCT = 2;

export type StockAlertKind = 'above' | 'below' | 'move_pct' | 'near_52w_high' | 'near_52w_low';

export interface StockAlertRule {
  kind: StockAlertKind;
  threshold: number;
}

export interface StockAlertCheckSnapshot {
  price: number;
  changePct: number;
  currency: string;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
}

function money(v: number, currency: string): string {
  return `${currency === 'CAD' ? 'C$' : '$'}${v.toFixed(2)}`;
}

/** Returns a human-readable trigger description when the rule fires, otherwise null. */
export function evaluateStockAlert(
  rule: StockAlertRule,
  snap: StockAlertCheckSnapshot,
): string | null {
  const { price, currency } = snap;
  switch (rule.kind) {
    case 'above':
      return price >= rule.threshold
        ? `Price ${money(price, currency)} is at or above ${money(rule.threshold, currency)}.`
        : null;
    case 'below':
      return price <= rule.threshold
        ? `Price ${money(price, currency)} is at or below ${money(rule.threshold, currency)}.`
        : null;
    case 'move_pct':
      return Math.abs(snap.changePct) >= rule.threshold
        ? `Moved ${snap.changePct >= 0 ? '+' : ''}${snap.changePct.toFixed(2)}% today (threshold ${rule.threshold}%).`
        : null;
    case 'near_52w_high': {
      const high = snap.fiftyTwoWeekHigh;
      if (!high || high <= 0) return null;
      const distancePct = ((high - price) / high) * 100;
      return distancePct <= NEAR_52W_PCT
        ? `Within ${Math.max(0, distancePct).toFixed(1)}% of its 52-week high (${money(high, currency)}).`
        : null;
    }
    case 'near_52w_low': {
      const low = snap.fiftyTwoWeekLow;
      if (!low || low <= 0) return null;
      const distancePct = ((price - low) / low) * 100;
      return distancePct <= NEAR_52W_PCT
        ? `Within ${Math.max(0, distancePct).toFixed(1)}% of its 52-week low (${money(low, currency)}).`
        : null;
    }
    default:
      return null;
  }
}

/** Checks every untriggered alert; marks triggered ones. Returns the number that fired. */
export async function runStockAlertCheck(
  db: DatabaseSync,
  fetchSnapshot: (db: DatabaseSync, symbol: string) => Promise<StockBatchQuote> = fetchDailySnapshot,
): Promise<number> {
  const rows = db
    .prepare(`SELECT id, symbol, kind, threshold FROM stock_alerts WHERE triggered_at IS NULL`)
    .all() as Array<{ id: string; symbol: string; kind: StockAlertKind; threshold: number }>;
  if (rows.length === 0) return 0;

  const symbols = Array.from(new Set(rows.map((r) => r.symbol)));
  const snaps = new Map<string, StockBatchQuote>();
  await Promise.all(
    symbols.map(async (sym) => {
      try {
        snaps.set(sym, await fetchSnapshot(db, sym));
      } catch {
        // Skip this symbol; it will be retried on the next poll.
      }
    }),
  );

  let fired = 0;
  const mark = db.prepare(`UPDATE stock_alerts SET triggered_at = ?, triggered_detail = ? WHERE id = ?`);
  for (const row of rows) {
    const snap = snaps.get(row.symbol);
    if (!snap || snap.stale) continue; // never fire off stale data
    const detail = evaluateStockAlert(row, snap);
    if (detail) {
      mark.run(new Date().toISOString(), detail, row.id);
      fired += 1;
    }
  }
  return fired;
}

export interface StockAlertSchedulerHandle {
  stop: () => void;
}

export function startStockAlertScheduler(db: DatabaseSync): StockAlertSchedulerHandle {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const fired = await runStockAlertCheck(db);
      if (fired > 0) console.log(`[meridian-stock-alerts] ${fired} alert(s) triggered`);
    } catch (error) {
      console.warn('[meridian-stock-alerts] check failed:', error);
    } finally {
      running = false;
    }
  };
  const initial = setTimeout(() => void tick(), INITIAL_DELAY_MS);
  initial.unref();
  const interval = setInterval(() => void tick(), POLL_INTERVAL_MS);
  interval.unref();
  return {
    stop: () => {
      clearTimeout(initial);
      clearInterval(interval);
    },
  };
}
