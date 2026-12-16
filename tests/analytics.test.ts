import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUDGET_SPLIT,
  calculatePayrollDeductions,
  computeAllocations,
  computeDividendSummary,
  computeMonthlyBudgetSummary,
  computePerformanceSeries,
  computeRebalancePlan,
  computeSalarySummary,
  detectRecurringTransactions,
  enrichHoldings,
  getSplitTargetPct,
  resolveBudgetSplit,
  toCad,
} from '@shared/index';
import { computeCanadianTaxSummary } from '@shared/analytics/canadianTax';
import {
  computePortfolioInsights,
  computeTrailingAnnualDividendPerShare,
} from '@shared/analytics/portfolio';
import type {
  Account,
  BenchmarkPoint,
  BudgetCategory,
  BudgetSplitConfig,
  Holding,
  InvestmentActivity,
  MarketQuote,
  PortfolioSnapshot,
  SalaryProfile,
  Transaction,
} from '@shared/types/finance';

const NOW = '2026-12-11T12:00:00.000Z';

function makeAccount(overrides: Partial<Account> & { id: string }): Account {
  return {
    workspace: 'demo',
    connectionId: null,
    externalAccountId: null,
    institution: 'National Bank Direct Brokerage',
    name: 'NBDB TFSA',
    mask: '6101',
    accountClass: 'investment',
    subtype: 'tfsa',
    currency: 'CAD',
    balance: 0,
    creditLimit: null,
    apr: null,
    minimumPayment: null,
    isHidden: false,
    source: 'seed',
    lastSyncedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeHolding(overrides: Partial<Holding> & { id: string; symbol: string }): Holding {
  return {
    workspace: 'demo',
    accountId: 'acc-tfsa',
    name: overrides.symbol,
    quantity: 10,
    avgCost: 100,
    currency: 'CAD',
    assetClass: 'equity',
    sector: 'Broad Market ETF',
    geography: 'Canada',
    targetWeight: 50,
    annualDividendPerShare: 2,
    source: 'seed',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeQuote(overrides: Partial<MarketQuote> & { symbol: string }): MarketQuote {
  return {
    name: overrides.symbol,
    price: 100,
    previousClose: 98,
    changePct: 2.04,
    currency: 'CAD',
    assetType: 'etf',
    source: 'seed',
    fetchedAt: NOW,
    ...overrides,
  };
}

function makeTx(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    workspace: 'demo',
    accountId: 'acc-cheq',
    externalTxId: null,
    date: '2026-12-05',
    description: 'Sample Transaction',
    merchant: 'Sample Merchant',
    amount: -50,
    currency: 'CAD',
    amountCad: -50,
    category: 'Groceries',
    bucket: 'needs',
    isTransfer: false,
    transferPairId: null,
    isRecurring: false,
    pending: false,
    notes: null,
    source: 'seed',
    importBatchId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('Portfolio Analytics', () => {
  it('toCad converts CAD and USD accurately with invalid FX fallback safety', () => {
    expect(toCad(1500, 'CAD', 1.385)).toBe(1500);
    expect(toCad(1000, 'USD', 1.385)).toBeCloseTo(1385, 6);
    expect(toCad(-200, 'USD', 1.4)).toBeCloseTo(-280, 6);
    expect(toCad(0, 'USD', 1.385)).toBe(0);
    expect(Object.is(toCad(-0, 'USD', 1.385), -0)).toBe(false);
    // Fallback to default FX when rate <= 0 or NaN
    expect(toCad(100, 'USD', 0)).toBeCloseTo(138.5, 4);
    expect(toCad(Number.NaN, 'USD', 1.385)).toBe(0);
  });

  it('enrichHoldings computes CAD/USD values, weights, drift, dividends, and quote fallback', () => {
    const accountsById: Record<string, Account> = {
      'acc-tfsa': makeAccount({ id: 'acc-tfsa', name: 'NBDB TFSA', subtype: 'tfsa' }),
      'acc-rrsp': makeAccount({
        id: 'acc-rrsp',
        name: 'NBDB RRSP USD',
        subtype: 'rrsp',
        currency: 'USD',
      }),
    };

    const holdings: Holding[] = [
      makeHolding({
        id: 'h1',
        accountId: 'acc-tfsa',
        symbol: 'XEQT.TO',
        quantity: 100,
        avgCost: 30,
        currency: 'CAD',
        targetWeight: 40,
        annualDividendPerShare: 0.68,
      }),
      makeHolding({
        id: 'h2',
        accountId: 'acc-rrsp',
        symbol: 'MSFT',
        quantity: 10,
        avgCost: 350,
        currency: 'USD',
        targetWeight: 40,
        annualDividendPerShare: 3.0,
      }),
      makeHolding({
        id: 'h3',
        accountId: 'acc-tfsa',
        symbol: 'NOQUOTE.TO',
        quantity: 20,
        avgCost: 50,
        currency: 'CAD',
        targetWeight: 20,
        annualDividendPerShare: 0,
      }),
    ];

    const quotes: Record<string, MarketQuote> = {
      'XEQT.TO': makeQuote({ symbol: 'XEQT.TO', price: 35, previousClose: 34, currency: 'CAD' }),
      MSFT: makeQuote({ symbol: 'MSFT', price: 400, previousClose: 390, currency: 'USD' }),
    };

    const enriched = enrichHoldings(holdings, quotes, accountsById, 1.4);
    expect(enriched).toHaveLength(3);

    const xeqt = enriched[0];
    expect(xeqt.currentPrice).toBe(35);
    expect(xeqt.marketValue).toBe(3500);
    expect(xeqt.marketValueCad).toBe(3500);
    expect(xeqt.costBasisCad).toBe(3000);
    expect(xeqt.unrealizedGainCad).toBe(500);
    expect(xeqt.unrealizedGainPct).toBeCloseTo(16.6667, 3);
    expect(xeqt.dayChangePct).toBeCloseTo(2.9412, 3);
    expect(xeqt.estimatedAnnualDividendCad).toBe(68);
    expect(xeqt.accountName).toBe('NBDB TFSA');
    expect(xeqt.accountSubtype).toBe('tfsa');

    const msft = enriched[1];
    // 10 * 400 = 4000 USD * 1.4 = 5600 CAD
    expect(msft.marketValue).toBe(4000);
    expect(msft.marketValueCad).toBe(5600);
    // costBasis = 10 * 350 = 3500 USD * 1.4 = 4900 CAD
    expect(msft.costBasis).toBe(3500);
    expect(msft.costBasisCad).toBe(4900);
    expect(msft.unrealizedGain).toBe(500);
    expect(msft.unrealizedGainCad).toBe(700);
    expect(msft.estimatedAnnualDividendCad).toBe(42); // 10 * 3 * 1.4
    expect(msft.accountSubtype).toBe('rrsp');

    const noQuote = enriched[2];
    expect(noQuote.currentPrice).toBe(50);
    expect(noQuote.previousClose).toBe(50);
    expect(noQuote.dayChangePct).toBe(0);
    expect(noQuote.marketValueCad).toBe(1000);
    expect(noQuote.unrealizedGainCad).toBe(0);

    // Total = 3500 + 5600 + 1000 = 10100
    const weightSum = enriched.reduce((s, h) => s + h.actualWeight, 0);
    expect(weightSum).toBeCloseTo(100, 2);
    expect(msft.actualWeight).toBeCloseTo((5600 / 10100) * 100, 2);
    expect(msft.weightDrift).toBeCloseTo(msft.actualWeight - 40, 2);
  });

  it('computeAllocations includes uninvested investment cash and excludes banking/hidden accounts', () => {
    const accounts: Account[] = [
      makeAccount({
        id: 'acc-tfsa',
        subtype: 'tfsa',
        accountClass: 'investment',
        currency: 'CAD',
        balance: 1000,
      }),
      makeAccount({
        id: 'acc-rrsp',
        subtype: 'rrsp',
        accountClass: 'investment',
        currency: 'USD',
        balance: 500, // 500 * 1.4 = 700 CAD
      }),
      makeAccount({
        id: 'acc-cheq',
        subtype: 'chequing',
        accountClass: 'banking',
        currency: 'CAD',
        balance: 20000, // Must NOT be included in portfolio allocations
      }),
      makeAccount({
        id: 'acc-hidden',
        subtype: 'fhsa',
        accountClass: 'investment',
        currency: 'CAD',
        balance: 5000,
        isHidden: true,
      }),
    ];

    const holdings = enrichHoldings(
      [
        makeHolding({
          id: 'h1',
          accountId: 'acc-tfsa',
          symbol: 'XEQT.TO',
          quantity: 100,
          avgCost: 33,
          currency: 'CAD',
          assetClass: 'equity',
          sector: 'Broad Market ETF',
        }),
        makeHolding({
          id: 'h2',
          accountId: 'acc-rrsp',
          symbol: 'MSFT',
          quantity: 10,
          avgCost: 350,
          currency: 'USD',
          assetClass: 'equity',
          sector: 'Technology',
        }),
      ],
      {
        'XEQT.TO': makeQuote({ symbol: 'XEQT.TO', price: 33, previousClose: 33 }),
        MSFT: makeQuote({ symbol: 'MSFT', price: 350, previousClose: 350, currency: 'USD' }),
      },
      Object.fromEntries(accounts.map((a) => [a.id, a])),
      1.4,
    );

    // Holdings = 3300 (CAD) + 4900 (USD) = 8200. Investment cash = 1000 (CAD) + 700 (USD) = 1700. Total = 9900.
    const alloc = computeAllocations(holdings, accounts, 1.4);

    const sumPct = (slices: Array<{ pct: number }>) =>
      slices.reduce((sum, s) => sum + s.pct, 0);
    const sumVal = (slices: Array<{ valueCad: number }>) =>
      slices.reduce((sum, s) => sum + s.valueCad, 0);

    expect(sumVal(alloc.byAccountType)).toBeCloseTo(9900, 2);
    expect(sumVal(alloc.byAssetClass)).toBeCloseTo(9900, 2);
    expect(sumVal(alloc.byCurrency)).toBeCloseTo(9900, 2);
    expect(sumVal(alloc.bySector)).toBeCloseTo(9900, 2);

    expect(sumPct(alloc.byAccountType)).toBeCloseTo(100, 2);
    expect(sumPct(alloc.byAssetClass)).toBeCloseTo(100, 2);
    expect(sumPct(alloc.byCurrency)).toBeCloseTo(100, 2);
    expect(sumPct(alloc.bySector)).toBeCloseTo(100, 2);

    const cashAssetSlice = alloc.byAssetClass.find((s) => s.key === 'cash_equiv');
    expect(cashAssetSlice?.valueCad).toBe(1700);

    const usdSlice = alloc.byCurrency.find((s) => s.key === 'USD');
    expect(usdSlice?.valueCad).toBe(5600); // 4900 MSFT + 700 USD cash

    const cashSectorSlice = alloc.bySector.find((s) => s.key === 'Cash');
    expect(cashSectorSlice?.valueCad).toBe(1700);
  });

  it('computePerformanceSeries filters ranges, aligns nearest <= benchmark dates, and rebases to 0%', () => {
    const snapshots: PortfolioSnapshot[] = [
      { id: 's1', workspace: 'demo', date: '2025-11-01', totalValueCad: 90000, contributionsCad: 85000, cashCad: 2000, fxRate: 1.38 },
      { id: 's2', workspace: 'demo', date: '2026-01-05', totalValueCad: 100000, contributionsCad: 90000, cashCad: 2000, fxRate: 1.38 },
      { id: 's3', workspace: 'demo', date: '2026-06-15', totalValueCad: 110000, contributionsCad: 95000, cashCad: 2500, fxRate: 1.38 },
      { id: 's4', workspace: 'demo', date: '2026-11-20', totalValueCad: 115000, contributionsCad: 98000, cashCad: 3000, fxRate: 1.385 },
      { id: 's5', workspace: 'demo', date: '2026-12-11', totalValueCad: 120000, contributionsCad: 100000, cashCad: 3000, fxRate: 1.385 },
    ];

    const sp500: BenchmarkPoint[] = [
      { symbol: '^GSPC', date: '2025-10-30', close: 5000 },
      { symbol: '^GSPC', date: '2026-01-02', close: 5500 },
      { symbol: '^GSPC', date: '2026-06-12', close: 5775 },
      { symbol: '^GSPC', date: '2026-11-18', close: 6050 },
      { symbol: '^GSPC', date: '2026-12-11', close: 6160 },
    ];

    const tsx: BenchmarkPoint[] = [
      { symbol: '^GSPTSE', date: '2026-01-05', close: 24000 },
      { symbol: '^GSPTSE', date: '2026-12-10', close: 26400 },
    ];

    const ytd = computePerformanceSeries(snapshots, sp500, tsx, 'YTD');
    expect(ytd.map((p) => p.date)).toEqual(['2026-01-05', '2026-06-15', '2026-11-20', '2026-12-11']);
    expect(ytd[0].portfolioReturnPct).toBe(0);
    expect(ytd[0].sp500ReturnPct).toBe(0); // aligned to 2026-01-02 (5500)
    expect(ytd[0].tsxReturnPct).toBe(0); // aligned to 2026-01-05 (24000)

    expect(ytd[1].portfolioReturnPct).toBe(10); // (110k - 100k)/100k
    expect(ytd[1].sp500ReturnPct).toBe(5); // (5775 - 5500)/5500
    expect(ytd[1].tsxReturnPct).toBe(0); // still nearest <= 2026-06-15 is 2026-01-05

    expect(ytd[3].portfolioReturnPct).toBe(20);
    expect(ytd[3].sp500ReturnPct).toBe(12); // (6160 - 5500)/5500
    expect(ytd[3].tsxReturnPct).toBe(10); // (26400 - 24000)/24000

    const oneMonth = computePerformanceSeries(snapshots, sp500, tsx, '1M');
    expect(oneMonth.map((p) => p.date)).toEqual(['2026-11-20', '2026-12-11']);
    expect(oneMonth[0].portfolioReturnPct).toBe(0);
    expect(oneMonth[0].sp500ReturnPct).toBe(0);

    // ALL includes 2025-11-01 where TSX has no <= date point yet
    const all = computePerformanceSeries(snapshots, sp500, tsx, 'ALL');
    expect(all).toHaveLength(5);
    expect(all[0].tsxReturnPct).toBeNull();
    expect(all[1].tsxReturnPct).toBe(0); // TSX rebases at first available point in range

    expect(computePerformanceSeries([], sp500, tsx, '1Y')).toEqual([]);
  });

  it('computeRebalancePlan handles buy-only vs full rebalance and USD FX share estimation', () => {
    const accountsById: Record<string, Account> = {
      'acc-tfsa': makeAccount({ id: 'acc-tfsa', subtype: 'tfsa' }),
      'acc-rrsp': makeAccount({ id: 'acc-rrsp', subtype: 'rrsp', currency: 'USD' }),
    };

    const holdings = enrichHoldings(
      [
        makeHolding({
          id: 'h1',
          accountId: 'acc-tfsa',
          symbol: 'XEQT.TO',
          quantity: 100,
          avgCost: 50,
          currency: 'CAD',
          targetWeight: 50,
        }),
        makeHolding({
          id: 'h2',
          accountId: 'acc-tfsa',
          symbol: 'VFV.TO',
          quantity: 20,
          avgCost: 100,
          currency: 'CAD',
          targetWeight: 30,
        }),
        makeHolding({
          id: 'h3',
          accountId: 'acc-rrsp',
          symbol: 'MSFT',
          quantity: 5,
          avgCost: 400,
          currency: 'USD',
          targetWeight: 20,
        }),
      ],
      {
        // Values at FX 1.4: XEQT = 6000 CAD (60%), VFV = 2000 CAD (20%), MSFT = 5*285.714... wait let's use exact prices
        'XEQT.TO': makeQuote({ symbol: 'XEQT.TO', price: 60, previousClose: 60 }), // 6000 CAD
        'VFV.TO': makeQuote({ symbol: 'VFV.TO', price: 100, previousClose: 100 }), // 2000 CAD
        MSFT: makeQuote({ symbol: 'MSFT', price: 285.7142857, previousClose: 285.7142857, currency: 'USD' }),
      },
      accountsById,
      1.4,
    );

    // Re-create clean exact USD price: 4 shares * 250 USD * 1.4 = 1400? Wait: 5 shares * 200 USD * 1.4 = 1400 -> let's use price 200 USD, qty 5 => 1400 CAD, XEQT=6600, VFV=2000 -> total 10,000
    const cleanHoldings = enrichHoldings(
      [
        makeHolding({ id: 'h1', symbol: 'XEQT.TO', quantity: 110, avgCost: 50, currency: 'CAD', targetWeight: 50 }), // 6600 CAD
        makeHolding({ id: 'h2', symbol: 'VFV.TO', quantity: 20, avgCost: 90, currency: 'CAD', targetWeight: 30 }), // 2000 CAD
        makeHolding({ id: 'h3', symbol: 'MSFT', quantity: 5, avgCost: 180, currency: 'USD', targetWeight: 20 }), // 5*200*1.4 = 1400 CAD
      ],
      {
        'XEQT.TO': makeQuote({ symbol: 'XEQT.TO', price: 60, previousClose: 60 }),
        'VFV.TO': makeQuote({ symbol: 'VFV.TO', price: 100, previousClose: 100 }),
        MSFT: makeQuote({ symbol: 'MSFT', price: 200, previousClose: 200, currency: 'USD' }),
      },
      accountsById,
      1.4,
    );

    // Total current = 10,000. Add contribution = 2,000 => Total after = 12,000.
    // Targets after: XEQT = 6,000 (gap = -600, overweight!), VFV = 3,600 (gap = +1,600), MSFT = 2,400 (gap = +1,000).
    // Buy-only positive gaps = 1,600 + 1,000 = 2,600.
    // VFV allocation = 2000 * (1600/2600) = 1230.77 CAD => 12.3077 shares.
    // MSFT allocation = 2000 * (1000/2600) = 769.23 CAD => (769.23 / 1.4) / 200 = 2.7473 shares.
    const buyOnly = computeRebalancePlan(cleanHoldings, {}, 2000, false, 1.4);
    expect(buyOnly.totalPortfolioAfterContributionCad).toBe(12000);
    expect(buyOnly.suggestions.every((s) => s.action !== 'sell')).toBe(true);

    const sXeqt = buyOnly.suggestions.find((s) => s.symbol === 'XEQT.TO')!;
    const sVfv = buyOnly.suggestions.find((s) => s.symbol === 'VFV.TO')!;
    const sMsft = buyOnly.suggestions.find((s) => s.symbol === 'MSFT')!;

    expect(sXeqt.action).toBe('hold');
    expect(sXeqt.amountCad).toBe(0);
    expect(sVfv.action).toBe('buy');
    expect(sVfv.amountCad).toBeCloseTo(1230.77, 2);
    expect(sVfv.estimatedShares).toBeCloseTo(12.3077, 3);
    expect(sMsft.action).toBe('buy');
    expect(sMsft.amountCad).toBeCloseTo(769.23, 2);
    // Native USD shares = 769.23 / 1.4 / 200 = 2.74725
    expect(sMsft.estimatedShares).toBeCloseTo(2.7473, 3);

    // Full rebalance (allowSells = true)
    const full = computeRebalancePlan(cleanHoldings, {}, 2000, true, 1.4);
    const fXeqt = full.suggestions.find((s) => s.symbol === 'XEQT.TO')!;
    const fVfv = full.suggestions.find((s) => s.symbol === 'VFV.TO')!;
    const fMsft = full.suggestions.find((s) => s.symbol === 'MSFT')!;

    expect(fXeqt.action).toBe('sell');
    expect(fXeqt.amountCad).toBe(600);
    expect(fXeqt.estimatedShares).toBe(10); // 600 / 60
    expect(fVfv.action).toBe('buy');
    expect(fVfv.amountCad).toBe(1600);
    expect(fVfv.estimatedShares).toBe(16);
    expect(fMsft.action).toBe('buy');
    expect(fMsft.amountCad).toBe(1000);
    expect(fMsft.estimatedShares).toBeCloseTo(1000 / 1.4 / 200, 3);

    // Override targets test
    const overridden = computeRebalancePlan(cleanHoldings, {}, 1000, true, 1.4, {
      'XEQT.TO': 60,
      'VFV.TO': 20,
      MSFT: 20,
    });
    expect(overridden.suggestions.find((s) => s.symbol === 'XEQT.TO')?.targetWeightPct).toBe(60);
    expect(overridden.suggestions.find((s) => s.symbol === 'MSFT')?.amountCad).toBe(800);
  });

  it('computeDividendSummary calculates YTD, trailing 12m, yield, and monthly CAD totals', () => {
    const accountsById = {
      'acc-tfsa': makeAccount({ id: 'acc-tfsa' }),
    };
    const enriched = enrichHoldings(
      [
        makeHolding({
          id: 'h1',
          symbol: 'VDY.TO',
          quantity: 100,
          avgCost: 45,
          currency: 'CAD',
          annualDividendPerShare: 2.4,
        }),
        makeHolding({
          id: 'h2',
          symbol: 'MSFT',
          quantity: 10,
          avgCost: 400,
          currency: 'USD',
          annualDividendPerShare: 4.0,
        }),
      ],
      {
        'VDY.TO': makeQuote({ symbol: 'VDY.TO', price: 50, previousClose: 50 }), // 5000 CAD
        MSFT: makeQuote({ symbol: 'MSFT', price: 357.142857, previousClose: 357.142857, currency: 'USD' }), // ~5000 CAD at 1.4
      },
      accountsById,
      1.4,
    );

    const activities: InvestmentActivity[] = [
      // Prior year Dec 05 -> older than 12m relative to 2026-12-11
      {
        id: 'a0',
        workspace: 'demo',
        accountId: 'acc-tfsa',
        date: '2025-12-05',
        type: 'dividend',
        symbol: 'VDY.TO',
        description: 'Old div',
        quantity: null,
        price: null,
        amount: 20,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'seed',
        createdAt: NOW,
      },
      // Dec 20 2025 -> within trailing 12m relative to 2026-12-11, NOT YTD 2026
      {
        id: 'a1',
        workspace: 'demo',
        accountId: 'acc-tfsa',
        date: '2025-12-20',
        type: 'dividend',
        symbol: 'MSFT',
        description: 'US div',
        quantity: null,
        price: null,
        amount: 10, // 14 CAD
        currency: 'USD',
        fees: 0,
        externalActivityId: null,
        source: 'seed',
        createdAt: NOW,
      },
      // 2026 dividends
      {
        id: 'a2',
        workspace: 'demo',
        accountId: 'acc-tfsa',
        date: '2026-06-15',
        type: 'dividend',
        symbol: 'VDY.TO',
        description: 'Mid-year div',
        quantity: null,
        price: null,
        amount: 120,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'seed',
        createdAt: NOW,
      },
      {
        id: 'a3',
        workspace: 'demo',
        accountId: 'acc-tfsa',
        date: '2026-12-10',
        type: 'dividend',
        symbol: 'MSFT',
        description: 'Dec div',
        quantity: null,
        price: null,
        amount: 10, // 14 CAD
        currency: 'USD',
        fees: 0,
        externalActivityId: null,
        source: 'seed',
        createdAt: NOW,
      },
      // Buy activity should be ignored
      {
        id: 'a4',
        workspace: 'demo',
        accountId: 'acc-tfsa',
        date: '2026-12-11',
        type: 'buy',
        symbol: 'VDY.TO',
        description: 'Buy',
        quantity: 10,
        price: 50,
        amount: -500,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'seed',
        createdAt: NOW,
      },
    ];

    const summary = computeDividendSummary(activities, enriched, 1.4, '2026-12-11');
    expect(summary.ytdDividendsCad).toBe(134); // 120 + 14
    expect(summary.trailing12mDividendsCad).toBe(148); // 14 + 120 + 14
    // Estimated annual: 100*2.4 = 240 CAD + 10*4*1.4 = 56 CAD => 296 CAD
    expect(summary.estimatedAnnualDividendCad).toBe(296);
    // Total value = 5000 + 5000 = 10000 -> yield 2.96%
    expect(summary.portfolioYieldPct).toBeCloseTo(2.96, 2);
    expect(summary.monthlyDividends).toEqual([
      { month: '2025-12', amountCad: 34 }, // 20 + 14
      { month: '2026-06', amountCad: 120 },
      { month: '2026-12', amountCad: 14 },
    ]);
  });
});

describe('Budget & Salary Analytics', () => {
  it('computeSalarySummary handles weekly, biweekly, semimonthly, monthly, and null profiles', () => {
    expect(computeSalarySummary(null)).toEqual({
      paychecksPerYear: 0,
      monthlyGrossCad: 0,
      monthlyNetCad: 0,
      monthlyDeductionsCad: 0,
      monthlyEmployerMatchCad: 0,
      effectiveDeductionPct: 0,
    });

    const qcBiweekly: SalaryProfile = {
      id: 'sal-1',
      workspace: 'demo',
      name: 'Quebec Bi-Weekly',
      payFrequency: 'biweekly',
      grossPerPay: 3450,
      netPerPay: 2258.16,
      deductions: [
        { id: 'd1', label: 'Fed Tax', amount: 412.5, kind: 'tax' },
        { id: 'd2', label: 'QC Tax', amount: 478.2, kind: 'tax' },
        { id: 'd3', label: 'QPP', amount: 196.4, kind: 'statutory' },
        { id: 'd4', label: 'EI', amount: 45.2, kind: 'statutory' },
        { id: 'd5', label: 'QPIP', amount: 17.04, kind: 'statutory' },
        { id: 'd6', label: 'Health', amount: 42.5, kind: 'benefit' },
        { id: 'd7', label: 'Employer Match', amount: 138, kind: 'retirement_match', isEmployerMatch: true },
      ],
      employerMatchPerPay: 138,
      province: 'QC',
      updatedAt: NOW,
    };

    const biweeklySummary = computeSalarySummary(qcBiweekly);
    expect(biweeklySummary.paychecksPerYear).toBe(26);
    expect(biweeklySummary.monthlyGrossCad).toBe(7475); // 3450 * 26 / 12
    expect(biweeklySummary.monthlyNetCad).toBe(4892.68); // 2258.16 * 26 / 12
    expect(biweeklySummary.monthlyDeductionsCad).toBe(2582.32); // 1191.84 * 26 / 12
    expect(biweeklySummary.monthlyEmployerMatchCad).toBe(299); // 138 * 26 / 12
    expect(biweeklySummary.effectiveDeductionPct).toBeCloseTo(34.5461, 2);

    const weekly = computeSalarySummary({
      ...qcBiweekly,
      payFrequency: 'weekly',
      grossPerPay: 1200,
      netPerPay: 900,
      deductions: [],
      employerMatchPerPay: 60,
    });
    expect(weekly.paychecksPerYear).toBe(52);
    expect(weekly.monthlyGrossCad).toBe(5200);
    expect(weekly.monthlyNetCad).toBe(3900);
    expect(weekly.monthlyDeductionsCad).toBe(1300);
    expect(weekly.monthlyEmployerMatchCad).toBe(260);

    const semimonthly = computeSalarySummary({
      ...qcBiweekly,
      payFrequency: 'semimonthly',
      grossPerPay: 3000,
      netPerPay: 2100,
      deductions: [],
      employerMatchPerPay: 150,
    });
    expect(semimonthly.paychecksPerYear).toBe(24);
    expect(semimonthly.monthlyGrossCad).toBe(6000);
    expect(semimonthly.monthlyNetCad).toBe(4200);

    const monthly = computeSalarySummary({
      ...qcBiweekly,
      payFrequency: 'monthly',
      grossPerPay: 6000,
      netPerPay: 4200,
      deductions: [],
      employerMatchPerPay: 250,
    });
    expect(monthly.paychecksPerYear).toBe(12);
    expect(monthly.monthlyGrossCad).toBe(6000);
    expect(monthly.monthlyNetCad).toBe(4200);
  });

  it('computeMonthlyBudgetSummary excludes transfers, tracks pacing, 50/30/20 buckets, and overspent', () => {
    const categories: BudgetCategory[] = [
      { id: 'c1', workspace: 'demo', name: 'Groceries', bucket: 'needs', monthlyLimit: 600, color: '#10b981', sortOrder: 1, createdAt: NOW, updatedAt: NOW },
      { id: 'c2', workspace: 'demo', name: 'Housing & Rent', bucket: 'needs', monthlyLimit: 1800, color: '#2563eb', sortOrder: 2, createdAt: NOW, updatedAt: NOW },
      { id: 'c3', workspace: 'demo', name: 'Dining & Coffee', bucket: 'wants', monthlyLimit: 200, color: '#f59e0b', sortOrder: 3, createdAt: NOW, updatedAt: NOW },
      { id: 'c4', workspace: 'demo', name: 'Subscriptions', bucket: 'wants', monthlyLimit: 100, color: '#8b5cf6', sortOrder: 4, createdAt: NOW, updatedAt: NOW },
      { id: 'c5', workspace: 'demo', name: 'Savings & Investing', bucket: 'savings', monthlyLimit: 1000, color: '#22c55e', sortOrder: 5, createdAt: NOW, updatedAt: NOW },
    ];

    const transactions: Transaction[] = [
      // Income
      makeTx({ id: 't1', date: '2026-06-01', amount: 5000, amountCad: 5000, category: 'Payroll', bucket: 'income' }),
      // Needs: 1800 + 400 - 50 refund = 2150
      makeTx({ id: 't2', date: '2026-06-01', amount: -1800, amountCad: -1800, category: 'Housing & Rent', bucket: 'needs' }),
      makeTx({ id: 't3', date: '2026-06-08', amount: -400, amountCad: -400, category: 'Groceries', bucket: 'needs' }),
      makeTx({ id: 't4', date: '2026-06-10', amount: 50, amountCad: 50, category: 'Groceries', bucket: 'needs' }),
      // Wants: 260 (over 200 limit!) + 80 (80% at 50% month elapsed -> watch!)
      makeTx({ id: 't5', date: '2026-06-12', amount: -260, amountCad: -260, category: 'Dining & Coffee', bucket: 'wants' }),
      makeTx({ id: 't6', date: '2026-06-14', amount: -80, amountCad: -80, category: 'Subscriptions', bucket: 'wants' }),
      // Transfers that MUST be excluded from both income & spending
      makeTx({ id: 't7', date: '2026-06-05', amount: -1000, amountCad: -1000, category: 'Investment Transfer', bucket: 'transfer', isTransfer: true }),
      makeTx({ id: 't8', date: '2026-06-05', amount: 1000, amountCad: 1000, category: 'Investment Transfer', bucket: 'transfer', isTransfer: true }),
      makeTx({ id: 't9', date: '2026-06-06', amount: -500, amountCad: -500, category: 'Credit Card Payment', bucket: 'wants', isTransfer: true }),
      // Different month should be excluded
      makeTx({ id: 't10', date: '2026-05-25', amount: -999, amountCad: -999, category: 'Groceries', bucket: 'needs' }),
    ];

    // June has 30 days; asOfDate = 2026-06-15 => elapsed = 0.5
    const summary = computeMonthlyBudgetSummary(transactions, categories, '2026-06', '2026-06-15');

    expect(summary.actualIncomeCad).toBe(5000);
    expect(summary.totalSpentCad).toBe(2490); // 2150 needs + 340 wants
    expect(summary.totalBudgetedCad).toBe(3700); // 600+1800+200+100+1000
    expect(summary.netSavingsCad).toBe(2510); // 5000 - 2490
    expect(summary.savingsRatePct).toBeCloseTo(50.2, 2);
    expect(summary.monthElapsedRatio).toBe(0.5);

    const groceries = summary.categories.find((c) => c.name === 'Groceries')!;
    expect(groceries.spentCad).toBe(350);
    expect(groceries.remainingCad).toBe(250);
    expect(groceries.pacingRatio).toBeCloseTo(350 / (600 * 0.5), 3); // 1.1667
    expect(groceries.pacingStatus).toBe('watch');

    const dining = summary.categories.find((c) => c.name === 'Dining & Coffee')!;
    expect(dining.spentCad).toBe(260);
    expect(dining.pacingStatus).toBe('over');

    const savingsCat = summary.categories.find((c) => c.name === 'Savings & Investing')!;
    expect(savingsCat.spentCad).toBe(0);
    expect(savingsCat.pacingStatus).toBe('on_track');

    expect(summary.topOverspent).toEqual([
      { category: 'Dining & Coffee', spentCad: 260, limitCad: 200 },
    ]);

    const needsBucket = summary.bucketBreakdown.find((b) => b.bucket === 'needs')!;
    const wantsBucket = summary.bucketBreakdown.find((b) => b.bucket === 'wants')!;
    const savingsBucket = summary.bucketBreakdown.find((b) => b.bucket === 'savings')!;
    expect(needsBucket.targetPct).toBe(50);
    expect(wantsBucket.targetPct).toBe(30);
    expect(savingsBucket.targetPct).toBe(20);
    expect(needsBucket.spentCad).toBe(2150);
    expect(wantsBucket.spentCad).toBe(340);
    expect(savingsBucket.spentCad).toBe(2510);
  });

  it('detectRecurringTransactions identifies biweekly, monthly, quarterly, and annual items while rejecting irregular spending', () => {
    const txs: Transaction[] = [
      // Biweekly income (14d)
      makeTx({ id: 'p1', date: '2026-10-09', merchant: 'Employeur Tech Montréal', amount: 2258.16, amountCad: 2258.16, bucket: 'income', category: 'Payroll' }),
      makeTx({ id: 'p2', date: '2026-10-23', merchant: 'Employeur Tech Montréal', amount: 2258.16, amountCad: 2258.16, bucket: 'income', category: 'Payroll' }),
      makeTx({ id: 'p3', date: '2026-11-06', merchant: 'Employeur Tech Montreal', amount: 2258.16, amountCad: 2258.16, bucket: 'income', category: 'Payroll' }),
      // Monthly expense with store # normalization
      makeTx({ id: 'r1', date: '2026-09-08', merchant: 'Spotify Canada #101', amount: -12.64, amountCad: -12.64, bucket: 'wants', category: 'Subscriptions' }),
      makeTx({ id: 'r2', date: '2026-10-08', merchant: 'SPOTIFY CANADA #202', amount: -12.64, amountCad: -12.64, bucket: 'wants', category: 'Subscriptions' }),
      makeTx({ id: 'r3', date: '2026-11-08', merchant: 'Spotify Canada', amount: -12.64, amountCad: -12.64, bucket: 'wants', category: 'Subscriptions' }),
      // Quarterly (~90d)
      makeTx({ id: 'q1', date: '2026-03-01', merchant: 'City Water Tax', amount: -145, amountCad: -145, bucket: 'needs', category: 'Utilities' }),
      makeTx({ id: 'q2', date: '2026-06-01', merchant: 'City Water Tax', amount: -148, amountCad: -148, bucket: 'needs', category: 'Utilities' }),
      // Annual (~365d)
      makeTx({ id: 'y1', date: '2025-11-15', merchant: 'Amazon Prime Canada', amount: -113.85, amountCad: -113.85, bucket: 'wants', category: 'Subscriptions' }),
      makeTx({ id: 'y2', date: '2026-11-15', merchant: 'Amazon Prime Canada', amount: -113.85, amountCad: -113.85, bucket: 'wants', category: 'Subscriptions' }),
      // Irregular amounts/intervals -> must NOT be detected
      makeTx({ id: 'i1', date: '2026-10-01', merchant: 'Tim Hortons', amount: -4.5, amountCad: -4.5, bucket: 'wants', category: 'Dining & Coffee' }),
      makeTx({ id: 'i2', date: '2026-10-06', merchant: 'Tim Hortons', amount: -18.9, amountCad: -18.9, bucket: 'wants', category: 'Dining & Coffee' }),
      makeTx({ id: 'i3', date: '2026-11-02', merchant: 'Tim Hortons', amount: -6.2, amountCad: -6.2, bucket: 'wants', category: 'Dining & Coffee' }),
      // Single occurrence -> must NOT be detected
      makeTx({ id: 's1', date: '2026-11-20', merchant: 'OneTime Dentist', amount: -250, amountCad: -250, bucket: 'needs', category: 'Healthcare' }),
      // Transfer -> must NOT be detected even if monthly
      makeTx({ id: 'tr1', date: '2026-10-05', merchant: 'NBDB TFSA Transfer', amount: -450, amountCad: -450, bucket: 'transfer', isTransfer: true }),
      makeTx({ id: 'tr2', date: '2026-11-05', merchant: 'NBDB TFSA Transfer', amount: -450, amountCad: -450, bucket: 'transfer', isTransfer: true }),
    ];

    const detected = detectRecurringTransactions(txs);
    const byNorm = Object.fromEntries(detected.map((d) => [d.normalizedMerchant, d]));

    expect(byNorm['employeur tech montreal']?.cadence).toBe('biweekly');
    expect(byNorm['employeur tech montreal']?.isIncome).toBe(true);
    expect(byNorm['employeur tech montreal']?.nextDueDate).toBe('2026-11-20');

    expect(byNorm['spotify canada']?.cadence).toBe('monthly');
    expect(byNorm['spotify canada']?.isIncome).toBe(false);
    expect(byNorm['spotify canada']?.nextDueDate).toBe('2026-12-08');

    expect(byNorm['city water tax']?.cadence).toBe('quarterly');
    expect(byNorm['amazon prime canada']?.cadence).toBe('annual');

    expect(byNorm['tim hortons']).toBeUndefined();
    expect(byNorm['onetime dentist']).toBeUndefined();
    expect(byNorm['nbdb tfsa transfer']).toBeUndefined();
  });
});

describe('calculatePayrollDeductions', () => {
  it('computes 2026 Quebec biweekly taxes, QPP, reduced QC EI, and QPIP for $2,240 gross', () => {
    const res = calculatePayrollDeductions({
      province: 'QC',
      payFrequency: 'biweekly',
      grossPerPay: 2240,
    });

    expect(res.annualGross).toBe(58240);
    expect(res.pensionLabel).toBe('QPP (RRQ)');
    // QPP: (58240 - 3500) * 6.30% / 26 = 132.64
    expect(res.pensionPlan).toBeCloseTo(132.64, 2);
    // QC EI: 58240 * 1.30% / 26 = 29.12
    expect(res.ei).toBeCloseTo(29.12, 2);
    // QPIP: 58240 * 0.43% / 26 = 9.63
    expect(res.qpip).toBeCloseTo(9.63, 2);
    expect(res.federalTax).toBeGreaterThan(150);
    expect(res.provincialTax).toBeGreaterThan(150);
    expect(res.netPerPay).toBeCloseTo(2240 - res.totalStatutoryAndTax, 2);
    expect(res.deductions).toHaveLength(5);
  });

  it('computes Ontario biweekly CPP and ROC EI with zero QPIP', () => {
    const res = calculatePayrollDeductions({
      province: 'ON',
      payFrequency: 'biweekly',
      grossPerPay: 3000,
    });

    expect(res.annualGross).toBe(78000);
    expect(res.pensionLabel).toBe('CPP');
    expect(res.qpip).toBe(0);
    // ROC EI capped at $68,900 * 1.63% / 26 = 43.20
    expect(res.ei).toBeCloseTo(43.2, 2);
    expect(res.deductions).toHaveLength(4);
    expect(res.netPerPay).toBeLessThan(3000);
    expect(res.netPerPay).toBeGreaterThan(1800);
  });

  it('respects 2026 annual QPP/EI/QPIP maximums for high-income earners', () => {
    const res = calculatePayrollDeductions({
      province: 'QC',
      payFrequency: 'biweekly',
      grossPerPay: 10000,
    });

    // Annual max QPP = $4,895.30 -> / 26 = $188.28
    expect(res.pensionPlan).toBeCloseTo(188.28, 2);
    // Annual max QC EI = $895.70 -> / 26 = $34.45
    expect(res.ei).toBeCloseTo(34.45, 2);
    // Annual max QPIP = $442.90 -> / 26 = $17.03
    expect(res.qpip).toBeCloseTo(17.03, 2);
  });
});

describe('computePerformanceSeries short ranges (1D & 1W)', () => {
  const snapshots: PortfolioSnapshot[] = [
    { id: 's1', workspace: 'demo', date: '2026-12-01', totalValueCad: 10000, contributionsCad: 9000, marketGainCad: 1000 },
    { id: 's2', workspace: 'demo', date: '2026-12-04', totalValueCad: 10150, contributionsCad: 9000, marketGainCad: 1150 },
    { id: 's3', workspace: 'demo', date: '2026-12-10', totalValueCad: 10300, contributionsCad: 9000, marketGainCad: 1300 },
    { id: 's4', workspace: 'demo', date: '2026-12-11', totalValueCad: 10400, contributionsCad: 9000, marketGainCad: 1400 },
  ];

  it('filters to last 1 day for 1D and last 7 days for 1W', () => {
    const oneDay = computePerformanceSeries(snapshots, [], [], '1D');
    expect(oneDay.map((p) => p.date)).toEqual(['2026-12-10', '2026-12-11']);

    const oneWeek = computePerformanceSeries(snapshots, [], [], '1W');
    expect(oneWeek.map((p) => p.date)).toEqual(['2026-12-04', '2026-12-10', '2026-12-11']);
  });
});

describe('computeTrailingAnnualDividendPerShare', () => {
  it('sums positive dividend events within the trailing 365 days', () => {
    const nowSec = Math.floor(Date.UTC(2026, 11, 15) / 1000);
    const daysAgo = (d: number) => nowSec - d * 24 * 60 * 60;

    const total = computeTrailingAnnualDividendPerShare(
      {
        old: { amount: 0.5, date: daysAgo(400) },
        q1: { amount: 0.25, date: daysAgo(300) },
        q2: { amount: 0.25, date: daysAgo(210) },
        q3: { amount: 0.3, date: daysAgo(120) },
        q4: { amount: 0.3, date: daysAgo(30) },
        bad: { amount: -1, date: daysAgo(10) },
      },
      nowSec,
    );
    expect(total).toBeCloseTo(1.1, 4);
  });

  it('returns 0 for missing or empty dividends map', () => {
    expect(computeTrailingAnnualDividendPerShare(undefined)).toBe(0);
    expect(computeTrailingAnnualDividendPerShare({})).toBe(0);
  });
});

describe('computePortfolioInsights', () => {
  it('computes alpha, max drawdown, USD exposure, and top/lagging performers', () => {
    const series = [
      {
        date: '2026-01-01',
        portfolioValueCad: 10000,
        contributionsCad: 10000,
        portfolioReturnPct: 0,
        sp500ReturnPct: 0,
        tsxReturnPct: 0,
      },
      {
        date: '2026-02-01',
        portfolioValueCad: 12000,
        contributionsCad: 10000,
        portfolioReturnPct: 20,
        sp500ReturnPct: 10,
        tsxReturnPct: 8,
      },
      {
        date: '2026-03-01',
        portfolioValueCad: 9600,
        contributionsCad: 10000,
        portfolioReturnPct: -4,
        sp500ReturnPct: 5,
        tsxReturnPct: -1,
      },
    ];

    const holdings = enrichHoldings(
      [
        {
          id: 'h1',
          workspace: 'demo',
          accountId: 'a1',
          symbol: 'AAPL',
          name: 'Apple',
          quantity: 10,
          avgCost: 100,
          currency: 'USD',
          assetClass: 'equity',
          sector: 'Technology',
          geography: 'US',
          targetWeight: 50,
          annualDividendPerShare: 1,
          source: 'manual',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'h2',
          workspace: 'demo',
          accountId: 'a1',
          symbol: 'XEQT.TO',
          name: 'iShares XEQT',
          quantity: 100,
          avgCost: 30,
          currency: 'CAD',
          assetClass: 'equity',
          sector: 'Broad Market',
          geography: 'Global',
          targetWeight: 50,
          annualDividendPerShare: 0.6,
          source: 'manual',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
      {
        AAPL: { symbol: 'AAPL', name: 'Apple', price: 150, previousClose: 145, changePct: 3.4, currency: 'USD', assetType: 'equity', source: 'yahoo', fetchedAt: '' },
        'XEQT.TO': { symbol: 'XEQT.TO', name: 'iShares XEQT', price: 27, previousClose: 28, changePct: -3.5, currency: 'CAD', assetType: 'etf', source: 'yahoo', fetchedAt: '' },
      },
      { a1: { id: 'a1', workspace: 'demo', institution: 'Test', name: 'TFSA', mask: null, accountClass: 'investment', subtype: 'tfsa', currency: 'CAD', balance: 0, creditLimit: null, apr: null, minimumPayment: null, isHidden: false, externalAccountId: null, connectionId: null, lastSyncedAt: null, createdAt: '', updatedAt: '' } },
      1.4,
    );

    const insights = computePortfolioInsights(series, holdings, 0, 2100 + 2700);
    expect(insights.portfolioReturnPct).toBe(-4);
    expect(insights.alphaVsSp500Pct).toBe(-9);
    expect(insights.alphaVsTsxPct).toBe(-3);
    expect(insights.maxDrawdownPct).toBe(-20);
    expect(insights.usdExposurePct).toBeCloseTo((2100 / 4800) * 100, 1);
    expect(insights.bestPerformer?.symbol).toBe('AAPL');
    expect(insights.worstPerformer?.symbol).toBe('XEQT.TO');
  });
});

describe('Wave 3 360° Integration Analytics', () => {
  it('computeMonthlyBudgetSummary honors custom BudgetSplitConfig vs default 50/30/20 and rolls up parentId', () => {
    expect(DEFAULT_BUDGET_SPLIT).toEqual({ needs: 50, wants: 30, savings: 20 });
    expect(resolveBudgetSplit(null)).toEqual({ needs: 50, wants: 30, savings: 20 });
    expect(resolveBudgetSplit({ needs: 70, wants: 40, savings: 10 })).toEqual({
      needs: 50,
      wants: 30,
      savings: 20,
    });
    expect(getSplitTargetPct('needs', { needs: 60, wants: 25, savings: 15 })).toBe(60);
    expect(getSplitTargetPct('wants', { needs: 60, wants: 25, savings: 15 })).toBe(25);
    expect(getSplitTargetPct('savings', { needs: 60, wants: 25, savings: 15 })).toBe(15);

    const categories: BudgetCategory[] = [
      { id: 'c-food', workspace: 'demo', name: 'Food', bucket: 'needs', parentId: null, monthlyLimit: 700, color: '#10b981', sortOrder: 1, createdAt: NOW, updatedAt: NOW },
      { id: 'c-coffee', workspace: 'demo', name: 'Coffee Beans', bucket: 'needs', parentId: 'c-food', monthlyLimit: 150, color: '#059669', sortOrder: 2, createdAt: NOW, updatedAt: NOW },
      { id: 'c-dining', workspace: 'demo', name: 'Dining Out', bucket: 'wants', parentId: null, monthlyLimit: 300, color: '#f59e0b', sortOrder: 3, createdAt: NOW, updatedAt: NOW },
      { id: 'c-save', workspace: 'demo', name: 'Savings', bucket: 'savings', parentId: null, monthlyLimit: 1000, color: '#22c55e', sortOrder: 4, createdAt: NOW, updatedAt: NOW },
    ];

    const txs: Transaction[] = [
      makeTx({ id: 'i1', date: '2026-11-01', amount: 5000, amountCad: 5000, category: 'Payroll', bucket: 'income' }),
      makeTx({ id: 'e1', date: '2026-11-05', amount: -500, amountCad: -500, category: 'Food', bucket: 'needs' }),
      makeTx({ id: 'e2', date: '2026-11-08', amount: -100, amountCad: -100, category: 'Coffee Beans', bucket: 'needs' }),
      makeTx({ id: 'e3', date: '2026-11-12', amount: -250, amountCad: -250, category: 'Dining Out', bucket: 'wants' }),
    ];

    const defaultSummary = computeMonthlyBudgetSummary(txs, categories, '2026-11', '2026-11-15');
    expect(defaultSummary.bucketBreakdown.map((b) => [b.bucket, b.targetPct])).toEqual([
      ['needs', 50],
      ['wants', 30],
      ['savings', 20],
    ]);

    const customSplit: BudgetSplitConfig = { needs: 60, wants: 25, savings: 15 };
    const customSummary = computeMonthlyBudgetSummary(
      txs,
      categories,
      '2026-11',
      '2026-11-15',
      customSplit,
    );
    expect(customSummary.bucketBreakdown.map((b) => [b.bucket, b.targetPct])).toEqual([
      ['needs', 60],
      ['wants', 25],
      ['savings', 15],
    ]);
    // Parent Food category includes Coffee Beans child spend without double-counting child limit in totalBudgetedCad
    const foodCat = customSummary.categories.find((c) => c.id === 'c-food')!;
    expect(foodCat.spentCad).toBe(600);
    expect(customSummary.totalBudgetedCad).toBe(2000); // 700 + 300 + 1000 (excludes c-coffee 150)
  });

  it('computeCanadianTaxSummary populates accountId on realizedGains and accountIds on acbPositions & incomeEntries', () => {
    const accounts: Account[] = [
      makeAccount({ id: 'acc-nr-1', name: 'NBDB Non-Reg CAD', subtype: 'non_reg', currency: 'CAD' }),
      makeAccount({ id: 'acc-nr-2', name: 'Questrade Margin', subtype: 'non_reg', currency: 'USD' }),
      makeAccount({ id: 'acc-tfsa', name: 'NBDB TFSA', subtype: 'tfsa', currency: 'CAD' }),
    ];

    const activities: InvestmentActivity[] = [
      {
        id: 'act-1',
        workspace: 'live',
        accountId: 'acc-nr-2',
        date: '2026-01-15',
        type: 'buy',
        symbol: 'XEQT.TO',
        description: 'Buy XEQT in Margin',
        quantity: 10,
        price: 30,
        amount: -300,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
      {
        id: 'act-2',
        workspace: 'live',
        accountId: 'acc-nr-1',
        date: '2026-02-10',
        type: 'buy',
        symbol: 'XEQT.TO',
        description: 'Buy XEQT in NBDB',
        quantity: 10,
        price: 40,
        amount: -400,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
      {
        id: 'act-3',
        workspace: 'live',
        accountId: 'acc-nr-1',
        date: '2026-06-20',
        type: 'sell',
        symbol: 'XEQT.TO',
        description: 'Sell XEQT in NBDB',
        quantity: 5,
        price: 50,
        amount: 250,
        currency: 'CAD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
      {
        id: 'act-4',
        workspace: 'live',
        accountId: 'acc-nr-2',
        date: '2026-04-01',
        type: 'dividend',
        symbol: 'MSFT',
        description: 'MSFT Div Margin',
        quantity: null,
        price: null,
        amount: 50,
        currency: 'USD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
      {
        id: 'act-5',
        workspace: 'live',
        accountId: 'acc-nr-1',
        date: '2026-07-01',
        type: 'dividend',
        symbol: 'MSFT',
        description: 'MSFT Div NBDB',
        quantity: null,
        price: null,
        amount: 25,
        currency: 'USD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
      {
        id: 'act-6',
        workspace: 'live',
        accountId: 'acc-tfsa',
        date: '2026-07-01',
        type: 'dividend',
        symbol: 'MSFT',
        description: 'TFSA Div (excluded)',
        quantity: null,
        price: null,
        amount: 100,
        currency: 'USD',
        fees: 0,
        externalActivityId: null,
        source: 'manual',
        createdAt: NOW,
      },
    ];

    const taxSummary = computeCanadianTaxSummary(accounts, activities, 1.4, 2026);
    expect(taxSummary.realizedGains).toHaveLength(1);
    expect(taxSummary.realizedGains[0].accountId).toBe('acc-nr-1');
    expect(taxSummary.realizedGains[0].accountName).toBe('NBDB Non-Reg CAD');

    expect(taxSummary.acbPositions).toHaveLength(1);
    expect(taxSummary.acbPositions[0].symbol).toBe('XEQT.TO');
    expect(taxSummary.acbPositions[0].accountIds).toEqual(['acc-nr-1', 'acc-nr-2']);

    expect(taxSummary.incomeEntries).toHaveLength(1);
    expect(taxSummary.incomeEntries[0].symbol).toBe('MSFT');
    expect(taxSummary.incomeEntries[0].accountIds).toEqual(['acc-nr-1', 'acc-nr-2']);
  });

  it('computeRebalancePlan populates accountIds, accountNames, and holdingIds on trade suggestions', () => {
    const accountsById: Record<string, Account> = {
      'acc-tfsa': makeAccount({ id: 'acc-tfsa', name: 'NBDB TFSA', subtype: 'tfsa' }),
      'acc-rrsp': makeAccount({ id: 'acc-rrsp', name: 'NBDB RRSP', subtype: 'rrsp' }),
    };

    const holdings = enrichHoldings(
      [
        makeHolding({
          id: 'h-xeqt-tfsa',
          accountId: 'acc-tfsa',
          symbol: 'XEQT.TO',
          quantity: 100,
          avgCost: 30,
          currency: 'CAD',
          targetWeight: 35,
        }),
        makeHolding({
          id: 'h-xeqt-rrsp',
          accountId: 'acc-rrsp',
          symbol: 'XEQT.TO',
          quantity: 50,
          avgCost: 30,
          currency: 'CAD',
          targetWeight: 25,
        }),
        makeHolding({
          id: 'h-vfv-rrsp',
          accountId: 'acc-rrsp',
          symbol: 'VFV.TO',
          quantity: 20,
          avgCost: 100,
          currency: 'CAD',
          targetWeight: 40,
        }),
      ],
      {
        'XEQT.TO': makeQuote({ symbol: 'XEQT.TO', price: 30, previousClose: 30 }),
        'VFV.TO': makeQuote({ symbol: 'VFV.TO', price: 100, previousClose: 100 }),
      },
      accountsById,
      1.385,
    );

    const plan = computeRebalancePlan(holdings, {}, 1500, false, 1.385);
    const xeqtSuggestion = plan.suggestions.find((s) => s.symbol === 'XEQT.TO')!;
    const vfvSuggestion = plan.suggestions.find((s) => s.symbol === 'VFV.TO')!;

    expect(xeqtSuggestion.accountIds).toEqual(['acc-tfsa', 'acc-rrsp']);
    expect(xeqtSuggestion.accountNames).toEqual(['NBDB TFSA', 'NBDB RRSP']);
    expect(xeqtSuggestion.holdingIds).toEqual(['h-xeqt-tfsa', 'h-xeqt-rrsp']);

    expect(vfvSuggestion.accountIds).toEqual(['acc-rrsp']);
    expect(vfvSuggestion.accountNames).toEqual(['NBDB RRSP']);
    expect(vfvSuggestion.holdingIds).toEqual(['h-vfv-rrsp']);
  });
});



