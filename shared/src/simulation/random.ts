/** Seeded PRNG (mulberry32) so Monte Carlo runs are reproducible. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sampler (Box-Muller). */
export function createNormalSampler(rng: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    while (u === 0) u = rng();
    const v = rng();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };
}

export function percentile(sortedAsc: ArrayLike<number>, p: number): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  const idx = Math.min(n - 1, Math.max(0, Math.round((p / 100) * (n - 1))));
  return sortedAsc[idx];
}

export const VOLATILITY_PRESETS = {
  conservative: 8,
  balanced: 12,
  aggressive: 16,
} as const;

/**
 * Generates `count` periods of lognormal returns whose arithmetic mean equals
 * `meanAnnualPct`, scaled to `periodsPerYear`. At zero volatility this is exactly
 * the deterministic compounding rate.
 */
export function sampleReturns(
  count: number,
  meanAnnualPct: number,
  volatilityPct: number,
  periodsPerYear: number,
  normal: () => number,
): Float64Array {
  const out = new Float64Array(count);
  const mean = Math.max(-0.99, meanAnnualPct / 100);
  const sigma = Math.max(0, volatilityPct) / 100;
  const sigmaP = sigma / Math.sqrt(periodsPerYear);
  const muLog = Math.log(1 + mean) / periodsPerYear - (sigmaP * sigmaP) / 2;
  const flat = Math.pow(1 + mean, 1 / periodsPerYear) - 1;
  for (let i = 0; i < count; i += 1) {
    out[i] = sigma === 0 ? flat : Math.exp(muLog + sigmaP * normal()) - 1;
  }
  return out;
}
