import { describe, expect, it } from 'vitest';
import { findPossibleDuplicates } from '@shared/index';

const t = (id: string, date: string, o: any = {}) => ({
  id, accountId: 'a1', date, amount: -12.5, merchant: 'Netflix', isTransfer: false, ...o,
});

describe('findPossibleDuplicates', () => {
  it('flags same-merchant/amount within 3 days', () => {
    const r = findPossibleDuplicates([t('2', '2024-03-02'), t('1', '2024-03-01'), t('3', '2024-03-20')]);
    expect(r.map((p) => p.map((x) => x.id))).toEqual([['1', '2']]);
  });
  it('does not flag monthly recurring', () => {
    expect(findPossibleDuplicates([t('1', '2024-03-01'), t('2', '2024-03-31')])).toEqual([]);
  });
  it('excludes transfers, dismissed, zero amount, other accounts/amounts', () => {
    expect(findPossibleDuplicates([t('1', '2024-03-01', { isTransfer: true }), t('2', '2024-03-01')])).toEqual([]);
    expect(findPossibleDuplicates([t('1', '2024-03-01', { duplicateDismissed: true }), t('2', '2024-03-01')])).toEqual([]);
    expect(findPossibleDuplicates([t('1', '2024-03-01', { amount: 0 }), t('2', '2024-03-01', { amount: 0 })])).toEqual([]);
    expect(findPossibleDuplicates([t('1', '2024-03-01'), t('2', '2024-03-01', { accountId: 'a2' })])).toEqual([]);
    expect(findPossibleDuplicates([t('1', '2024-03-01'), t('2', '2024-03-01', { amount: -12.51 })])).toEqual([]);
  });
  it('matches differing merchant formatting; adjacent pairing; boundary 3 days', () => {
    const r = findPossibleDuplicates([
      t('1', '2024-03-01', { merchant: 'SQ *BLUE BOTTLE 0423 TORONTO' }),
      t('2', '2024-03-04', { merchant: 'Blue Bottle' }),
      t('3', '2024-03-08', { merchant: 'BLUE BOTTLE' }),
    ]);
    expect(r.map((p) => p.map((x) => x.id))).toEqual([['1', '2']]);
  });
});
