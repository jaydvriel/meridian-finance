import type { StockChartPoint, StockChartRange } from '../api/client';

export interface ChartBenchmarkDef {
  symbol: string;
  label: string;
  dataKey: string;
  pctKey: string;
  color: string;
}

export const CHART_BENCHMARKS: readonly ChartBenchmarkDef[] = [
  { symbol: '^GSPC', label: 'S&P 500', dataKey: 'bench_sp500', pctKey: 'bench_sp500_pct', color: '#2563eb' },
  { symbol: '^GSPTSE', label: 'TSX', dataKey: 'bench_tsx', pctKey: 'bench_tsx_pct', color: '#d97706' },
  { symbol: '^IXIC', label: 'Nasdaq', dataKey: 'bench_nasdaq', pctKey: 'bench_nasdaq_pct', color: '#9333ea' },
  { symbol: '^DJI', label: 'Dow Jones', dataKey: 'bench_dow', pctKey: 'bench_dow_pct', color: '#0891b2' },
  { symbol: 'XEQT.TO', label: 'XEQT', dataKey: 'bench_xeqt', pctKey: 'bench_xeqt_pct', color: '#db2777' },
] as const;

export interface AlignedBenchmarkPoint {
  rebasedPrice: number;
  pct: number;
  rawClose: number;
}

export interface AlignedBenchmarkSeries {
  points: Array<AlignedBenchmarkPoint | null>;
  periodReturnPct: number | null;
}

/**
 * Aligns a benchmark series onto the active stock's timestamps and rebases it
 * to the stock's starting price so relative % performance renders as a clean
 * colored line directly on the stock price chart.
 */
export function alignBenchmarkToStockPoints(
  stockPoints: readonly StockChartPoint[],
  benchPoints: readonly StockChartPoint[],
  opts?: { isIntraday?: boolean; range?: StockChartRange },
): AlignedBenchmarkSeries {
  if (stockPoints.length === 0 || benchPoints.length === 0) {
    return {
      points: stockPoints.map(() => null),
      periodReturnPct: null,
    };
  }

  const stockStart = stockPoints[0].close;
  if (!Number.isFinite(stockStart) || stockStart <= 0) {
    return {
      points: stockPoints.map(() => null),
      periodReturnPct: null,
    };
  }

  const sortedBench = [...benchPoints]
    .filter((pt) => Number.isFinite(pt.timestamp) && Number.isFinite(pt.close) && pt.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  if (sortedBench.length === 0) {
    return {
      points: stockPoints.map(() => null),
      periodReturnPct: null,
    };
  }

  const benchByDate = new Map<string, number>();
  for (const pt of sortedBench) {
    benchByDate.set(pt.date, pt.close);
  }

  const isIntraday = Boolean(opts?.isIntraday);
  const range = opts?.range;
  const maxGapSec =
    range === '1W' ? 4 * 86400 : isIntraday ? 1800 : 10 * 86400;
  const initialLookaheadSec =
    range === '1W' ? 4 * 86400 : isIntraday ? 1800 : 5 * 86400;

  const rawCloses: Array<number | null> = new Array(stockPoints.length).fill(null);
  let bIdx = -1;

  for (let i = 0; i < stockPoints.length; i += 1) {
    const s = stockPoints[i];
    const exact = benchByDate.get(s.date);
    if (exact !== undefined) {
      rawCloses[i] = exact;
      while (bIdx + 1 < sortedBench.length && sortedBench[bIdx + 1].timestamp <= s.timestamp) {
        bIdx += 1;
      }
      continue;
    }

    while (bIdx + 1 < sortedBench.length && sortedBench[bIdx + 1].timestamp <= s.timestamp) {
      bIdx += 1;
    }

    if (bIdx >= 0 && s.timestamp - sortedBench[bIdx].timestamp <= maxGapSec) {
      rawCloses[i] = sortedBench[bIdx].close;
      continue;
    }

    if (i === 0) {
      const nextIdx = sortedBench.findIndex((pt) => pt.timestamp >= s.timestamp);
      if (
        nextIdx >= 0 &&
        sortedBench[nextIdx].timestamp - s.timestamp <= initialLookaheadSec
      ) {
        rawCloses[i] = sortedBench[nextIdx].close;
      }
    }
  }

  let baseClose: number | null = null;
  for (const val of rawCloses) {
    if (val !== null && Number.isFinite(val) && val > 0) {
      baseClose = val;
      break;
    }
  }

  if (baseClose === null) {
    return {
      points: stockPoints.map(() => null),
      periodReturnPct: null,
    };
  }

  let lastPct: number | null = null;
  const points: Array<AlignedBenchmarkPoint | null> = rawCloses.map((rawClose) => {
    if (rawClose === null) return null;
    const pct = ((rawClose - baseClose) / baseClose) * 100;
    const rebasedPrice = Math.round(stockStart * (1 + pct / 100) * 10000) / 10000;
    lastPct = pct;
    return { rebasedPrice, pct, rawClose };
  });

  return {
    points,
    periodReturnPct: lastPct,
  };
}

/**
 * Computes percentage return for an aligned benchmark between two stock point
 * indices during click-and-drag measurement.
 */
export function computeDragBenchmarkReturn(
  aligned: AlignedBenchmarkSeries | undefined,
  fromIdx: number,
  toIdx: number,
): number | null {
  if (!aligned || aligned.points.length === 0) return null;
  const lo = Math.max(0, Math.min(fromIdx, toIdx));
  const hi = Math.min(aligned.points.length - 1, Math.max(fromIdx, toIdx));
  if (lo > hi) return null;

  let startPt: AlignedBenchmarkPoint | null = null;
  for (let i = lo; i <= hi; i += 1) {
    if (aligned.points[i]) {
      startPt = aligned.points[i];
      break;
    }
  }

  let endPt: AlignedBenchmarkPoint | null = null;
  for (let i = hi; i >= lo; i -= 1) {
    if (aligned.points[i]) {
      endPt = aligned.points[i];
      break;
    }
  }

  if (!startPt || !endPt || startPt.rawClose <= 0) return null;
  return ((endPt.rawClose - startPt.rawClose) / startPt.rawClose) * 100;
}
