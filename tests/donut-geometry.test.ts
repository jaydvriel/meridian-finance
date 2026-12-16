import { describe, expect, it } from 'vitest';
import {
  computeDonutSlices,
  getSlicePopOffset,
  getSlicePopTransform,
  type DonutSliceInput,
} from '../client/src/utils/donutGeometry.js';

function slice(key: string, valueCad: number, pct = 0): DonutSliceInput {
  return {
    key,
    label: key.toUpperCase(),
    valueCad,
    pct,
    color: 'var(--chart-1)',
  };
}

describe('Allocation Donut Geometry & Radial Pop Helpers', () => {
  describe('computeDonutSlices', () => {
    it('returns [] for empty arrays or non-positive / non-finite slice values', () => {
      expect(computeDonutSlices([])).toEqual([]);
      expect(
        computeDonutSlices([slice('zero', 0), slice('neg', -50), slice('nan', Number.NaN)]),
      ).toEqual([]);
    });

    it('creates a full annulus closed path for a single 100% slice', () => {
      const res = computeDonutSlices([slice('us_eq', 10000, 100)]);
      expect(res).toHaveLength(1);
      const only = res[0];
      expect(only.isFullCircle).toBe(true);
      expect(only.unitX).toBe(0);
      expect(only.unitY).toBe(0);
      expect(only.centroidX).toBe(110);
      expect(only.centroidY).toBe(36);
      expect(only.pathD).toMatch(/^M .+ Z$/);
      expect(only.pathD.match(/\bA\b/g)).toHaveLength(4);
    });

    it('computes clockwise non-overlapping arcs starting at 12 o’clock with unit radial vectors per quadrant', () => {
      // Equal 25% quarters place centroids in Q1 (top-right), Q2 (bottom-right), Q3 (bottom-left), Q4 (top-left)
      const res = computeDonutSlices([
        slice('q1', 250, 25),
        slice('q2', 250, 25),
        slice('q3', 250, 25),
        slice('q4', 250, 25),
      ]);
      expect(res).toHaveLength(4);

      expect(res[0].startAngle).toBeGreaterThanOrEqual(-Math.PI / 2);
      for (let i = 0; i < res.length; i += 1) {
        const s = res[i];
        expect(s.isFullCircle).toBe(false);
        expect(s.endAngle).toBeGreaterThan(s.startAngle);
        expect(Math.hypot(s.unitX, s.unitY)).toBeCloseTo(1, 6);
        expect(s.pathD).toMatch(/^M .* A .* L .* A .* Z$/);
        if (i > 0) {
          expect(s.startAngle).toBeGreaterThan(res[i - 1].endAngle);
        }
      }

      // Outward quadrant directions
      expect(res[0].unitX).toBeGreaterThan(0);
      expect(res[0].unitY).toBeLessThan(0);
      expect(res[1].unitX).toBeGreaterThan(0);
      expect(res[1].unitY).toBeGreaterThan(0);
      expect(res[2].unitX).toBeLessThan(0);
      expect(res[2].unitY).toBeGreaterThan(0);
      expect(res[3].unitX).toBeLessThan(0);
      expect(res[3].unitY).toBeLessThan(0);
    });

    it('caps padding cleanly on tiny slivers so endAngle remains greater than startAngle', () => {
      const res = computeDonutSlices([slice('major', 9980, 99.8), slice('sliver', 20, 0.2)]);
      expect(res).toHaveLength(2);
      expect(res[1].endAngle).toBeGreaterThan(res[1].startAngle);
    });
  });

  describe('getSlicePopOffset & getSlicePopTransform', () => {
    it('computes distinct outward, hover, idle, and dimmed transforms along unit vector', () => {
      const slices = computeDonutSlices([slice('a', 50, 50), slice('b', 50, 50)]);
      const first = slices[0]; // top-right -> bottom-right vertical split: right half midAngle = 0
      expect(first.unitX).toBeCloseTo(1, 5);
      expect(first.unitY).toBeCloseTo(0, 5);

      expect(getSlicePopOffset(first, 'idle')).toEqual({ x: 0, y: 0, scale: 1 });
      expect(getSlicePopOffset(first, 'hover')).toEqual({ x: 4, y: 0, scale: 1.02 });
      expect(getSlicePopOffset(first, 'selected')).toEqual({ x: 9, y: 0, scale: 1.045 });
      expect(getSlicePopOffset(first, 'dimmed')).toEqual({ x: -1.2, y: 0, scale: 0.975 });
      expect(getSlicePopTransform(first, 'selected')).toBe('translate(9px, 0px) scale(1.045)');
    });

    it('scales full-circle slices without off-center translation', () => {
      const [only] = computeDonutSlices([slice('only', 1000, 100)]);
      expect(getSlicePopOffset(only, 'selected')).toEqual({ x: 0, y: 0, scale: 1.045 });
      expect(getSlicePopOffset(only, 'hover')).toEqual({ x: 0, y: 0, scale: 1.022 });
      expect(getSlicePopOffset(only, 'idle')).toEqual({ x: 0, y: 0, scale: 1 });
      expect(getSlicePopOffset(only, 'dimmed')).toEqual({ x: 0, y: 0, scale: 1 });
    });
  });
});
