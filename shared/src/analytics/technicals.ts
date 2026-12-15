/** Simple moving average aligned to input; entries before the window fills are null. */
export function simpleMovingAverage(values: number[], window: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (window <= 0 || values.length < window) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i]!;
    if (i >= window) sum -= values[i - window]!;
    if (i >= window - 1) out[i] = sum / window;
  }
  return out;
}

/** Wilder's RSI aligned to input; entries before `period` price changes exist are null. */
export function relativeStrengthIndex(values: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = values[i]! - values[i - 1]!;
    if (change >= 0) avgGain += change;
    else avgLoss -= change;
  }
  avgGain /= period;
  avgLoss /= period;
  const toRsi = (g: number, l: number): number => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  out[period] = toRsi(avgGain, avgLoss);
  for (let i = period + 1; i < values.length; i += 1) {
    const change = values[i]! - values[i - 1]!;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = toRsi(avgGain, avgLoss);
  }
  return out;
}

export interface ReturnPoint {
  timestamp: number;
  date: string;
  stockPct: number;
  benchPct: number | null;
}

interface SeriesPoint {
  timestamp: number;
  date: string;
  close: number;
}

/**
 * Rebases both series to 0% at the stock's first point. The benchmark value at each stock
 * timestamp is the latest benchmark close at or before it (carry-forward), so differing
 * trading calendars (TSX vs NYSE) still align.
 */
export function alignReturns(stock: SeriesPoint[], bench: SeriesPoint[]): ReturnPoint[] {
  if (stock.length === 0) return [];
  const sortedBench = [...bench].sort((a, b) => a.timestamp - b.timestamp);
  const stockBase = stock[0]!.close;
  let benchBase: number | null = null;
  let bi = -1;
  const out: ReturnPoint[] = [];
  for (const pt of stock) {
    while (bi + 1 < sortedBench.length && sortedBench[bi + 1]!.timestamp <= pt.timestamp) bi += 1;
    let benchPct: number | null = null;
    if (bi >= 0) {
      const close = sortedBench[bi]!.close;
      if (benchBase === null) benchBase = close;
      benchPct = benchBase > 0 ? ((close - benchBase) / benchBase) * 100 : null;
    }
    out.push({
      timestamp: pt.timestamp,
      date: pt.date,
      stockPct: stockBase > 0 ? ((pt.close - stockBase) / stockBase) * 100 : 0,
      benchPct: benchPct === null ? null : Math.round(benchPct * 100) / 100,
    });
  }
  return out.map((p) => ({ ...p, stockPct: Math.round(p.stockPct * 100) / 100 }));
}
