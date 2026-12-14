import { describe, expect, it } from 'vitest';
import {
  computeDividendStats,
  computeRollingAverage,
  normalizeNewsItems,
  resolvePreviousCloseFromBars,
} from '../server/src/routes/stocks.js';

describe('Stocks Route Helpers', () => {
  describe('resolvePreviousCloseFromBars', () => {
    it('prefers regularMarketPreviousClose when present', () => {
      const prev = resolvePreviousCloseFromBars(
        { regularMarketPreviousClose: 335.12, chartPreviousClose: 278.28 },
        [278.28, 330.0, 339.52],
        false,
      );
      expect(prev).toBe(335.12);
    });

    it('never falls back to chartPreviousClose on multi-day ranges', () => {
      const prev = resolvePreviousCloseFromBars(
        { chartPreviousClose: 278.28 },
        [278.28, 330.0, 335.5, 339.52],
        false,
      );
      expect(prev).toBe(335.5);
    });

    it('allows chartPreviousClose fallback on single-day intraday views', () => {
      const prev = resolvePreviousCloseFromBars(
        { chartPreviousClose: 336.4 },
        [],
        true,
      );
      expect(prev).toBe(336.4);
    });
  });

  describe('computeRollingAverage', () => {
    it('returns null when fewer than minSamples are provided', () => {
      expect(computeRollingAverage([100, 102, 104], 50, 10)).toBeNull();
    });

    it('averages the trailing window of values', () => {
      const avg = computeRollingAverage([10, 20, 30, 40, 50], 3, 2);
      expect(avg).toBe(40);
    });
  });

  describe('computeDividendStats', () => {
    it('computes trailing 12M dividend rate, yield, and latest ex-dividend date', () => {
      const nowSec = Math.floor(Date.parse('2026-12-14T12:00:00Z') / 1000);
      const stats = computeDividendStats(
        {
          old: { amount: 0.25, date: nowSec - 420 * 86400 },
          q1: { amount: 0.25, date: nowSec - 300 * 86400 },
          q2: { amount: 0.25, date: nowSec - 210 * 86400 },
          q3: { amount: 0.25, date: nowSec - 120 * 86400 },
          q4: { amount: 0.25, date: nowSec - 30 * 86400 },
        },
        100,
        nowSec,
      );
      expect(stats.dividendRate).toBe(1);
      expect(stats.dividendYield).toBe(1);
      expect(stats.exDividendDate).toBe(new Date((nowSec - 30 * 86400) * 1000).toISOString().slice(0, 10));
    });

    it('returns nulls when there are no dividends', () => {
      expect(computeDividendStats(undefined, 100)).toEqual({
        dividendRate: null,
        dividendYield: null,
        exDividendDate: null,
      });
    });
  });

  describe('normalizeNewsItems', () => {
    it('filters invalid URLs and caps results at limit', () => {
      const raw = [
        { title: 'One', publisher: 'Reuters', link: 'https://example.com/1', providerPublishTime: 1700000000 },
        { title: 'Bad Link', publisher: 'Spam', link: 'javascript:alert(1)' },
        { title: 'Two', publisher: 'Bloomberg', link: 'https://example.com/2', providerPublishTime: 1700000100 },
        { title: 'Three', publisher: 'CNBC', link: 'https://example.com/3', providerPublishTime: 1700000200 },
        { title: 'Four', publisher: 'WSJ', link: 'https://example.com/4', providerPublishTime: 1700000300 },
        { title: 'Five', publisher: 'FT', link: 'https://example.com/5', providerPublishTime: 1700000400 },
        { title: 'Six', publisher: 'Yahoo', link: 'https://example.com/6', providerPublishTime: 1700000500 },
      ];
      const items = normalizeNewsItems(raw, 5);
      expect(items).toHaveLength(5);
      expect(items.map((i) => i.title)).toEqual(['One', 'Two', 'Three', 'Four', 'Five']);
      expect(items[0].publishedAt).toBe(new Date(1700000000 * 1000).toISOString());
    });
  });
});
