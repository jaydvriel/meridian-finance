import type { CategorizationRule, TransactionBucket } from '../types/finance';
import type { CategorySuggestion } from '../types/api';
import { normalizeMerchantKey } from './merchantCleaner';

export interface MerchantHistoryEntry {
  category: string;
  bucket: TransactionBucket;
  count: number;
  categoryCounts: Record<string, number>;
  bucketByCategory: Record<string, TransactionBucket>;
}

export type MerchantHistory = Map<string, MerchantHistoryEntry>;

export function buildMerchantHistory(
  txs: Array<{
    merchant: string;
    description?: string;
    category: string;
    bucket: TransactionBucket;
    isTransfer: boolean;
  }>,
): MerchantHistory {
  const history: MerchantHistory = new Map();
  for (const tx of txs) {
    if (tx.isTransfer || !tx.category || tx.category === 'Uncategorized') continue;
    const key = normalizeMerchantKey(tx.merchant || tx.description || '');
    if (!key) continue;
    let e = history.get(key);
    if (!e) {
      e = { category: tx.category, bucket: tx.bucket, count: 0, categoryCounts: {}, bucketByCategory: {} };
      history.set(key, e);
    }
    e.count += 1;
    e.categoryCounts[tx.category] = (e.categoryCounts[tx.category] ?? 0) + 1;
    e.bucketByCategory[tx.category] = tx.bucket;
    // dominant category (ties keep earliest)
    if (e.categoryCounts[tx.category] > (e.categoryCounts[e.category] ?? 0)) {
      e.category = tx.category;
      e.bucket = tx.bucket;
    }
  }
  return history;
}

function ruleMatches(rule: CategorizationRule, target: string): boolean {
  const pattern = rule.pattern;
  if (!pattern || !target) return false;
  const type = rule.matchType as string;
  const t = target.toLowerCase();
  switch (type) {
    case 'contains':
      return t.includes(pattern.toLowerCase());
    case 'starts_with':
    case 'startsWith':
      return t.startsWith(pattern.trim().toLowerCase());
    case 'exact':
      return t === pattern.trim().toLowerCase();
    case 'regex':
      try {
        return new RegExp(pattern, 'i').test(target);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

const RANK = { high: 0, medium: 1, low: 2 } as const;

export function suggestCategories(
  tx: { merchant: string; description?: string },
  history: MerchantHistory,
  rules: CategorizationRule[],
  limit = 3,
): CategorySuggestion[] {
  const out: CategorySuggestion[] = [];
  const key = normalizeMerchantKey(tx.merchant || tx.description || '');
  const entry = key ? history.get(key) : undefined;

  if (entry) {
    const cats = Object.entries(entry.categoryCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const unanimous = cats.length === 1;
    cats.forEach(([category, n], i) => {
      const bucket = entry.bucketByCategory[category] ?? entry.bucket;
      const times = n === 1 ? 'once' : `${n} times`;
      if (i === 0 && unanimous && entry.count >= 2) {
        out.push({ category, bucket, confidence: 'high', reason: `Used ${times} before` });
      } else if (i === 0 && unanimous) {
        out.push({ category, bucket, confidence: 'medium', reason: 'Used once before' });
      } else if (i === 0) {
        out.push({ category, bucket, confidence: 'medium', reason: `Used ${times} before (most common)` });
      } else {
        out.push({ category, bucket, confidence: 'low', reason: `Used ${times} before` });
      }
    });
  }

  const ordered = [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const rule of ordered) {
    if (ruleMatches(rule, tx.description ?? '') || ruleMatches(rule, tx.merchant)) {
      out.push({
        category: rule.category,
        bucket: rule.bucket,
        confidence: 'medium',
        reason: `Matches rule "${rule.pattern}"`,
      });
    }
  }

  if (key) {
    for (const [other, e] of history) {
      if (other === key || other.length < 4) continue;
      if (key.startsWith(other) || key.endsWith(other)) {
        out.push({ category: e.category, bucket: e.bucket, confidence: 'medium', reason: `Similar to previous merchant "${other}"` });
      } else if (other.length > key.length && key.length >= 4 && (other.startsWith(key) || other.endsWith(key))) {
        out.push({ category: e.category, bucket: e.bucket, confidence: 'low', reason: `Similar to previous merchant "${other}"` });
      }
    }
  }

  const seen = new Set<string>();
  return out
    .map((s, i) => ({ s, i }))
    .sort((a, b) => RANK[a.s.confidence] - RANK[b.s.confidence] || a.i - b.i)
    .filter(({ s }) => (seen.has(s.category) ? false : (seen.add(s.category), true)))
    .slice(0, limit)
    .map(({ s }) => s);
}
