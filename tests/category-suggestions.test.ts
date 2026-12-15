import { describe, expect, it } from 'vitest';
import { buildMerchantHistory, suggestCategories } from '@shared/index';
import type { CategorizationRule } from '@shared/index';

const tx = (merchant: string, category: string, bucket: any = 'wants', isTransfer = false) => ({
  merchant, category, bucket, isTransfer,
});
const rule = (o: Partial<CategorizationRule>): CategorizationRule => ({
  id: 'r1', workspace: 'personal' as any, pattern: 'x', matchType: 'contains', category: 'Misc',
  bucket: 'wants', merchantOverride: null, isTransfer: false, priority: 1, enabled: true,
  createdAt: '2024-01-01', ...o,
});

describe('category suggestions', () => {
  it('ignores transfers and Uncategorized', () => {
    const h = buildMerchantHistory([tx('A Shop', 'Uncategorized'), tx('A Shop', 'Fun', 'wants', true)]);
    expect(h.size).toBe(0);
  });

  it('high confidence when seen >=2 times in one category', () => {
    const h = buildMerchantHistory([tx('Tim Hortons #1', 'Coffee'), tx('TIM HORTONS #2 TORONTO ON', 'Coffee')]);
    const s = suggestCategories({ merchant: 'Tim Hortons' }, h, []);
    expect(s[0]).toMatchObject({ category: 'Coffee', confidence: 'high', reason: 'Used 2 times before' });
  });

  it('medium when seen once; mixed history ranks dominant first, others low', () => {
    const h1 = buildMerchantHistory([tx('Costco', 'Groceries', 'needs')]);
    expect(suggestCategories({ merchant: 'Costco' }, h1, [])[0].confidence).toBe('medium');
    const h2 = buildMerchantHistory([tx('Costco', 'Groceries', 'needs'), tx('Costco', 'Groceries', 'needs'), tx('Costco', 'Gas', 'needs')]);
    const s = suggestCategories({ merchant: 'Costco' }, h2, []);
    expect(s.map((x) => [x.category, x.confidence])).toEqual([['Groceries', 'medium'], ['Gas', 'low']]);
  });

  it('matches rules of each type and skips disabled', () => {
    const h = buildMerchantHistory([]);
    const t = { merchant: 'Shell 123', description: 'SHELL 123 GAS' };
    expect(suggestCategories(t, h, [rule({ pattern: 'shell', category: 'Gas' })])[0])
      .toMatchObject({ category: 'Gas', confidence: 'medium', reason: 'Matches rule "shell"' });
    expect(suggestCategories(t, h, [rule({ pattern: '^shell', matchType: 'regex', category: 'Gas' })])).toHaveLength(1);
    expect(suggestCategories(t, h, [rule({ pattern: 'shell', matchType: 'starts_with', category: 'Gas' })])).toHaveLength(1);
    expect(suggestCategories(t, h, [rule({ pattern: 'shell', matchType: 'exact' as any })])).toHaveLength(0);
    expect(suggestCategories(t, h, [rule({ pattern: 'shell', enabled: false })])).toHaveLength(0);
  });

  it('fuzzy prefix match and dedupe/limit', () => {
    const h = buildMerchantHistory([tx('Starbucks', 'Coffee'), tx('Starbucks', 'Coffee')]);
    const s = suggestCategories({ merchant: 'Starbucks Reserve' }, h, [rule({ pattern: 'star', category: 'Coffee' })]);
    expect(s).toHaveLength(1);
    expect(s[0].confidence).toBe('medium');
    expect(suggestCategories({ merchant: 'Nothing' }, h, [])).toEqual([]);
    expect(suggestCategories({ merchant: 'Starbucks' }, h, [], 0)).toEqual([]);
  });
});
