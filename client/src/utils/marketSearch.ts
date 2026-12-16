import type { StockRegion, StockSearchResult } from '../api/client';
import { CHART_BENCHMARKS } from './stockBenchmarks';

export type MarketQuoteType = 'EQUITY' | 'ETF' | 'INDEX';

export interface MarketCatalogEntry {
  symbol: string;
  name: string;
  quoteType: MarketQuoteType;
  exchangeDisplay: string;
  region: Exclude<StockRegion, 'all'>;
  aliases: readonly string[];
  sector?: string;
}

export interface MarketSearchItem {
  symbol: string;
  name: string;
  quoteType: MarketQuoteType;
  exchangeDisplay: string;
  region: Exclude<StockRegion, 'all'>;
  sector?: string;
  score: number;
  matchReason: string;
  source: 'catalog' | 'live';
  isChartBenchmark: boolean;
  benchmarkColor?: string;
}

export interface QuickMarketChip {
  symbol: string;
  label: string;
  quoteType: MarketQuoteType;
  benchmarkColor?: string;
}

const CHART_BENCHMARK_BY_SYMBOL = new Map(
  CHART_BENCHMARKS.map((b) => [b.symbol.toUpperCase(), b]),
);

function getBenchmarkColor(symbol: string): string | undefined {
  return CHART_BENCHMARK_BY_SYMBOL.get(symbol.toUpperCase())?.color;
}

export const QUICK_MARKET_CHIPS: readonly QuickMarketChip[] = [
  { symbol: '^GSPC', label: 'S&P 500', quoteType: 'INDEX', benchmarkColor: getBenchmarkColor('^GSPC') },
  { symbol: '^GSPTSE', label: 'TSX', quoteType: 'INDEX', benchmarkColor: getBenchmarkColor('^GSPTSE') },
  { symbol: '^IXIC', label: 'Nasdaq', quoteType: 'INDEX', benchmarkColor: getBenchmarkColor('^IXIC') },
  { symbol: 'XEQT.TO', label: 'XEQT.TO', quoteType: 'ETF', benchmarkColor: getBenchmarkColor('XEQT.TO') },
  { symbol: 'AAPL', label: 'AAPL', quoteType: 'EQUITY' },
  { symbol: 'RY.TO', label: 'RY.TO', quoteType: 'EQUITY' },
] as const;

export const MARKET_CATALOG: readonly MarketCatalogEntry[] = [
  // Market Benchmarks & Indexes
  {
    symbol: '^GSPC',
    name: 'S&P 500',
    quoteType: 'INDEX',
    exchangeDisplay: 'S&P Index',
    region: 'us',
    aliases: [
      'sp500',
      's&p 500',
      's&p500',
      's&p',
      'sp 500',
      'standard & poors 500',
      'us market index',
      'indice americain',
      'gspc',
    ],
  },
  {
    symbol: '^GSPTSE',
    name: 'S&P/TSX Composite Index',
    quoteType: 'INDEX',
    exchangeDisplay: 'TSX Index',
    region: 'ca',
    aliases: [
      'tsx',
      's&p/tsx',
      's&p tsx',
      'sp tsx',
      'tsx composite',
      'toronto stock exchange',
      'bourse de toronto',
      'indice canadien',
      'canadian index',
      'gsptse',
    ],
  },
  {
    symbol: '^IXIC',
    name: 'Nasdaq Composite',
    quoteType: 'INDEX',
    exchangeDisplay: 'Nasdaq Index',
    region: 'us',
    aliases: ['nasdaq', 'nasdaq composite', 'ixic', 'tech index'],
  },
  {
    symbol: '^NDX',
    name: 'Nasdaq 100',
    quoteType: 'INDEX',
    exchangeDisplay: 'Nasdaq Index',
    region: 'us',
    aliases: ['nasdaq 100', 'nasdaq-100', 'ndx', 'us 100'],
  },
  {
    symbol: '^DJI',
    name: 'Dow Jones Industrial Average',
    quoteType: 'INDEX',
    exchangeDisplay: 'Dow Index',
    region: 'us',
    aliases: ['dow', 'dow jones', 'djia', 'dow 30', 'dji'],
  },
  {
    symbol: '^RUT',
    name: 'Russell 2000',
    quoteType: 'INDEX',
    exchangeDisplay: 'Russell Index',
    region: 'us',
    aliases: ['russell', 'russell 2000', 'rut', 'small cap index'],
  },
  {
    symbol: '^VIX',
    name: 'CBOE Volatility Index',
    quoteType: 'INDEX',
    exchangeDisplay: 'CBOE Index',
    region: 'us',
    aliases: ['vix', 'volatility', 'volatility index', 'fear index'],
  },
  {
    symbol: '^FTSE',
    name: 'FTSE 100',
    quoteType: 'INDEX',
    exchangeDisplay: 'LSE Index',
    region: 'intl',
    aliases: ['ftse', 'ftse 100', 'uk 100', 'footsie'],
  },
  {
    symbol: '^N225',
    name: 'Nikkei 225',
    quoteType: 'INDEX',
    exchangeDisplay: 'TSE Index',
    region: 'intl',
    aliases: ['nikkei', 'nikkei 225', 'n225', 'japan index'],
  },
  {
    symbol: '^GDAXI',
    name: 'DAX Performance Index',
    quoteType: 'INDEX',
    exchangeDisplay: 'XETRA Index',
    region: 'intl',
    aliases: ['dax', 'dax 40', 'gdaxi', 'germany index'],
  },
  {
    symbol: '^FCHI',
    name: 'CAC 40',
    quoteType: 'INDEX',
    exchangeDisplay: 'Euronext Index',
    region: 'intl',
    aliases: ['cac', 'cac 40', 'cac40', 'fchi', 'bourse de paris'],
  },

  // Canadian ETFs
  {
    symbol: 'XEQT.TO',
    name: 'iShares Core Equity ETF Portfolio',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['xeqt', 'ishares core equity', 'all equity etf'],
  },
  {
    symbol: 'VEQT.TO',
    name: 'Vanguard All-Equity ETF Portfolio',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['veqt', 'vanguard all equity'],
  },
  {
    symbol: 'VFV.TO',
    name: 'Vanguard S&P 500 Index ETF (CAD)',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['vfv', 'vanguard s&p 500 cad', 'sp500 etf cad'],
  },
  {
    symbol: 'XIC.TO',
    name: 'iShares Core S&P/TSX Capped Composite ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['xic', 'tsx etf', 'ishares tsx'],
  },
  {
    symbol: 'VCN.TO',
    name: 'Vanguard FTSE Canada All Cap Index ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['vcn', 'vanguard canada etf'],
  },
  {
    symbol: 'ZSP.TO',
    name: 'BMO S&P 500 Index ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['zsp', 'bmo s&p 500'],
  },
  {
    symbol: 'XIU.TO',
    name: 'iShares S&P/TSX 60 Index ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['xiu', 'tsx 60'],
  },
  {
    symbol: 'CASH.TO',
    name: 'Global X High Interest Savings ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['cash.to', 'high interest savings etf', 'hisa etf'],
  },
  {
    symbol: 'CBIL.TO',
    name: 'Global X 0-3 Month T-Bill ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['cbil', 't-bill etf', 'canadian treasury etf'],
  },
  {
    symbol: 'XGRO.TO',
    name: 'iShares Core Growth ETF Portfolio',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['xgro', 'ishares growth'],
  },
  {
    symbol: 'VGRO.TO',
    name: 'Vanguard Growth ETF Portfolio',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['vgro', 'vanguard growth'],
  },
  {
    symbol: 'XBAL.TO',
    name: 'iShares Core Balanced ETF Portfolio',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['xbal', 'ishares balanced'],
  },
  {
    symbol: 'ZEB.TO',
    name: 'BMO Equal Weight Banks Index ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['zeb', 'bmo banks etf', 'canadian banks etf'],
  },
  {
    symbol: 'VDY.TO',
    name: 'Vanguard FTSE Canadian High Dividend Yield ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'TSX',
    region: 'ca',
    aliases: ['vdy', 'canadian dividend etf'],
  },

  // Canadian Companies
  {
    symbol: 'RY.TO',
    name: 'Royal Bank of Canada',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['rbc', 'royal bank', 'banque royale', 'ry'],
  },
  {
    symbol: 'TD.TO',
    name: 'Toronto-Dominion Bank',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['td bank', 'toronto dominion', 'banque td', 'td'],
  },
  {
    symbol: 'BNS.TO',
    name: 'Bank of Nova Scotia',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['scotiabank', 'scotia', 'banque scotia', 'bns'],
  },
  {
    symbol: 'BMO.TO',
    name: 'Bank of Montreal',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['bmo', 'banque de montreal', 'bank of montreal'],
  },
  {
    symbol: 'CM.TO',
    name: 'Canadian Imperial Bank of Commerce',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['cibc', 'cm'],
  },
  {
    symbol: 'NA.TO',
    name: 'National Bank of Canada',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['national bank', 'banque nationale', 'bnc', 'na'],
  },
  {
    symbol: 'SHOP.TO',
    name: 'Shopify Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Technology',
    aliases: ['shopify', 'shop'],
  },
  {
    symbol: 'CNR.TO',
    name: 'Canadian National Railway',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Industrials',
    aliases: ['cn rail', 'canadian national', 'cnr'],
  },
  {
    symbol: 'CP.TO',
    name: 'Canadian Pacific Kansas City',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Industrials',
    aliases: ['cpkc', 'canadian pacific', 'cp'],
  },
  {
    symbol: 'ENB.TO',
    name: 'Enbridge Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Energy',
    aliases: ['enbridge', 'enb'],
  },
  {
    symbol: 'CSU.TO',
    name: 'Constellation Software Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Technology',
    aliases: ['constellation software', 'csu'],
  },
  {
    symbol: 'DOL.TO',
    name: 'Dollarama Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Consumer Cyclical',
    aliases: ['dollarama', 'dol'],
  },
  {
    symbol: 'ATD.TO',
    name: 'Alimentation Couche-Tard Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Consumer Defensive',
    aliases: ['couche-tard', 'couche tard', 'alimentation couche tard', 'circle k', 'atd'],
  },
  {
    symbol: 'SU.TO',
    name: 'Suncor Energy Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Energy',
    aliases: ['suncor', 'suncor energy', 'su'],
  },
  {
    symbol: 'CNQ.TO',
    name: 'Canadian Natural Resources Limited',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Energy',
    aliases: ['canadian natural resources', 'cnrl', 'cnq'],
  },
  {
    symbol: 'BCE.TO',
    name: 'BCE Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Communication Services',
    aliases: ['bell', 'bell canada', 'bce'],
  },
  {
    symbol: 'T.TO',
    name: 'TELUS Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Communication Services',
    aliases: ['telus'],
  },
  {
    symbol: 'AC.TO',
    name: 'Air Canada',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Industrials',
    aliases: ['air canada', 'ac'],
  },
  {
    symbol: 'MFC.TO',
    name: 'Manulife Financial Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['manulife', 'manuvie', 'mfc'],
  },
  {
    symbol: 'SLF.TO',
    name: 'Sun Life Financial Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['sun life', 'sunlife', 'financier sun life', 'slf'],
  },
  {
    symbol: 'BN.TO',
    name: 'Brookfield Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'TSX',
    region: 'ca',
    sector: 'Financial Services',
    aliases: ['brookfield', 'bn'],
  },

  // US ETFs & Mega-Cap Companies
  {
    symbol: 'SPY',
    name: 'SPDR S&P 500 ETF Trust',
    quoteType: 'ETF',
    exchangeDisplay: 'NYSE Arca',
    region: 'us',
    aliases: ['spy', 'spdr s&p 500'],
  },
  {
    symbol: 'VOO',
    name: 'Vanguard S&P 500 ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'NYSE Arca',
    region: 'us',
    aliases: ['voo', 'vanguard s&p 500'],
  },
  {
    symbol: 'VTI',
    name: 'Vanguard Total Stock Market ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'NYSE Arca',
    region: 'us',
    aliases: ['vti', 'vanguard total stock market'],
  },
  {
    symbol: 'QQQ',
    name: 'Invesco QQQ Trust',
    quoteType: 'ETF',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    aliases: ['qqq', 'invesco qqq', 'nasdaq 100 etf'],
  },
  {
    symbol: 'VT',
    name: 'Vanguard Total World Stock ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'NYSE Arca',
    region: 'us',
    aliases: ['vt', 'vanguard total world'],
  },
  {
    symbol: 'SCHD',
    name: 'Schwab U.S. Dividend Equity ETF',
    quoteType: 'ETF',
    exchangeDisplay: 'NYSE Arca',
    region: 'us',
    aliases: ['schd', 'schwab dividend etf'],
  },
  {
    symbol: 'AAPL',
    name: 'Apple Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['apple', 'iphone'],
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['microsoft', 'windows', 'azure'],
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['nvidia', 'geforce'],
  },
  {
    symbol: 'AMZN',
    name: 'Amazon.com, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Consumer Cyclical',
    aliases: ['amazon', 'aws'],
  },
  {
    symbol: 'GOOGL',
    name: 'Alphabet Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Communication Services',
    aliases: ['alphabet', 'google', 'youtube'],
  },
  {
    symbol: 'META',
    name: 'Meta Platforms, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Communication Services',
    aliases: ['meta', 'facebook', 'instagram', 'whatsapp'],
  },
  {
    symbol: 'TSLA',
    name: 'Tesla, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Consumer Cyclical',
    aliases: ['tesla'],
  },
  {
    symbol: 'BRK-B',
    name: 'Berkshire Hathaway Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Financial Services',
    aliases: ['berkshire', 'berkshire hathaway', 'buffett'],
  },
  {
    symbol: 'JPM',
    name: 'JPMorgan Chase & Co.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Financial Services',
    aliases: ['jpmorgan', 'jp morgan', 'chase'],
  },
  {
    symbol: 'V',
    name: 'Visa Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Financial Services',
    aliases: ['visa'],
  },
  {
    symbol: 'MA',
    name: 'Mastercard Incorporated',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Financial Services',
    aliases: ['mastercard', 'ma'],
  },
  {
    symbol: 'COST',
    name: 'Costco Wholesale Corporation',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Consumer Defensive',
    aliases: ['costco'],
  },
  {
    symbol: 'NFLX',
    name: 'Netflix, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Communication Services',
    aliases: ['netflix'],
  },
  {
    symbol: 'AMD',
    name: 'Advanced Micro Devices, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['amd', 'advanced micro devices', 'ryzen'],
  },
  {
    symbol: 'AVGO',
    name: 'Broadcom Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['broadcom', 'avgo'],
  },
  {
    symbol: 'DIS',
    name: 'The Walt Disney Company',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Communication Services',
    aliases: ['disney', 'walt disney'],
  },
  {
    symbol: 'KO',
    name: 'The Coca-Cola Company',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Consumer Defensive',
    aliases: ['coca-cola', 'coca cola', 'coke', 'ko'],
  },
  {
    symbol: 'WMT',
    name: 'Walmart Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Consumer Defensive',
    aliases: ['walmart'],
  },
  {
    symbol: 'PLTR',
    name: 'Palantir Technologies Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NASDAQ',
    region: 'us',
    sector: 'Technology',
    aliases: ['palantir', 'pltr'],
  },
  {
    symbol: 'UBER',
    name: 'Uber Technologies, Inc.',
    quoteType: 'EQUITY',
    exchangeDisplay: 'NYSE',
    region: 'us',
    sector: 'Technology',
    aliases: ['uber'],
  },
];

const CONVERSATIONAL_PREFIXES: readonly string[] = [
  'is there a way to',
  'how do i',
  'how can i',
  'how to',
  'where do i',
  'where can i',
  'where is',
  'i want to',
  'i need to',
  'i would like to',
  'show me how to',
  'show me',
  'help me to',
  'help me',
  'can i',
  'what is the',
  'what is',
  'what are',
  'hide my',
  'cancel unused',
  'notify me',
  'share budget',
  'fix paired',
  'when can i',
  'comment',
  'ou est',
  'je veux',
  'j aimerais',
  'montre moi',
  'aide moi',
  'aidez moi',
  'est ce que',
];

const FEATURE_INTENT_WORDS = new Set([
  'celi',
  'reer',
  'tfsa',
  'rrsp',
  'fhsa',
  'celiapp',
  't5008',
  'acb',
  'pbr',
  'impot',
  'impots',
  'budget',
  'privacy',
  'blur',
  'mask',
  'subscription',
  'subscriptions',
  'transfer',
  'transfers',
  'retire',
  'retirement',
  'fire',
  'csv',
  'ofx',
  'qfx',
  'plaid',
  'snaptrade',
  'backup',
  'vault',
  'pin',
  'passkey',
  '2fa',
  'province',
  'qpp',
  'cpp',
  'rrq',
  'oas',
  'salary',
  'rebalance',
  'dividend',
  'dividends',
  'alert',
  'alerts',
  'shortcut',
  'shortcuts',
  'compare',
  'overlay',
]);

const GENERIC_MARKET_WORDS = new Set([
  'bank',
  'banks',
  'banque',
  'banques',
  'canada',
  'canadian',
  'canadien',
  'canadienne',
  'american',
  'americain',
  'us',
  'index',
  'indice',
  'fund',
  'fonds',
  'etf',
  'stock',
  'stocks',
  'share',
  'shares',
  'equity',
  'growth',
  'income',
  'core',
  'total',
  'world',
  'global',
  'high',
  'all',
  'the',
  'corp',
  'inc',
  'ltd',
  'group',
]);

function foldAccentsLower(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeWords(input: string): string[] {
  return foldAccentsLower(input)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function getBaseSymbol(symbol: string): string {
  return symbol.replace(/^\^/, '').replace(/\.(TO|V|NE|CN)$/i, '').toLowerCase();
}

function hasExplicitTickerSyntax(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('$') || trimmed.startsWith('^')) return true;
  if (/\.(TO|V|NE|CN)$/i.test(trimmed)) return true;
  if (/^[A-Z0-9^.-]{2,12}$/.test(trimmed) && /[A-Z]/.test(trimmed)) return true;
  return false;
}

function buildCatalogItem(
  entry: MarketCatalogEntry,
  score: number,
  matchReason: string,
): MarketSearchItem {
  const bench = CHART_BENCHMARK_BY_SYMBOL.get(entry.symbol.toUpperCase());
  return {
    symbol: entry.symbol,
    name: entry.name,
    quoteType: entry.quoteType,
    exchangeDisplay: entry.exchangeDisplay,
    region: entry.region,
    sector: entry.sector,
    score,
    matchReason,
    source: 'catalog',
    isChartBenchmark: Boolean(bench),
    benchmarkColor: bench?.color,
  };
}

function regionPriority(region: Exclude<StockRegion, 'all'>): number {
  if (region === 'ca') return 2;
  if (region === 'us') return 1;
  return 0;
}

export function stripLeadingTickerPrefix(raw: string): string {
  return raw.trim().replace(/^\$+/, '').trim();
}

export function isConversationalFeatureQuery(raw: string): boolean {
  const folded = foldAccentsLower(raw).replace(/\s+/g, ' ');
  if (!folded) return false;
  for (const prefix of CONVERSATIONAL_PREFIXES) {
    if (folded === prefix || folded.startsWith(`${prefix} `)) {
      return true;
    }
  }
  const tokens = folded.split(/[\s,;:!?()]+/).filter(Boolean);
  if (tokens.length > 4) return true;
  for (const token of tokens) {
    const cleanToken = token.replace(/[^a-z0-9]/g, '');
    if (FEATURE_INTENT_WORDS.has(cleanToken)) {
      return true;
    }
  }
  return false;
}

export function getLiveMarketQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('⌘') || /^[?]+$/.test(trimmed)) {
    return null;
  }

  const startsExplicit =
    trimmed.startsWith('$') ||
    trimmed.startsWith('^') ||
    /\.(TO|V|NE|CN)\b/i.test(trimmed) ||
    /^[A-Za-z0-9]+-[A-Za-z0-9]+$/.test(trimmed);

  const cleaned = stripLeadingTickerPrefix(trimmed);
  if (!cleaned) return null;

  if (startsExplicit) {
    return cleaned.length <= 40 ? cleaned : null;
  }

  if (isConversationalFeatureQuery(raw)) {
    return null;
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (cleaned.length < 2 || cleaned.length > 40 || words.length > 4) {
    return null;
  }

  return cleaned;
}

export function searchLocalMarketCatalog(raw: string, limit = 8): MarketSearchItem[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('⌘') || /^[?]+$/.test(trimmed)) {
    return [];
  }

  const hasDollar = trimmed.startsWith('$');
  const cleaned = stripLeadingTickerPrefix(trimmed);
  if (!cleaned) return [];

  if (!hasExplicitTickerSyntax(trimmed) && isConversationalFeatureQuery(raw)) {
    return [];
  }

  const normQuery = foldAccentsLower(cleaned);
  const queryWords = normalizeWords(cleaned);
  if (!normQuery || queryWords.length === 0) {
    return [];
  }

  const isSingleChar = cleaned.length === 1;
  const upperCleaned = cleaned.toUpperCase();
  const matches: MarketSearchItem[] = [];

  for (const entry of MARKET_CATALOG) {
    const symLower = entry.symbol.toLowerCase();
    const baseSym = getBaseSymbol(entry.symbol);
    const nameLower = foldAccentsLower(entry.name);
    const nameWords = normalizeWords(entry.name);
    const aliasLowers = entry.aliases.map((a) => foldAccentsLower(a));
    const aliasWordSets = entry.aliases.map((a) => normalizeWords(a));

    if (isSingleChar) {
      if (hasDollar && (symLower === normQuery || baseSym === normQuery)) {
        matches.push(buildCatalogItem(entry, 120, 'Exact ticker'));
      }
      continue;
    }

    let score = 0;
    let matchReason = '';

    // 1. Exact full symbol match (^GSPC, ^GSPTSE, XEQT.TO, AAPL, BRK-B)
    if (symLower === normQuery) {
      score = 120;
      matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Exact ticker';
    }
    // 2. Exact base symbol match (XEQT -> XEQT.TO, RY -> RY.TO, GSPC -> ^GSPC)
    else if (queryWords.length === 1 && baseSym === normQuery) {
      if (baseSym.length <= 2) {
        score = upperCleaned === cleaned && /^[A-Z]{2}$/.test(cleaned) ? 112 : 90;
      } else {
        score = 112;
      }
      matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Exact ticker';
    }
    // 3. Exact alias match (TSX, S&P 500, sp500, RBC, Google, Banque Nationale, Couche-Tard)
    else if (
      aliasLowers.some((a) => a === normQuery) ||
      (queryWords.length > 1 &&
        aliasWordSets.some(
          (aw) => aw.length === queryWords.length && aw.every((w, i) => w === queryWords[i]),
        ))
    ) {
      score = 110;
      matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Company match';
    }
    // 4. Multi-token all-words prefix match across name + aliases (e.g. Royal Bank, National Bank, Air Canada)
    else if (queryWords.length >= 2) {
      const nameHit = queryWords.every((qw) => nameWords.some((nw) => nw.startsWith(qw)));
      const aliasHit = aliasWordSets.some((aw) =>
        queryWords.every((qw) => aw.some((w) => w.startsWith(qw))),
      );
      if (nameHit || aliasHit) {
        score = 98;
        matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Company match';
      }
    }
    // 5. Single-token prefix matching (guarded cleanly for length >= 2 / >= 3)
    else if (queryWords.length === 1) {
      const compactQ = normQuery.replace(/^\^/, '');
      if (baseSym.length > 2 && compactQ.length >= 2 && baseSym.startsWith(compactQ)) {
        score = 95;
        matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Ticker match';
      } else if (
        normQuery.length >= 3 &&
        !GENERIC_MARKET_WORDS.has(normQuery) &&
        (nameLower.startsWith(normQuery) || aliasLowers.some((a) => a.startsWith(normQuery)))
      ) {
        score = 94;
        matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Company match';
      } else if (
        normQuery.length >= 3 &&
        (nameWords.some((w) => w.startsWith(normQuery)) ||
          aliasWordSets.some((aw) => aw.some((w) => w.startsWith(normQuery))))
      ) {
        score = 78;
        matchReason = entry.quoteType === 'INDEX' ? 'Benchmark' : 'Name match';
      }
    }

    if (score > 0) {
      matches.push(buildCatalogItem(entry, score, matchReason));
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aBench = a.quoteType === 'INDEX' || a.isChartBenchmark ? 1 : 0;
    const bBench = b.quoteType === 'INDEX' || b.isChartBenchmark ? 1 : 0;
    if (bBench !== aBench) return bBench - aBench;
    const regDiff = regionPriority(b.region) - regionPriority(a.region);
    if (regDiff !== 0) return regDiff;
    return a.symbol.localeCompare(b.symbol);
  });

  return matches.slice(0, limit);
}

export function mergeMarketSearchResults(
  raw: string,
  localItems: readonly MarketSearchItem[],
  liveResults: readonly StockSearchResult[],
  limit = 6,
): MarketSearchItem[] {
  const cleaned = stripLeadingTickerPrefix(raw);
  const normQuery = foldAccentsLower(cleaned);
  const compactQ = normQuery.replace(/^\^/, '');

  const bySymbol = new Map<string, MarketSearchItem>();
  for (const item of localItems) {
    bySymbol.set(item.symbol.toUpperCase(), { ...item });
  }

  liveResults.forEach((live, idx) => {
    const upperSym = live.symbol.toUpperCase();
    const symLower = upperSym.toLowerCase();
    const baseSym = getBaseSymbol(live.symbol);
    const nameLower = foldAccentsLower(live.name);
    const bench = CHART_BENCHMARK_BY_SYMBOL.get(upperSym);

    const existing = bySymbol.get(upperSym);
    if (existing) {
      existing.exchangeDisplay = existing.exchangeDisplay || live.exchangeDisplay;
      existing.sector = existing.sector || live.sector;
      existing.isChartBenchmark = existing.isChartBenchmark || Boolean(bench);
      existing.benchmarkColor = existing.benchmarkColor ?? bench?.color;
      return;
    }

    let score = 86 - idx * 1.5;
    let matchReason = live.quoteType === 'INDEX' ? 'Benchmark' : 'Yahoo Finance';

    if (normQuery && symLower === normQuery) {
      score = 118;
      matchReason = live.quoteType === 'INDEX' ? 'Benchmark' : 'Exact ticker';
    } else if (compactQ && baseSym === compactQ) {
      score = 105;
      matchReason = live.quoteType === 'INDEX' ? 'Benchmark' : 'Exact ticker';
    } else if (normQuery.length >= 3 && nameLower.startsWith(normQuery)) {
      score = 92;
      matchReason = live.quoteType === 'INDEX' ? 'Benchmark' : 'Company match';
    }

    if (live.region === 'ca' || live.region === 'us') {
      score += 1;
    }

    bySymbol.set(upperSym, {
      symbol: live.symbol,
      name: live.name,
      quoteType: live.quoteType,
      exchangeDisplay: live.exchangeDisplay,
      region: live.region,
      sector: live.sector,
      score,
      matchReason,
      source: 'live',
      isChartBenchmark: Boolean(bench),
      benchmarkColor: bench?.color,
    });
  });

  return Array.from(bySymbol.values())
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aBench = a.quoteType === 'INDEX' || a.isChartBenchmark ? 1 : 0;
      const bBench = b.quoteType === 'INDEX' || b.isChartBenchmark ? 1 : 0;
      if (bBench !== aBench) return bBench - aBench;
      const regDiff = regionPriority(b.region) - regionPriority(a.region);
      if (regDiff !== 0) return regDiff;
      return a.symbol.localeCompare(b.symbol);
    })
    .slice(0, limit);
}

export function shouldPrioritizeMarketSection(
  raw: string,
  marketItems: readonly MarketSearchItem[],
  featureItems: readonly { score: number }[],
): boolean {
  if (marketItems.length === 0) return false;
  if (isConversationalFeatureQuery(raw)) return false;

  const trimmed = raw.trim();
  const cleaned = stripLeadingTickerPrefix(trimmed);
  if (cleaned.length <= 2 && !hasExplicitTickerSyntax(trimmed)) {
    return false;
  }

  if (featureItems.length === 0) return true;

  return marketItems[0].score >= 85;
}
