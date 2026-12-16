import { describe, expect, it } from 'vitest';
import {
  buildAccountsHref,
  buildBankingHref,
  buildBudgetHref,
  buildFeaturesHref,
  buildInvestmentsHref,
  buildOverviewHref,
  buildPlannerHref,
  buildSettingsHref,
  buildStocksHref,
  buildTransactionHref,
  buildTransactionsHref,
  getMonthRangeForDate,
  type AccountsHrefOptions,
  type BankingHrefOptions,
  type BudgetHrefOptions,
  type FeaturesHrefOptions,
  type InvestmentsHrefOptions,
  type OverviewHrefOptions,
  type PlannerHrefOptions,
  type SettingsHrefOptions,
  type StocksHrefOptions,
  type TransactionHrefInput,
  type TransactionsHrefOptions,
} from '../client/src/utils/navigation.js';

describe('Navigation Helpers & Typed Route Builders', () => {
  describe('getMonthRangeForDate', () => {
    it('returns full month bounds for standard, leap-year, and trimmed ISO dates', () => {
      expect(getMonthRangeForDate('2026-04-15')).toEqual({
        from: '2026-04-01',
        to: '2026-04-30',
      });
      expect(getMonthRangeForDate('2026-12-01')).toEqual({
        from: '2026-12-01',
        to: '2026-12-31',
      });
      // Non-leap year vs leap year February
      expect(getMonthRangeForDate('2026-02-10')).toEqual({
        from: '2026-02-01',
        to: '2026-02-28',
      });
      expect(getMonthRangeForDate('2024-02-10')).toEqual({
        from: '2024-02-01',
        to: '2024-02-29',
      });
      // Whitespace-padded and YYYY-MM prefix
      expect(getMonthRangeForDate('  2026-06  ')).toEqual({
        from: '2026-06-01',
        to: '2026-06-30',
      });
    });

    it('returns null safely for empty or invalid date strings', () => {
      expect(getMonthRangeForDate('')).toBeNull();
      expect(getMonthRangeForDate('   ')).toBeNull();
      expect(getMonthRangeForDate('not-a-date')).toBeNull();
      expect(getMonthRangeForDate('2026-00-10')).toBeNull();
      expect(getMonthRangeForDate('2026-13-10')).toBeNull();
      expect(getMonthRangeForDate('2026/06/15')).toBeNull();
    });
  });

  describe('buildTransactionHref', () => {
    it('builds deep-link with month bounds and transfer flag when present', () => {
      const regular: TransactionHrefInput = {
        id: 'tx-123',
        date: '2026-11-18',
        isTransfer: false,
      };
      expect(buildTransactionHref(regular)).toBe(
        '/transactions?txId=tx-123&from=2026-11-01&to=2026-11-30',
      );

      const transfer: TransactionHrefInput = {
        id: 'tx-trf-1',
        date: '2026-02-14',
        isTransfer: true,
        hash: '##row-tx-trf-1',
      };
      expect(buildTransactionHref(transfer)).toBe(
        '/transactions?txId=tx-trf-1&from=2026-02-01&to=2026-02-28&includeTransfers=1#row-tx-trf-1',
      );
    });

    it('safely omits date bounds for missing/null/invalid dates and encodes special characters', () => {
      expect(buildTransactionHref({ id: 'tx-no-date' })).toBe('/transactions?txId=tx-no-date');
      expect(buildTransactionHref({ id: 'tx-null-date', date: null })).toBe(
        '/transactions?txId=tx-null-date',
      );
      expect(
        buildTransactionHref({ id: 'tx/a&b c', date: 'invalid-date', isTransfer: true }),
      ).toBe('/transactions?txId=tx%2Fa%26b+c&includeTransfers=1');
    });
  });

  describe('buildOverviewHref', () => {
    it('returns root path and normalizes hash fragments', () => {
      const emptyOpts: OverviewHrefOptions = {};
      expect(buildOverviewHref()).toBe('/');
      expect(buildOverviewHref(emptyOpts)).toBe('/');
      expect(buildOverviewHref({ hash: '   ' })).toBe('/');
      expect(buildOverviewHref({ hash: '#net-worth-trend' })).toBe('/#net-worth-trend');
      expect(buildOverviewHref({ hash: '###top' })).toBe('/#top');
    });
  });

  describe('buildBankingHref', () => {
    it('omits undefined/empty params and encodes values + hash', () => {
      const emptyOpts: BankingHrefOptions = { accountId: '  ', institution: '' };
      expect(buildBankingHref()).toBe('/banking');
      expect(buildBankingHref(emptyOpts)).toBe('/banking');

      const href = buildBankingHref({
        accountId: 'acc-nbc-1',
        highlightId: 'tx 99',
        section: 'credit',
        institution: 'National Bank & Trust',
        hash: '#credit-cards',
      });
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/banking');
      expect(parsed.searchParams.get('accountId')).toBe('acc-nbc-1');
      expect(parsed.searchParams.get('highlightId')).toBe('tx 99');
      expect(parsed.searchParams.get('section')).toBe('credit');
      expect(parsed.searchParams.get('institution')).toBe('National Bank & Trust');
      expect(parsed.hash).toBe('#credit-cards');
    });
  });

  describe('buildAccountsHref', () => {
    it('encodes flags as 1 only when true and omits undefined/false params', () => {
      const minimal: AccountsHrefOptions = { add: false, showHidden: false, room: undefined };
      expect(buildAccountsHref()).toBe('/accounts');
      expect(buildAccountsHref(minimal)).toBe('/accounts');

      const href = buildAccountsHref({
        tab: 'sync',
        accountId: 'acc-1',
        editAccountId: 'acc-2',
        class: 'investment',
        group: 'assets',
        connectionId: 'conn/1',
        status: 'needs_reauth',
        section: 'rooms',
        room: 'fhsa',
        editRoom: 'tfsa',
        add: true,
        source: 'plaid',
        provider: 'snaptrade',
        showHidden: true,
        hash: '##registered-rooms',
      });
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/accounts');
      expect(parsed.searchParams.get('tab')).toBe('sync');
      expect(parsed.searchParams.get('accountId')).toBe('acc-1');
      expect(parsed.searchParams.get('editAccountId')).toBe('acc-2');
      expect(parsed.searchParams.get('class')).toBe('investment');
      expect(parsed.searchParams.get('group')).toBe('assets');
      expect(parsed.searchParams.get('connectionId')).toBe('conn/1');
      expect(parsed.searchParams.get('status')).toBe('needs_reauth');
      expect(parsed.searchParams.get('section')).toBe('rooms');
      expect(parsed.searchParams.get('room')).toBe('fhsa');
      expect(parsed.searchParams.get('editRoom')).toBe('tfsa');
      expect(parsed.searchParams.get('add')).toBe('1');
      expect(parsed.searchParams.get('source')).toBe('plaid');
      expect(parsed.searchParams.get('provider')).toBe('snaptrade');
      expect(parsed.searchParams.get('showHidden')).toBe('1');
      expect(parsed.hash).toBe('#registered-rooms');
    });
  });

  describe('buildBudgetHref', () => {
    it('encodes query parameters, boolean flags, URL-encoded search/category, and hash', () => {
      const empty: BudgetHrefOptions = { editLimit: false, editSplit: false, editSalary: false };
      expect(buildBudgetHref()).toBe('/budget');
      expect(buildBudgetHref(empty)).toBe('/budget');

      const href = buildBudgetHref({
        tab: 'categories',
        month: '2026-12',
        bucket: 'wants',
        status: 'over',
        search: 'Café & Dining',
        categoryId: 'cat-1',
        category: 'Dining & Coffee',
        editLimit: true,
        excludeAudit: 'remove',
        billId: 'bill-1',
        goalId: 'goal-1',
        section: 'split',
        editSplit: true,
        editSalary: true,
        hash: '#budget-split',
      });
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/budget');
      expect(parsed.searchParams.get('tab')).toBe('categories');
      expect(parsed.searchParams.get('month')).toBe('2026-12');
      expect(parsed.searchParams.get('bucket')).toBe('wants');
      expect(parsed.searchParams.get('status')).toBe('over');
      expect(parsed.searchParams.get('search')).toBe('Café & Dining');
      expect(parsed.searchParams.get('categoryId')).toBe('cat-1');
      expect(parsed.searchParams.get('category')).toBe('Dining & Coffee');
      expect(parsed.searchParams.get('editLimit')).toBe('1');
      expect(parsed.searchParams.get('excludeAudit')).toBe('remove');
      expect(parsed.searchParams.get('billId')).toBe('bill-1');
      expect(parsed.searchParams.get('goalId')).toBe('goal-1');
      expect(parsed.searchParams.get('section')).toBe('split');
      expect(parsed.searchParams.get('editSplit')).toBe('1');
      expect(parsed.searchParams.get('editSalary')).toBe('1');
      expect(parsed.hash).toBe('#budget-split');
    });
  });

  describe('buildTransactionsHref', () => {
    it('handles array encoding for categories, 1/0 for includeTransfers, flags, and omitted empties', () => {
      expect(buildTransactionsHref()).toBe('/transactions');
      expect(
        buildTransactionsHref({
          categories: ['  ', ''],
          search: '   ',
          review: false,
          duplicates: false,
          rules: false,
          categoriesModal: false,
          add: false,
          pending: false,
          recurring: false,
        }),
      ).toBe('/transactions');

      const withFalseTransfers: TransactionsHrefOptions = {
        includeTransfers: false,
        categories: ['Groceries', ' Dining & Coffee ', '', 'Utilities'],
        direction: 'outflow',
      };
      const falseHref = buildTransactionsHref(withFalseTransfers);
      const falseParsed = new URL(falseHref, 'http://localhost');
      expect(falseParsed.searchParams.get('includeTransfers')).toBe('0');
      expect(falseParsed.searchParams.get('categories')).toBe(
        'Groceries,Dining & Coffee,Utilities',
      );
      expect(falseParsed.searchParams.get('direction')).toBe('outflow');

      const fullHref = buildTransactionsHref({
        search: 'Metro #101',
        accountId: 'acc-cheq',
        category: 'Groceries',
        bucket: 'needs',
        auditTag: 'review',
        from: '2026-12-01',
        to: '2026-12-31',
        month: '2026-12',
        direction: 'inflow',
        includeTransfers: true,
        reviewState: 'pending',
        review: true,
        duplicates: true,
        rules: true,
        rulePattern: '^IGA\\s+',
        categoriesModal: true,
        add: true,
        pending: true,
        recurring: true,
        txId: 'tx-9',
        importBatchId: 'batch-1',
        view: 'view-1',
        hash: '##tx-9',
      });
      const fullParsed = new URL(fullHref, 'http://localhost');
      expect(fullParsed.pathname).toBe('/transactions');
      expect(fullParsed.searchParams.get('includeTransfers')).toBe('1');
      expect(fullParsed.searchParams.get('reviewState')).toBe('pending');
      expect(fullParsed.searchParams.get('review')).toBe('1');
      expect(fullParsed.searchParams.get('duplicates')).toBe('1');
      expect(fullParsed.searchParams.get('rules')).toBe('1');
      expect(fullParsed.searchParams.get('rulePattern')).toBe('^IGA\\s+');
      expect(fullParsed.searchParams.get('categoriesModal')).toBe('1');
      expect(fullParsed.searchParams.get('add')).toBe('1');
      expect(fullParsed.searchParams.get('pending')).toBe('1');
      expect(fullParsed.searchParams.get('recurring')).toBe('1');
      expect(fullParsed.searchParams.get('txId')).toBe('tx-9');
      expect(fullParsed.searchParams.get('importBatchId')).toBe('batch-1');
      expect(fullParsed.searchParams.get('view')).toBe('view-1');
      expect(fullParsed.hash).toBe('#tx-9');
    });
  });

  describe('buildInvestmentsHref', () => {
    it('serializes finite numeric params including zero and omits non-finite/undefined values', () => {
      expect(buildInvestmentsHref()).toBe('/investments');
      expect(
        buildInvestmentsHref({
          price: Number.NaN,
          rebalanceContribution: Infinity,
          taxYear: undefined,
          symbol: '',
        }),
      ).toBe('/investments');

      const opts: InvestmentsHrefOptions = {
        accountId: 'acc-tfsa',
        symbol: 'XEQT.TO',
        action: 'add',
        name: 'iShares Core Equity',
        currency: 'CAD',
        price: 34.8,
        sector: 'Broad Market ETF',
        section: 'tax',
        tab: 'contribution',
        range: '1Y',
        from: '2026-01-01',
        to: '2026-12-31',
        perfMode: 'benchmark',
        angle: 'assetClass',
        slice: 'equity_ca_etf',
        assetClass: 'equity',
        accountType: 'tfsa',
        activityType: 'dividend',
        activitySearch: 'XEQT',
        activityAccountId: 'acc-tfsa',
        activityMonth: '2026-12',
        rebalanceAccountId: 'acc-tfsa',
        rebalanceMode: 'buy_only',
        rebalanceContribution: 0,
        taxYear: 2026,
        hash: '#tax-prep',
      };
      const href = buildInvestmentsHref(opts);
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/investments');
      expect(parsed.searchParams.get('price')).toBe('34.8');
      expect(parsed.searchParams.get('rebalanceContribution')).toBe('0');
      expect(parsed.searchParams.get('taxYear')).toBe('2026');
      expect(parsed.searchParams.get('section')).toBe('tax');
      expect(parsed.searchParams.get('tab')).toBe('contribution');
      expect(parsed.searchParams.get('accountType')).toBe('tfsa');
      expect(parsed.searchParams.get('name')).toBe('iShares Core Equity');
      expect(parsed.hash).toBe('#tax-prep');
    });
  });

  describe('buildStocksHref', () => {
    it('encodes symbol, compare, benchmarks arrays, search query, and hash normalization', () => {
      expect(buildStocksHref()).toBe('/stocks');
      expect(buildStocksHref({ compare: [], benchmarks: ['  '], q: '  ' })).toBe('/stocks');

      const opts: StocksHrefOptions = {
        symbol: 'XEQT.TO',
        tab: 'plan',
        range: '6M',
        from: '2026-06-01',
        to: '2026-12-01',
        compare: ['^GSPC', ' ^GSPTSE ', ''],
        benchmarks: ['^GSPC', ' ^GSPTSE ', ''],
        q: 'National Bank',
        region: 'ca',
        hash: '###plan',
      };
      const href = buildStocksHref(opts);
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/stocks');
      expect(parsed.searchParams.get('symbol')).toBe('XEQT.TO');
      expect(parsed.searchParams.get('tab')).toBe('plan');
      expect(parsed.searchParams.get('compare')).toBe('^GSPC,^GSPTSE');
      expect(parsed.searchParams.get('benchmarks')).toBe('^GSPC,^GSPTSE');
      expect(parsed.searchParams.get('q')).toBe('National Bank');
      expect(parsed.searchParams.get('region')).toBe('ca');
      expect(parsed.hash).toBe('#plan');
    });
  });

  describe('buildPlannerHref', () => {
    it('encodes compare array, range flag, numeric sliders, and phase', () => {
      expect(buildPlannerHref()).toBe('/planner');
      expect(buildPlannerHref({ compare: [''], range: false, vol: Number.NaN })).toBe('/planner');

      const opts: PlannerHrefOptions = {
        phase: 'post-retirement',
        scenario: 'scen-1',
        compare: ['scen-1', 'scen-2'],
        mode: 'nominal',
        horizon: 25,
        range: true,
        vol: 12.5,
        focus: 'fire',
        extraDebt: 0,
        extraSavings: 300,
        hash: '#mc-chart',
      };
      const href = buildPlannerHref(opts);
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/planner');
      expect(parsed.searchParams.get('phase')).toBe('post-retirement');
      expect(parsed.searchParams.get('compare')).toBe('scen-1,scen-2');
      expect(parsed.searchParams.get('mode')).toBe('nominal');
      expect(parsed.searchParams.get('horizon')).toBe('25');
      expect(parsed.searchParams.get('range')).toBe('1');
      expect(parsed.searchParams.get('vol')).toBe('12.5');
      expect(parsed.searchParams.get('focus')).toBe('fire');
      expect(parsed.searchParams.get('extraDebt')).toBe('0');
      expect(parsed.searchParams.get('extraSavings')).toBe('300');
      expect(parsed.hash).toBe('#mc-chart');
    });
  });

  describe('buildSettingsHref', () => {
    it('builds settings section/guide URLs and normalizes hash', () => {
      const empty: SettingsHrefOptions = {};
      expect(buildSettingsHref()).toBe('/settings');
      expect(buildSettingsHref(empty)).toBe('/settings');
      expect(buildSettingsHref({ hash: ' # ' })).toBe('/settings');

      expect(
        buildSettingsHref({
          section: 'remote',
          guide: 'tailscale',
          hash: '##section-remote',
        }),
      ).toBe('/settings?section=remote&guide=tailscale#section-remote');

      expect(buildSettingsHref({ section: 'drive' })).toBe('/settings?section=drive');
    });
  });

  describe('buildFeaturesHref', () => {
    it('returns /features by default and omits empty, false, or undefined params', () => {
      const emptyOpts: FeaturesHrefOptions = {
        q: '   ',
        category: '',
        visual: false,
        feature: undefined,
        hash: ' # ',
      };
      expect(buildFeaturesHref()).toBe('/features');
      expect(buildFeaturesHref({})).toBe('/features');
      expect(buildFeaturesHref({ visual: false })).toBe('/features');
      expect(buildFeaturesHref({ visual: undefined })).toBe('/features');
      expect(buildFeaturesHref(emptyOpts)).toBe('/features');
    });

    it('encodes q, category, visual=1, feature, special characters, and normalizes #hash', () => {
      const href = buildFeaturesHref({
        q: '  impôts T5008 & PBR  ',
        category: 'investments',
        visual: true,
        feature: 'canadian-tax-acb-t5008',
        hash: '##feature-canadian-tax-acb-t5008',
      });
      const parsed = new URL(href, 'http://localhost');
      expect(parsed.pathname).toBe('/features');
      expect(parsed.searchParams.get('q')).toBe('impôts T5008 & PBR');
      expect(parsed.searchParams.get('category')).toBe('investments');
      expect(parsed.searchParams.get('visual')).toBe('1');
      expect(parsed.searchParams.get('feature')).toBe('canadian-tax-acb-t5008');
      expect(parsed.hash).toBe('#feature-canadian-tax-acb-t5008');

      // visual: false is omitted even alongside other query params and hash
      const withoutVisual = buildFeaturesHref({
        q: 'CELI & REER (100%)',
        category: 'banking-accounts',
        visual: false,
        feature: 'cra/room#1',
        hash: '###top',
      });
      const parsedWithoutVisual = new URL(withoutVisual, 'http://localhost');
      expect(parsedWithoutVisual.pathname).toBe('/features');
      expect(parsedWithoutVisual.searchParams.has('visual')).toBe(false);
      expect(parsedWithoutVisual.searchParams.get('q')).toBe('CELI & REER (100%)');
      expect(parsedWithoutVisual.searchParams.get('category')).toBe('banking-accounts');
      expect(parsedWithoutVisual.searchParams.get('feature')).toBe('cra/room#1');
      expect(parsedWithoutVisual.hash).toBe('#top');
      expect(href).toContain('q=imp%C3%B4ts+T5008+%26+PBR');
      expect(withoutVisual).toContain('feature=cra%2Froom%231');

      // Bare hash without leading # and single-# hash normalize identically
      expect(buildFeaturesHref({ hash: 'visual-demos' })).toBe('/features#visual-demos');
      expect(buildFeaturesHref({ hash: '#visual-demos' })).toBe('/features#visual-demos');
      expect(buildFeaturesHref({ visual: true })).toBe('/features?visual=1');
    });
  });
});
