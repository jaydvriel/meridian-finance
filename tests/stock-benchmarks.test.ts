import { describe, expect, it } from 'vitest';
import type { StockChartPoint } from '../client/src/api/client.js';
import {
  CHART_BENCHMARKS,
  alignBenchmarkToStockPoints,
  computeDragBenchmarkReturn,
} from '../client/src/utils/stockBenchmarks.js';

function pt(date: string, timestamp: number, close: number): StockChartPoint {
  return { date, timestamp, close };
}

describe('Stock Chart Inline Benchmark Alignment & Returns', () => {
  describe('CHART_BENCHMARKS', () => {
    it('defines unique benchmark metadata including S&P 500 and TSX', () => {
      const symbols = CHART_BENCHMARKS.map((b) => b.symbol);
      const dataKeys = CHART_BENCHMARKS.map((b) => b.dataKey);
      const pctKeys = CHART_BENCHMARKS.map((b) => b.pctKey);

      expect(new Set(symbols).size).toBe(CHART_BENCHMARKS.length);
      expect(new Set(dataKeys).size).toBe(CHART_BENCHMARKS.length);
      expect(new Set(pctKeys).size).toBe(CHART_BENCHMARKS.length);
      expect(symbols).toContain('^GSPC');
      expect(symbols).toContain('^GSPTSE');
      expect(symbols).toContain('^IXIC');
      expect(symbols).toContain('^DJI');
      expect(symbols).toContain('XEQT.TO');
    });
  });

  describe('alignBenchmarkToStockPoints', () => {
    it('aligns matching dates and rebases benchmark prices onto the stock starting price', () => {
      const stock: StockChartPoint[] = [
        pt('2026-01-02', 1767312000, 100),
        pt('2026-01-05', 1767571200, 108),
        pt('2026-01-06', 1767657600, 112),
      ];
      // Unsorted bench points to verify timestamp sorting
      const bench: StockChartPoint[] = [
        pt('2026-01-06', 1767657600, 5500),
        pt('2026-01-02', 1767312000, 5000),
        pt('2026-01-05', 1767571200, 5250),
      ];

      const aligned = alignBenchmarkToStockPoints(stock, bench, { range: '1M' });
      expect(aligned.points).toHaveLength(3);
      expect(aligned.points[0]).toEqual({ rebasedPrice: 100, pct: 0, rawClose: 5000 });
      expect(aligned.points[1]).toEqual({ rebasedPrice: 105, pct: 5, rawClose: 5250 });
      expect(aligned.points[2]).toEqual({ rebasedPrice: 110, pct: 10, rawClose: 5500 });
      expect(aligned.periodReturnPct).toBeCloseTo(10, 6);
    });

    it('carries forward across cross-border holidays within gap tolerance and leaves large gaps null', () => {
      const day = 86400;
      const t0 = 1767312000; // 2026-01-02
      const stock: StockChartPoint[] = [
        pt('2026-01-02', t0, 50),
        pt('2026-01-05', t0 + 3 * day, 51), // 3 days later (TSX closed / holiday gap)
        pt('2026-01-20', t0 + 18 * day, 55), // > 10 day maxGapSec with no fresh print
      ];
      const bench: StockChartPoint[] = [pt('2026-01-02', t0, 200)];

      const aligned = alignBenchmarkToStockPoints(stock, bench, { range: '3M' });
      expect(aligned.points[0]?.rebasedPrice).toBe(50);
      expect(aligned.points[1]?.rebasedPrice).toBe(50);
      expect(aligned.points[2]).toBeNull();
      expect(aligned.periodReturnPct).toBe(0);
    });

    it('respects tight gap tolerance on intraday charts and uses initial lookahead', () => {
      const t0 = 1767364200; // 09:30 UTC-like
      const stock: StockChartPoint[] = [
        pt('2026-01-02 09:30', t0, 200),
        pt('2026-01-02 10:00', t0 + 1800, 204),
        pt('2026-01-02 12:00', t0 + 9000, 206),
      ];
      const bench: StockChartPoint[] = [
        pt('2026-01-02 09:35', t0 + 300, 1000), // within initialLookaheadSec=1800
        pt('2026-01-02 10:00', t0 + 1800, 1020),
      ];

      const aligned = alignBenchmarkToStockPoints(stock, bench, {
        isIntraday: true,
        range: '1D',
      });
      expect(aligned.points[0]).toEqual({ rebasedPrice: 200, pct: 0, rawClose: 1000 });
      expect(aligned.points[1]).toEqual({ rebasedPrice: 204, pct: 2, rawClose: 1020 });
      // 12:00 is 7200s after last print (exceeds 1800s intraday maxGapSec)
      expect(aligned.points[2]).toBeNull();
    });

    it('returns null-filled alignment safely on empty, zero-start, or invalid points', () => {
      expect(alignBenchmarkToStockPoints([], [pt('2026-01-02', 1, 100)])).toEqual({
        points: [],
        periodReturnPct: null,
      });

      const zeroStart = [pt('2026-01-02', 1, 0), pt('2026-01-03', 86401, 10)];
      expect(
        alignBenchmarkToStockPoints(zeroStart, [pt('2026-01-02', 1, 100)]),
      ).toEqual({
        points: [null, null],
        periodReturnPct: null,
      });

      const validStock = [pt('2026-01-02', 100, 10), pt('2026-01-03', 86500, 12)];
      expect(alignBenchmarkToStockPoints(validStock, [])).toEqual({
        points: [null, null],
        periodReturnPct: null,
      });
      expect(alignBenchmarkToStockPoints(validStock, [pt('2026-01-02', 100, -5)])).toEqual({
        points: [null, null],
        periodReturnPct: null,
      });
    });
  });

  describe('computeDragBenchmarkReturn', () => {
    it('computes exact sub-range returns across forward, reversed, and bounded indices', () => {
      const stock: StockChartPoint[] = [
        pt('2026-01-02', 100, 100),
        pt('2026-01-03', 86500, 105),
        pt('2026-01-04', 172900, 110),
        pt('2026-01-05', 259300, 120),
      ];
      const bench: StockChartPoint[] = [
        pt('2026-01-02', 100, 400),
        pt('2026-01-03', 86500, 500),
        pt('2026-01-04', 172900, 550),
        pt('2026-01-05', 259300, 600),
      ];

      const aligned = alignBenchmarkToStockPoints(stock, bench, { range: '1M' });
      // 500 -> 600 is +20%
      expect(computeDragBenchmarkReturn(aligned, 1, 3)).toBeCloseTo(20, 6);
      // Reversed drag direction still measures earliest -> latest endpoint
      expect(computeDragBenchmarkReturn(aligned, 3, 1)).toBeCloseTo(20, 6);
      // Out-of-bounds clamping
      expect(computeDragBenchmarkReturn(aligned, -5, 10)).toBeCloseTo(50, 6);
      expect(computeDragBenchmarkReturn(undefined, 0, 2)).toBeNull();
    });
  });
});
