import { describe, expect, it } from 'vitest';
import type { StockSearchResult } from '../client/src/api/client.js';
import { searchFeatures } from '../client/src/utils/featureSearch.js';
import {
  QUICK_MARKET_CHIPS,
  getLiveMarketQuery,
  mergeMarketSearchResults,
  searchLocalMarketCatalog,
  shouldPrioritizeMarketSection,
} from '../client/src/utils/marketSearch.js';

describe('Market Smart Search Catalog, Guards & Ranking', () => {
  describe('QUICK_MARKET_CHIPS', () => {
    it('defines quick chips including S&P 500 and TSX with chart colors', () => {
      const symbols = QUICK_MARKET_CHIPS.map((c) => c.symbol);
      expect(symbols).toContain('^GSPC');
      expect(symbols).toContain('^GSPTSE');
      expect(symbols).toContain('AAPL');
      expect(QUICK_MARKET_CHIPS.find((c) => c.symbol === '^GSPC')?.benchmarkColor).toBe('#2563eb');
      expect(QUICK_MARKET_CHIPS.find((c) => c.symbol === '^GSPTSE')?.benchmarkColor).toBe('#d97706');
    });
  });

  describe('searchLocalMarketCatalog — benchmarks, tickers & companies', () => {
    it('matches market benchmarks accurately across symbols and EN/FR names', () => {
      expect(searchLocalMarketCatalog('TSX')[0]?.symbol).toBe('^GSPTSE');
      expect(searchLocalMarketCatalog('S&P 500')[0]?.symbol).toBe('^GSPC');
      expect(searchLocalMarketCatalog('sp500')[0]?.symbol).toBe('^GSPC');
      expect(searchLocalMarketCatalog('^GSPC')[0]?.symbol).toBe('^GSPC');
      expect(searchLocalMarketCatalog('^GSPTSE')[0]?.symbol).toBe('^GSPTSE');
      expect(searchLocalMarketCatalog('Nasdaq')[0]?.symbol).toBe('^IXIC');
      expect(searchLocalMarketCatalog('Dow Jones')[0]?.symbol).toBe('^DJI');
      expect(searchLocalMarketCatalog('VIX')[0]?.symbol).toBe('^VIX');
      expect(searchLocalMarketCatalog('indice canadien')[0]?.symbol).toBe('^GSPTSE');

      const sp = searchLocalMarketCatalog('S&P 500')[0];
      expect(sp?.isChartBenchmark).toBe(true);
      expect(sp?.benchmarkColor).toBe('#2563eb');
    });

    it('matches Canadian and US tickers including $ prefixes and base symbols', () => {
      expect(searchLocalMarketCatalog('AAPL')[0]?.symbol).toBe('AAPL');
      expect(searchLocalMarketCatalog('$AAPL')[0]?.symbol).toBe('AAPL');
      expect(searchLocalMarketCatalog('XEQT')[0]?.symbol).toBe('XEQT.TO');
      expect(searchLocalMarketCatalog('XEQT.TO')[0]?.symbol).toBe('XEQT.TO');
      expect(searchLocalMarketCatalog('VFV')[0]?.symbol).toBe('VFV.TO');
      expect(searchLocalMarketCatalog('RY')[0]?.symbol).toBe('RY.TO');
      expect(searchLocalMarketCatalog('NA.TO')[0]?.symbol).toBe('NA.TO');
      expect(searchLocalMarketCatalog('TD')[0]?.symbol).toBe('TD.TO');
      expect(searchLocalMarketCatalog('BRK-B')[0]?.symbol).toBe('BRK-B');
      expect(searchLocalMarketCatalog('$V')[0]?.symbol).toBe('V');
    });

    it('matches bilingual company names and popular aliases', () => {
      expect(searchLocalMarketCatalog('Apple')[0]?.symbol).toBe('AAPL');
      expect(searchLocalMarketCatalog('Royal Bank')[0]?.symbol).toBe('RY.TO');
      expect(searchLocalMarketCatalog('RBC')[0]?.symbol).toBe('RY.TO');
      expect(searchLocalMarketCatalog('National Bank')[0]?.symbol).toBe('NA.TO');
      expect(searchLocalMarketCatalog('Banque Nationale')[0]?.symbol).toBe('NA.TO');
      expect(searchLocalMarketCatalog('Shopify')[0]?.symbol).toBe('SHOP.TO');
      expect(searchLocalMarketCatalog('Couche-Tard')[0]?.symbol).toBe('ATD.TO');
      expect(searchLocalMarketCatalog('Google')[0]?.symbol).toBe('GOOGL');
      expect(searchLocalMarketCatalog('Berkshire Hathaway')[0]?.symbol).toBe('BRK-B');
    });

    it('prevents false positives on feature phrases, stopwords, single letters, and shortcuts', () => {
      expect(searchLocalMarketCatalog('hide my balances in public')).toEqual([]);
      expect(searchLocalMarketCatalog('cancel unused subscriptions')).toEqual([]);
      expect(searchLocalMarketCatalog('tax')).toEqual([]);
      expect(searchLocalMarketCatalog('budget')).toEqual([]);
      expect(searchLocalMarketCatalog('mask')).toEqual([]);
      expect(searchLocalMarketCatalog('a')).toEqual([]);
      expect(searchLocalMarketCatalog('v')).toEqual([]);
      expect(searchLocalMarketCatalog('⌘K')).toEqual([]);
      expect(searchLocalMarketCatalog('?')).toEqual([]);
    });
  });

  describe('getLiveMarketQuery', () => {
    it('allows ticker/company queries and skips conversational feature intents and shortcuts', () => {
      expect(getLiveMarketQuery('$AAPL')).toBe('AAPL');
      expect(getLiveMarketQuery('^GSPC')).toBe('^GSPC');
      expect(getLiveMarketQuery('Shopify')).toBe('Shopify');
      expect(getLiveMarketQuery('National Bank')).toBe('National Bank');
      expect(getLiveMarketQuery('hide my balances in public')).toBeNull();
      expect(getLiveMarketQuery('track CELI room')).toBeNull();
      expect(getLiveMarketQuery('⌘K')).toBeNull();
      expect(getLiveMarketQuery('?')).toBeNull();
      expect(getLiveMarketQuery('a')).toBeNull();
    });
  });

  describe('mergeMarketSearchResults', () => {
    it('deduplicates local and live hits while preserving benchmark colors and ranking', () => {
      const local = searchLocalMarketCatalog('TSX');
      const live: StockSearchResult[] = [
        {
          symbol: '^GSPTSE',
          name: 'S&P/TSX Composite Index',
          quoteType: 'INDEX',
          exchange: 'TOR',
          exchangeDisplay: 'Toronto',
          region: 'ca',
        },
        {
          symbol: 'XIU.TO',
          name: 'iShares S&P/TSX 60 Index ETF',
          quoteType: 'ETF',
          exchange: 'TOR',
          exchangeDisplay: 'Toronto',
          region: 'ca',
        },
        {
          symbol: 'TSX-EXTRA',
          name: 'Example TSX Tracker',
          quoteType: 'ETF',
          exchange: 'TOR',
          exchangeDisplay: 'TSX',
          region: 'ca',
        },
      ];

      const merged = mergeMarketSearchResults('TSX', local, live, 6);
      const gsptseMatches = merged.filter((m) => m.symbol === '^GSPTSE');
      expect(gsptseMatches).toHaveLength(1);
      expect(gsptseMatches[0]?.isChartBenchmark).toBe(true);
      expect(gsptseMatches[0]?.benchmarkColor).toBe('#d97706');
      expect(merged[0]?.symbol).toBe('^GSPTSE');
      expect(merged.some((m) => m.symbol === 'TSX-EXTRA' && m.source === 'live')).toBe(true);
    });
  });

  describe('shouldPrioritizeMarketSection', () => {
    it('prioritizes markets for direct ticker, benchmark, and company lookups', () => {
      for (const query of ['AAPL', 'Apple', 'TSX', 'S&P 500', 'TD', 'Shopify']) {
        const markets = searchLocalMarketCatalog(query);
        const features = searchFeatures(query);
        expect(shouldPrioritizeMarketSection(query, markets, features)).toBe(true);
      }
    });

    it('prioritizes features for feature phrases, broad words like bank, and ambiguous lowercase 2-letter strings', () => {
      for (const query of [
        'compare stock chart with TSX and S&P 500',
        'bank',
        'na',
        'hide my balances',
      ]) {
        const markets = searchLocalMarketCatalog(query);
        const features = searchFeatures(query);
        expect(shouldPrioritizeMarketSection(query, markets, features)).toBe(false);
      }
    });
  });
});
