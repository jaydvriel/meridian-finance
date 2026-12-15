import { describe, expect, it } from 'vitest';
import { computeCanadianTaxSummary } from '../shared/src/analytics/canadianTax.js';
import type { Account, InvestmentActivity } from '../shared/src/types/finance.js';

function makeAccount(overrides: Partial<Account> & Pick<Account, 'id' | 'name' | 'subtype'>): Account {
  return {
    workspace: 'live',
    connectionId: null,
    externalAccountId: null,
    institution: 'Wealthsimple',
    mask: null,
    accountClass: 'investment',
    currency: 'CAD',
    balance: 10000,
    creditLimit: null,
    apr: null,
    minimumPayment: null,
    isHidden: false,
    source: 'manual',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeActivity(
  overrides: Partial<InvestmentActivity> &
    Pick<InvestmentActivity, 'id' | 'accountId' | 'date' | 'type' | 'amount'>,
): InvestmentActivity {
  return {
    workspace: 'live',
    symbol: null,
    description: overrides.type.toUpperCase(),
    quantity: null,
    price: null,
    currency: 'CAD',
    fees: 0,
    externalActivityId: null,
    source: 'manual',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('computeCanadianTaxSummary', () => {
  it('computes weighted-average ACB, realized gains (50% inclusion), T5 dividends, and excludes registered accounts', () => {
    const accounts: Account[] = [
      makeAccount({ id: 'nonreg', name: 'Personal Non-Reg', subtype: 'non_reg' }),
      makeAccount({ id: 'tfsa', name: 'TFSA', subtype: 'tfsa' }),
    ];

    const activities: InvestmentActivity[] = [
      // Buy 10 shares of XEQT @ $30 + $5 fee = $305
      makeActivity({
        id: '1',
        accountId: 'nonreg',
        date: '2025-05-01',
        type: 'buy',
        symbol: 'XEQT',
        quantity: 10,
        price: 30,
        fees: 5,
        amount: -305,
      }),
      // Buy 10 more shares of XEQT @ $40 + $5 fee = $405 -> total 20 shares, $710 ACB ($35.50/sh)
      makeActivity({
        id: '2',
        accountId: 'nonreg',
        date: '2026-01-10',
        type: 'buy',
        symbol: 'XEQT',
        quantity: 10,
        price: 40,
        fees: 5,
        amount: -405,
      }),
      // Sell 10 shares of XEQT @ $50 - $5 fee = $495 proceeds vs $355 ACB -> +$140 gain
      makeActivity({
        id: '3',
        accountId: 'nonreg',
        date: '2026-06-15',
        type: 'sell',
        symbol: 'XEQT',
        quantity: 10,
        price: 50,
        fees: 5,
        amount: 495,
      }),
      // Taxable USD dividend: $100 USD * 1.40 = $140 CAD
      makeActivity({
        id: '4',
        accountId: 'nonreg',
        date: '2026-03-15',
        type: 'dividend',
        symbol: 'VOO',
        currency: 'USD',
        amount: 100,
      }),
      // Taxable CAD interest
      makeActivity({
        id: '5',
        accountId: 'nonreg',
        date: '2026-04-01',
        type: 'interest',
        currency: 'CAD',
        amount: 25,
      }),
      // Sheltered TFSA dividend — must be excluded from taxable totals
      makeActivity({
        id: '6',
        accountId: 'tfsa',
        date: '2026-03-20',
        type: 'dividend',
        symbol: 'XEQT',
        currency: 'CAD',
        amount: 500,
      }),
    ];

    const res = computeCanadianTaxSummary(accounts, activities, 1.4, 2026);

    expect(res.nonRegisteredAccountCount).toBe(1);
    expect(res.totalProceedsCad).toBe(495);
    expect(res.totalAdjustedCostBaseCad).toBe(355);
    expect(res.netCapitalGainCad).toBe(140);
    expect(res.taxableCapitalGainCad).toBe(70); // 50% CRA inclusion

    expect(res.taxableDividendsCad).toBe(140);
    expect(res.foreignUsdDividendsCad).toBe(140);
    expect(res.taxableInterestCad).toBe(25);
    expect(res.registeredIncomeExcludedCad).toBe(500);

    // Remaining open ACB position: 10 shares @ $35.50 = $355
    expect(res.acbPositions).toHaveLength(1);
    expect(res.acbPositions[0].symbol).toBe('XEQT');
    expect(res.acbPositions[0].shares).toBe(10);
    expect(res.acbPositions[0].acbTotalCad).toBe(355);
    expect(res.acbPositions[0].acbPerShareCad).toBe(35.5);
  });

  it('clamps taxableCapitalGainCad to 0 when net capital gain is a loss', () => {
    const accounts: Account[] = [
      makeAccount({ id: 'nonreg', name: 'Personal Non-Reg', subtype: 'non_reg' }),
    ];
    const activities: InvestmentActivity[] = [
      makeActivity({
        id: '1',
        accountId: 'nonreg',
        date: '2026-02-01',
        type: 'buy',
        symbol: 'SHOP',
        quantity: 5,
        price: 100,
        amount: -500,
      }),
      makeActivity({
        id: '2',
        accountId: 'nonreg',
        date: '2026-05-01',
        type: 'sell',
        symbol: 'SHOP',
        quantity: 5,
        price: 80,
        amount: 400,
      }),
    ];

    const res = computeCanadianTaxSummary(accounts, activities, 1.35, 2026);
    expect(res.netCapitalGainCad).toBe(-100);
    expect(res.taxableCapitalGainCad).toBe(0);
  });
});
