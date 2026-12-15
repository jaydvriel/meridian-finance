import { describe, expect, it } from 'vitest';
import { cleanMerchantName, normalizeMerchantKey } from '@shared/index';

describe('cleanMerchantName', () => {
  it.each([
    ['SQ *BLUE BOTTLE 0423 TORONTO', 'Blue Bottle'],
    ['TIM HORTONS #1234 TORONTO ON', 'Tim Hortons'],
    ['AMZN Mktp CA*2K4', 'Amazon'],
    ['UBER   *EATS', 'Uber Eats'],
    ['NETFLIX.COM', 'Netflix'],
    ['POS PURCHASE LOBLAWS 12/04', 'Loblaws'],
    ['TST* JOES PIZZA', 'Joes Pizza'],
    ['PAYPAL *SPOTIFY', 'Spotify'],
    ['STARBUCKS MONTREAL QC', 'Starbucks'],
  ])('%s -> %s', (raw, expected) => {
    expect(cleanMerchantName(raw)).toBe(expected);
  });

  it('never returns empty', () => {
    expect(cleanMerchantName('  #1234  ')).toBeTruthy();
    expect(cleanMerchantName('SQ *')).toBe('SQ *');
    expect(cleanMerchantName('')).toBe('');
  });

  it('builds grouping keys', () => {
    expect(normalizeMerchantKey('SQ *BLUE BOTTLE 0423 TORONTO')).toBe('bluebottle');
    expect(normalizeMerchantKey('UBER   *EATS')).toBe('ubereats');
  });
});
