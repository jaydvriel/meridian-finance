import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { alignReturns, type ReturnPoint } from '@shared/analytics/technicals';
import { HttpError, readSetting, resolveWorkspace, upsertSetting } from './system.js';

export type StockRegion = 'all' | 'ca' | 'us' | 'intl';
export type StockRange = '15M' | '1H' | '1D' | '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';

export interface StockSearchResult {
  symbol: string;
  name: string;
  quoteType: 'EQUITY' | 'ETF' | 'INDEX';
  exchange: string;
  exchangeDisplay: string;
  region: Exclude<StockRegion, 'all'>;
  sector?: string;
  industry?: string;
}

export interface StockChartPoint {
  timestamp: number;
  date: string; // YYYY-MM-DD (or YYYY-MM-DDTHH:mmZ for intraday)
  close: number;
  volume?: number | null;
}

export interface StockQuoteResponse {
  symbol: string;
  name: string;
  currency: string;
  exchangeName: string;
  instrumentType: string;
  range: StockRange;
  isIntraday: boolean;
  price: number;
  previousClose: number;
  change: number;
  changePct: number;
  dayHigh: number | null;
  dayLow: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  volume: number | null;
  points: StockChartPoint[];
  fetchedAt: string;
  /** True when served from the persisted last-known cache because Yahoo failed. */
  stale?: boolean;
  /** ISO timestamp the stale snapshot was originally fetched. */
  asOf?: string;
}

export interface StockBatchQuote {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  previousClose: number;
  change: number;
  changePct: number;
  fiftyTwoWeekHigh?: number | null;
  fiftyTwoWeekLow?: number | null;
  stale?: boolean;
  asOf?: string;
}

export interface StockDetailsResponse {
  symbol: string;
  marketCap: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  eps: number | null;
  dividendYield: number | null;
  dividendRate: number | null;
  exDividendDate: string | null;
  beta: number | null;
  fiftyDayAverage: number | null;
  twoHundredDayAverage: number | null;
  averageVolume: number | null;
  sector: string | null;
  industry: string | null;
  earningsDate: string | null;
  payoutRatio: number | null;
  priceToBook: number | null;
  beta5Y: number | null;
  fetchedAt: string;
  stale?: boolean;
  asOf?: string;
}

export interface StockNewsItem {
  title: string;
  publisher: string;
  link: string;
  publishedAt: string | null;
}

const REQUEST_TIMEOUT_MS = 6000;
const SEARCH_CACHE_TTL_MS = 60 * 1000;
const QUOTE_CACHE_TTL_MS = 30 * 1000;
const DETAILS_CACHE_TTL_MS = 5 * 60 * 1000;
const NEWS_CACHE_TTL_MS = 5 * 60 * 1000;

const searchCache = new Map<string, { expiresAt: number; results: StockSearchResult[] }>();
const quoteCache = new Map<string, { expiresAt: number; data: StockQuoteResponse }>();
const dailySnapshotCache = new Map<string, { expiresAt: number; data: StockBatchQuote }>();
const detailsCache = new Map<string, { expiresAt: number; data: StockDetailsResponse }>();
const newsCache = new Map<string, { expiresAt: number; items: StockNewsItem[] }>();

const regionSchema = z.enum(['all', 'ca', 'us', 'intl']).default('all');
const rangeSchema = z.enum(['15M', '1H', '1D', '1W', '1M', '3M', '6M', 'YTD', '1Y', 'ALL']).default('1Y');
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();

const CA_EXCHANGES = new Set(['TOR', 'VAN', 'NEO', 'CNQ', 'TSX', 'TSXV', 'CSE']);
const US_INDEX_SYMBOLS = new Set(['^GSPC', '^IXIC', '^DJI', '^NDX', '^RUT', '^VIX']);
const US_EXCHANGES = new Set([
  'NMS',
  'NGM',
  'NCM',
  'NYQ',
  'ASE',
  'PCX',
  'BTS',
  'BATS',
  'OPR',
  'NYS',
  'NAS',
  'NASDAQ',
  'NYSE',
  'AMEX',
  'ARCX',
  'PNK',
  'OTC',
  'SNP',
  'DJI',
  'NIM',
  'WCB',
  'CBT',
  'CME',
  'NYB',
]);

function inferRegion(symbol: string, exchange: string): Exclude<StockRegion, 'all'> {
  const upperSym = symbol.toUpperCase();
  const upperExch = exchange.toUpperCase();
  if (
    upperSym === '^GSPTSE' ||
    upperSym.endsWith('.TO') ||
    upperSym.endsWith('.V') ||
    upperSym.endsWith('.NE') ||
    upperSym.endsWith('.CN') ||
    CA_EXCHANGES.has(upperExch)
  ) {
    return 'ca';
  }
  if (
    US_EXCHANGES.has(upperExch) ||
    US_INDEX_SYMBOLS.has(upperSym) ||
    (!upperSym.includes('.') && /^[A-Z0-9-]+$/.test(upperSym))
  ) {
    return 'us';
  }
  return 'intl';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function fetchYahooOnce<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MeridianFinance/1.0',
      },
      signal: controller.signal,
    });
    if (res.status === 404) {
      throw new HttpError(404, 'SYMBOL_NOT_FOUND', 'Symbol not found on Yahoo Finance.');
    }
    if (!res.ok) {
      throw new HttpError(502, 'YAHOO_UPSTREAM_ERROR', `Yahoo Finance returned HTTP ${res.status}.`);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new HttpError(504, 'YAHOO_TIMEOUT', 'Yahoo Finance request timed out.');
    }
    throw new HttpError(502, 'YAHOO_UNAVAILABLE', 'Unable to reach Yahoo Finance right now.');
  } finally {
    clearTimeout(timer);
  }
}

const RETRYABLE_YAHOO_CODES = new Set(['YAHOO_UPSTREAM_ERROR', 'YAHOO_TIMEOUT', 'YAHOO_UNAVAILABLE']);

export interface YahooRetryOptions {
  retries?: number;
  baseDelayMs?: number;
}

/** Fetches Yahoo JSON, retrying transient failures (429/5xx/timeouts/network) with exponential backoff. */
export async function fetchYahooJson<T>(url: string, options: YahooRetryOptions = {}): Promise<T> {
  const retries = options.retries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 300;
  let attempt = 0;
  for (;;) {
    try {
      return await fetchYahooOnce<T>(url);
    } catch (err) {
      const retryable = err instanceof HttpError && RETRYABLE_YAHOO_CODES.has(err.code);
      if (!retryable || attempt >= retries) throw err;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 3 ** attempt));
      attempt += 1;
    }
  }
}

// ---- Persistent last-known cache (survives Yahoo outages and restarts) ----

function savePersistedCache(
  db: DatabaseSync,
  table: 'stock_quote_cache' | 'stock_details_cache',
  key: string,
  payload: unknown,
): void {
  try {
    const keyCol = table === 'stock_quote_cache' ? 'cache_key' : 'symbol';
    db.prepare(
      `INSERT INTO ${table} (${keyCol}, payload, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(${keyCol}) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
    ).run(key, JSON.stringify(payload), new Date().toISOString());
  } catch {
    // Persistence is best-effort; never fail a live response because of it.
  }
}

export function loadPersistedCache<T>(
  db: DatabaseSync,
  table: 'stock_quote_cache' | 'stock_details_cache',
  key: string,
): (T & { stale: true; asOf: string }) | null {
  try {
    const keyCol = table === 'stock_quote_cache' ? 'cache_key' : 'symbol';
    const row = db
      .prepare(`SELECT payload, fetched_at FROM ${table} WHERE ${keyCol} = ?`)
      .get(key) as { payload: string; fetched_at: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.payload) as T;
    return { ...parsed, stale: true, asOf: row.fetched_at };
  } catch {
    return null;
  }
}

interface YahooSearchResponse {
  quotes?: Array<{
    symbol?: string;
    shortname?: string;
    longname?: string;
    quoteType?: string;
    exchange?: string;
    exchDisp?: string;
    sector?: string;
    industry?: string;
  }>;
  news?: Array<{
    title?: string;
    publisher?: string;
    link?: string;
    providerPublishTime?: number;
  }>;
}

export function normalizeYahooSearchQuotes(
  quotes: YahooSearchResponse['quotes'],
  region: StockRegion = 'all',
): StockSearchResult[] {
  const results: StockSearchResult[] = [];
  const seen = new Set<string>();
  for (const item of quotes ?? []) {
    const rawSymbol = typeof item.symbol === 'string' ? item.symbol.trim() : '';
    if (!rawSymbol) continue;
    if (item.quoteType !== 'EQUITY' && item.quoteType !== 'ETF' && item.quoteType !== 'INDEX') {
      continue;
    }
    const upperSym = rawSymbol.toUpperCase();
    if (seen.has(upperSym)) continue;
    const exchange = item.exchange ?? '';
    const itemRegion = inferRegion(rawSymbol, exchange);
    if (region !== 'all' && itemRegion !== region) continue;
    seen.add(upperSym);
    results.push({
      symbol: rawSymbol,
      name: item.longname || item.shortname || rawSymbol,
      quoteType: item.quoteType,
      exchange,
      exchangeDisplay: item.exchDisp || exchange || '—',
      region: itemRegion,
      sector: item.sector || undefined,
      industry: item.industry || undefined,
    });
  }
  return results;
}

interface YahooChartDividendEvent {
  amount?: number;
  date?: number;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        shortName?: string;
        longName?: string;
        currency?: string;
        exchangeName?: string;
        instrumentType?: string;
        regularMarketPrice?: number;
        regularMarketPreviousClose?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketDayHigh?: number;
        regularMarketDayLow?: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
        regularMarketVolume?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
      events?: {
        dividends?: Record<string, YahooChartDividendEvent>;
      };
    }>;
    error?: { code?: string; description?: string } | null;
  };
}

interface YahooRawField {
  raw?: number;
  fmt?: string;
}

interface YahooQuoteSummaryResponse {
  quoteSummary?: {
    result?: Array<{
      summaryDetail?: {
        marketCap?: YahooRawField;
        trailingPE?: YahooRawField;
        forwardPE?: YahooRawField;
        dividendYield?: YahooRawField;
        dividendRate?: YahooRawField;
        exDividendDate?: YahooRawField;
        beta?: YahooRawField;
        fiftyDayAverage?: YahooRawField;
        twoHundredDayAverage?: YahooRawField;
        averageVolume?: YahooRawField;
        payoutRatio?: YahooRawField;
      };
      defaultKeyStatistics?: {
        trailingEps?: YahooRawField;
        forwardPE?: YahooRawField;
        beta?: YahooRawField;
        priceToBook?: YahooRawField;
      };
      calendarEvents?: {
        earnings?: { earningsDate?: YahooRawField[] };
      };
      financialData?: {
        targetMeanPrice?: YahooRawField;
      };
    }>;
  };
}

function yahooRawNum(v: YahooRawField | undefined): number | null {
  return finiteOrNull(v?.raw);
}

export function resolvePreviousCloseFromBars(
  meta: {
    regularMarketPreviousClose?: number;
    previousClose?: number;
    chartPreviousClose?: number;
  },
  barCloses: number[],
  allowChartPreviousClose: boolean,
): number | null {
  const direct = finiteOrNull(meta.regularMarketPreviousClose) ?? finiteOrNull(meta.previousClose);
  if (direct !== null && direct > 0) return round2(direct);
  if (allowChartPreviousClose) {
    const chartPrev = finiteOrNull(meta.chartPreviousClose);
    if (chartPrev !== null && chartPrev > 0) return round2(chartPrev);
  }
  if (barCloses.length >= 2) {
    return round2(barCloses[barCloses.length - 2]);
  }
  if (barCloses.length === 1) {
    return round2(barCloses[0]);
  }
  return null;
}

export function computeRollingAverage(values: number[], window: number, minSamples: number): number | null {
  const valid = values.filter((v) => Number.isFinite(v) && v >= 0);
  if (valid.length < minSamples) return null;
  const slice = valid.slice(-window);
  const sum = slice.reduce((acc, v) => acc + v, 0);
  return round2(sum / slice.length);
}

export function computeDividendStats(
  dividends: Record<string, YahooChartDividendEvent> | undefined,
  currentPrice: number | null,
  nowSec: number = Math.floor(Date.now() / 1000),
): { dividendRate: number | null; dividendYield: number | null; exDividendDate: string | null } {
  if (!dividends) {
    return { dividendRate: null, dividendYield: null, exDividendDate: null };
  }
  const oneYearAgo = nowSec - 365 * 86400;
  let annualTotal = 0;
  let hasRecent = false;
  let latestDateSec: number | null = null;

  for (const ev of Object.values(dividends)) {
    const amount = finiteOrNull(ev?.amount);
    const dateSec = finiteOrNull(ev?.date);
    if (dateSec !== null && (latestDateSec === null || dateSec > latestDateSec)) {
      latestDateSec = dateSec;
    }
    if (amount !== null && amount > 0 && dateSec !== null && dateSec >= oneYearAgo && dateSec <= nowSec + 86400) {
      annualTotal += amount;
      hasRecent = true;
    }
  }

  const dividendRate = hasRecent ? round2(annualTotal) : null;
  const dividendYield =
    dividendRate !== null && currentPrice !== null && currentPrice > 0
      ? round2((dividendRate / currentPrice) * 100)
      : null;
  const exDividendDate = latestDateSec !== null ? new Date(latestDateSec * 1000).toISOString().slice(0, 10) : null;

  return { dividendRate, dividendYield, exDividendDate };
}

export function normalizeNewsItems(
  rawNews: YahooSearchResponse['news'],
  limit: number = 5,
): StockNewsItem[] {
  if (!Array.isArray(rawNews)) return [];
  const items: StockNewsItem[] = [];
  for (const item of rawNews) {
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    const link = typeof item?.link === 'string' ? item.link.trim() : '';
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    const publisher = typeof item?.publisher === 'string' && item.publisher.trim() ? item.publisher.trim() : 'News';
    const ts = finiteOrNull(item?.providerPublishTime);
    items.push({
      title,
      publisher,
      link,
      publishedAt: ts !== null && ts > 0 ? new Date(ts * 1000).toISOString() : null,
    });
    if (items.length >= limit) break;
  }
  return items;
}

export async function fetchDailySnapshot(db: DatabaseSync, symbol: string): Promise<StockBatchQuote> {
  const cached = dailySnapshotCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const encoded = encodeURIComponent(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=5d&interval=1d`;
  let data: YahooChartResponse;
  try {
    data = await fetchYahooJson<YahooChartResponse>(url);
  } catch (err) {
    const fallback = loadPersistedCache<StockBatchQuote>(db, 'stock_quote_cache', `snap|${symbol}`);
    if (fallback && !(err instanceof HttpError && err.statusCode === 404)) return fallback;
    throw err;
  }
  const result = data.chart?.result?.[0];
  if (!result) {
    throw new HttpError(404, 'SYMBOL_NOT_FOUND', `No data found for "${symbol}".`);
  }

  const meta = result.meta ?? {};
  const closes = (result.indicators?.quote?.[0]?.close ?? []).filter(
    (c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0,
  );
  const rawPrice = finiteOrNull(meta.regularMarketPrice) ?? (closes.length > 0 ? closes[closes.length - 1] : null);
  if (rawPrice === null || rawPrice <= 0) {
    throw new HttpError(404, 'NO_PRICE_DATA', `No price data available for "${symbol}".`);
  }

  const price = round2(rawPrice);
  const prevClose = resolvePreviousCloseFromBars(meta, closes, false) ?? price;
  const change = round2(price - prevClose);
  const changePct = prevClose > 0 ? round2((change / prevClose) * 100) : 0;

  const snapshot: StockBatchQuote = {
    symbol: meta.symbol || symbol,
    name: meta.longName || meta.shortName || symbol,
    currency: meta.currency || 'USD',
    price,
    previousClose: prevClose,
    change,
    changePct,
    fiftyTwoWeekHigh: finiteOrNull(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: finiteOrNull(meta.fiftyTwoWeekLow),
  };

  dailySnapshotCache.set(symbol, { expiresAt: Date.now() + QUOTE_CACHE_TTL_MS, data: snapshot });
  savePersistedCache(db, 'stock_quote_cache', `snap|${symbol}`, snapshot);
  return snapshot;
}

function buildYahooChartUrl(
  symbol: string,
  range: StockRange,
  from?: string,
  to?: string,
): { url: string; isIntraday: boolean } {
  const encoded = encodeURIComponent(symbol);
  if (from || to) {
    const startSec = from
      ? Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000)
      : Math.floor(Date.now() / 1000) - 365 * 86400;
    const endSec = to
      ? Math.floor(Date.parse(`${to}T23:59:59Z`) / 1000)
      : Math.floor(Date.now() / 1000);
    const spanDays = Math.max(1, (endSec - startSec) / 86400);
    const interval = spanDays <= 5 ? '15m' : spanDays <= 550 ? '1d' : '1wk';
    return {
      url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?period1=${startSec}&period2=${endSec}&interval=${interval}`,
      isIntraday: interval === '15m',
    };
  }

  switch (range) {
    case '15M':
    case '1H':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1d&interval=1m`,
        isIntraday: true,
      };
    case '1D':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1d&interval=5m`,
        isIntraday: true,
      };
    case '1W':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=5d&interval=15m`,
        isIntraday: true,
      };
    case '1M':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1mo&interval=1d`,
        isIntraday: false,
      };
    case '3M':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=3mo&interval=1d`,
        isIntraday: false,
      };
    case '6M':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=6mo&interval=1d`,
        isIntraday: false,
      };
    case 'YTD':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=ytd&interval=1d`,
        isIntraday: false,
      };
    case '1Y':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1y&interval=1d`,
        isIntraday: false,
      };
    case 'ALL':
      return {
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=max&interval=1wk`,
        isIntraday: false,
      };
  }
}

const WATCHLIST_SYMBOL_RE = /^[A-Z0-9._^=-]{1,20}$/;
const watchlistBodySchema = z.object({
  symbols: z.array(z.string().trim().min(1).max(20)).max(50),
});

function watchlistSettingKey(workspace: string): string {
  return `stock_watchlist_${workspace}`;
}

function normalizeWatchlistSymbols(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const cleaned = input
    .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
    .filter((s) => Boolean(s) && WATCHLIST_SYMBOL_RE.test(s));
  return Array.from(new Set(cleaned)).slice(0, 50);
}

export function createStocksRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/watchlist', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const raw = readSetting(db, watchlistSettingKey(workspace));
      if (!raw) {
        res.json({ symbols: null, configured: false });
        return;
      }
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (!Array.isArray(parsed)) {
        res.json({ symbols: null, configured: false });
        return;
      }
      res.json({ symbols: normalizeWatchlistSymbols(parsed), configured: true });
    } catch (err) {
      next(err);
    }
  });

  router.put('/watchlist', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const body = watchlistBodySchema.parse(req.body);
      const symbols = normalizeWatchlistSymbols(body.symbols);
      upsertSetting(db, watchlistSettingKey(workspace), JSON.stringify(symbols));
      res.json({ symbols, configured: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/search', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const region = regionSchema.parse(req.query.region ?? 'all');
      if (!q) {
        res.json({ results: [] as StockSearchResult[] });
        return;
      }

      const cacheKey = `${q.toLowerCase()}|${region}`;
      const cached = searchCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ results: cached.results });
        return;
      }

      const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0`;
      const data = await fetchYahooJson<YahooSearchResponse>(url);
      const results = normalizeYahooSearchQuotes(data.quotes, region);

      searchCache.set(cacheKey, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, results });
      res.json({ results: results.slice(0, 12) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/quote/:symbol', async (req, res, next) => {
    try {
      const symbol = req.params.symbol.trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }

      const range = rangeSchema.parse(req.query.range ?? '1Y');
      const from = isoDateSchema.parse(
        typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : undefined,
      );
      const to = isoDateSchema.parse(
        typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : undefined,
      );

      const cacheKey = `${symbol}|${range}|${from ?? ''}|${to ?? ''}`;
      const cached = quoteCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json(cached.data);
        return;
      }

      const { url, isIntraday } = buildYahooChartUrl(symbol, range, from, to);
      let data: YahooChartResponse;
      try {
        data = await fetchYahooJson<YahooChartResponse>(url);
      } catch (fetchErr) {
        const fallback = loadPersistedCache<StockQuoteResponse>(db, 'stock_quote_cache', cacheKey);
        if (fallback && !(fetchErr instanceof HttpError && fetchErr.statusCode === 404)) {
          res.json(fallback);
          return;
        }
        throw fetchErr;
      }

      if (data.chart?.error) {
        throw new HttpError(
          404,
          'SYMBOL_NOT_FOUND',
          data.chart.error.description || `Symbol "${symbol}" was not found.`,
        );
      }

      const result = data.chart?.result?.[0];
      if (!result) {
        throw new HttpError(404, 'SYMBOL_NOT_FOUND', `No data found for "${symbol}".`);
      }

      const meta = result.meta ?? {};
      const timestamps = result.timestamp ?? [];
      const quoteIndicators = result.indicators?.quote?.[0];
      const closes = quoteIndicators?.close ?? [];
      const volumes = quoteIndicators?.volume ?? [];

      const points: StockChartPoint[] = [];
      for (let i = 0; i < Math.min(timestamps.length, closes.length); i += 1) {
        const ts = timestamps[i];
        const c = closes[i];
        if (typeof ts !== 'number' || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) {
          continue;
        }
        const iso = new Date(ts * 1000).toISOString();
        const rawVol = finiteOrNull(volumes[i]);
        points.push({
          timestamp: ts,
          date: isIntraday ? iso.slice(0, 16) + 'Z' : iso.slice(0, 10),
          close: round2(c),
          volume: rawVol !== null && rawVol >= 0 ? Math.round(rawVol) : null,
        });
      }

      const trimmedPoints = (() => {
        if (from || to || points.length === 0) return points;
        if (range === '15M' || range === '1H') {
          const windowSec = range === '15M' ? 15 * 60 : 60 * 60;
          const cutoff = points[points.length - 1].timestamp - windowSec;
          const sliced = points.filter((p) => p.timestamp >= cutoff);
          return sliced.length > 0 ? sliced : points.slice(-1);
        }
        return points;
      })();

      const rawPrice =
        finiteOrNull(meta.regularMarketPrice) ??
        (trimmedPoints.length > 0 ? trimmedPoints[trimmedPoints.length - 1].close : null);
      if (rawPrice === null || rawPrice <= 0) {
        throw new HttpError(404, 'NO_PRICE_DATA', `No price data available for "${symbol}".`);
      }

      const price = round2(rawPrice);
      const isSingleDayView = !from && !to && (range === '15M' || range === '1H' || range === '1D');
      let resolvedPrev = resolvePreviousCloseFromBars(
        meta,
        isSingleDayView ? [] : trimmedPoints.map((p) => p.close),
        isSingleDayView,
      );
      if (!isSingleDayView && (finiteOrNull(meta.regularMarketPreviousClose) === null && finiteOrNull(meta.previousClose) === null)) {
        try {
          const snap = await fetchDailySnapshot(db, symbol);
          resolvedPrev = snap.previousClose;
        } catch {
          // Keep bar-based fallback if daily snapshot request fails
        }
      }
      const firstClose = trimmedPoints.length > 0 ? trimmedPoints[0].close : price;
      const previousClose = round2(resolvedPrev ?? firstClose);
      const change = round2(price - previousClose);
      const changePct = previousClose > 0 ? round2((change / previousClose) * 100) : 0;

      const payload: StockQuoteResponse = {
        symbol: meta.symbol || symbol,
        name: meta.longName || meta.shortName || symbol,
        currency: meta.currency || 'USD',
        exchangeName: meta.exchangeName || '—',
        instrumentType: meta.instrumentType || 'EQUITY',
        range,
        isIntraday,
        price,
        previousClose,
        change,
        changePct,
        dayHigh: finiteOrNull(meta.regularMarketDayHigh),
        dayLow: finiteOrNull(meta.regularMarketDayLow),
        fiftyTwoWeekHigh: finiteOrNull(meta.fiftyTwoWeekHigh),
        fiftyTwoWeekLow: finiteOrNull(meta.fiftyTwoWeekLow),
        volume: finiteOrNull(meta.regularMarketVolume),
        points: trimmedPoints,
        fetchedAt: new Date().toISOString(),
      };

      quoteCache.set(cacheKey, { expiresAt: Date.now() + QUOTE_CACHE_TTL_MS, data: payload });
      savePersistedCache(db, 'stock_quote_cache', cacheKey, payload);
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/batch', async (req, res, next) => {
    try {
      const raw = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      const symbols = Array.from(
        new Set(
          raw
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter((s) => Boolean(s) && /^[A-Z0-9._^=-]{1,20}$/.test(s)),
        ),
      ).slice(0, 30);

      if (symbols.length === 0) {
        res.json({ quotes: [] as StockBatchQuote[] });
        return;
      }

      const settled = await Promise.allSettled(symbols.map((sym) => fetchDailySnapshot(db, sym)));
      const quotes: StockBatchQuote[] = [];
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          quotes.push(item.value);
        }
      }

      res.json({ quotes });
    } catch (err) {
      next(err);
    }
  });

  router.get('/details/:symbol', async (req, res, next) => {
    try {
      const symbol = req.params.symbol.trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }

      const cached = detailsCache.get(symbol);
      if (cached && cached.expiresAt > Date.now()) {
        res.json(cached.data);
        return;
      }

      const encoded = encodeURIComponent(symbol);
      const chartUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1y&interval=1d&events=div,split`;
      const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encoded}&quotesCount=5&newsCount=0`;
      const summaryUrl = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encoded}?modules=summaryDetail,defaultKeyStatistics,financialData,calendarEvents`;

      const [chartRes, searchRes, summaryRes] = await Promise.allSettled([
        fetchYahooJson<YahooChartResponse>(chartUrl),
        fetchYahooJson<YahooSearchResponse>(searchUrl),
        fetchYahooJson<YahooQuoteSummaryResponse>(summaryUrl),
      ]);

      if (
        chartRes.status === 'rejected' &&
        searchRes.status === 'rejected' &&
        summaryRes.status === 'rejected'
      ) {
        const fallback = loadPersistedCache<StockDetailsResponse>(db, 'stock_details_cache', symbol);
        if (fallback) {
          res.json(fallback);
          return;
        }
        throw chartRes.reason;
      }

      let fiftyDayAverage: number | null = null;
      let twoHundredDayAverage: number | null = null;
      let averageVolume: number | null = null;
      let dividendRate: number | null = null;
      let dividendYield: number | null = null;
      let exDividendDate: string | null = null;

      if (chartRes.status === 'fulfilled') {
        const result = chartRes.value.chart?.result?.[0];
        if (result) {
          const quoteInd = result.indicators?.quote?.[0];
          const closes = (quoteInd?.close ?? []).filter(
            (c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0,
          );
          const volumes = (quoteInd?.volume ?? []).filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
          );
          fiftyDayAverage = computeRollingAverage(closes, 50, 10);
          twoHundredDayAverage = computeRollingAverage(closes, 200, 50);
          const avgVolRaw = computeRollingAverage(volumes, 63, 5);
          averageVolume = avgVolRaw !== null ? Math.round(avgVolRaw) : null;

          const currentPrice =
            finiteOrNull(result.meta?.regularMarketPrice) ??
            (closes.length > 0 ? closes[closes.length - 1] : null);
          const divStats = computeDividendStats(result.events?.dividends, currentPrice);
          dividendRate = divStats.dividendRate;
          dividendYield = divStats.dividendYield;
          exDividendDate = divStats.exDividendDate;
        }
      }

      let sector: string | null = null;
      let industry: string | null = null;
      if (searchRes.status === 'fulfilled') {
        const exact = (searchRes.value.quotes ?? []).find(
          (q) => q.symbol?.toUpperCase() === symbol,
        );
        if (exact) {
          sector = exact.sector?.trim() || null;
          industry = exact.industry?.trim() || null;
        }
      }

      let marketCap: number | null = null;
      let trailingPE: number | null = null;
      let forwardPE: number | null = null;
      let eps: number | null = null;
      let beta: number | null = null;
      let earningsDate: string | null = null;
      let payoutRatio: number | null = null;
      let priceToBook: number | null = null;
      let beta5Y: number | null = null;

      if (summaryRes.status === 'fulfilled') {
        const s = summaryRes.value.quoteSummary?.result?.[0];
        const sd = s?.summaryDetail;
        const ks = s?.defaultKeyStatistics;
        marketCap = yahooRawNum(sd?.marketCap);
        trailingPE = yahooRawNum(sd?.trailingPE);
        forwardPE = yahooRawNum(sd?.forwardPE) ?? yahooRawNum(ks?.forwardPE);
        eps = yahooRawNum(ks?.trailingEps);
        beta = yahooRawNum(sd?.beta) ?? yahooRawNum(ks?.beta);
        beta5Y = yahooRawNum(ks?.beta);
        priceToBook = yahooRawNum(ks?.priceToBook);
        payoutRatio = yahooRawNum(sd?.payoutRatio);
        const nowSec = Date.now() / 1000;
        const upcomingEarnings = (s?.calendarEvents?.earnings?.earningsDate ?? [])
          .map((d) => yahooRawNum(d))
          .filter((d): d is number => d !== null && d > nowSec - 86400)
          .sort((a, b) => a - b)[0];
        if (upcomingEarnings !== undefined) {
          earningsDate = new Date(upcomingEarnings * 1000).toISOString().slice(0, 10);
        }
        const summaryDivYield = yahooRawNum(sd?.dividendYield);
        if (summaryDivYield !== null) dividendYield = round2(summaryDivYield * 100);
        const summaryDivRate = yahooRawNum(sd?.dividendRate);
        if (summaryDivRate !== null) dividendRate = round2(summaryDivRate);
        const summaryExDiv = yahooRawNum(sd?.exDividendDate);
        if (summaryExDiv !== null && summaryExDiv > 0) {
          exDividendDate = new Date(summaryExDiv * 1000).toISOString().slice(0, 10);
        }
        const summary50 = yahooRawNum(sd?.fiftyDayAverage);
        if (summary50 !== null) fiftyDayAverage = round2(summary50);
        const summary200 = yahooRawNum(sd?.twoHundredDayAverage);
        if (summary200 !== null) twoHundredDayAverage = round2(summary200);
        const summaryAvgVol = yahooRawNum(sd?.averageVolume);
        if (summaryAvgVol !== null) averageVolume = Math.round(summaryAvgVol);
      }

      const payload: StockDetailsResponse = {
        symbol,
        marketCap,
        trailingPE: trailingPE !== null ? round2(trailingPE) : null,
        forwardPE: forwardPE !== null ? round2(forwardPE) : null,
        eps: eps !== null ? round2(eps) : null,
        dividendYield,
        dividendRate,
        exDividendDate,
        beta: beta !== null ? round2(beta) : null,
        fiftyDayAverage,
        twoHundredDayAverage,
        averageVolume,
        sector,
        industry,
        earningsDate,
        payoutRatio: payoutRatio !== null ? round2(payoutRatio * 100) : null,
        priceToBook: priceToBook !== null ? round2(priceToBook) : null,
        beta5Y: beta5Y !== null ? round2(beta5Y) : null,
        fetchedAt: new Date().toISOString(),
      };

      detailsCache.set(symbol, { expiresAt: Date.now() + DETAILS_CACHE_TTL_MS, data: payload });
      savePersistedCache(db, 'stock_details_cache', symbol, payload);
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/news/:symbol', async (req, res, next) => {
    try {
      const symbol = req.params.symbol.trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }

      const cached = newsCache.get(symbol);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ items: cached.items });
        return;
      }

      const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=14`;
      const data = await fetchYahooJson<YahooSearchResponse>(url);
      const items = normalizeNewsItems(data.news, 10);

      newsCache.set(symbol, { expiresAt: Date.now() + NEWS_CACHE_TTL_MS, items });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  // ---- Price alerts (evaluated by the stock alert scheduler; surfaced in the bell) ----
  const alertKindSchema = z.enum(['above', 'below', 'move_pct', 'near_52w_high', 'near_52w_low']);
  const alertBodySchema = z.object({
    symbol: z.string().trim().min(1).max(20),
    kind: alertKindSchema,
    threshold: z.number().finite().positive().max(1_000_000),
  });

  interface StockAlertRow {
    id: string;
    symbol: string;
    kind: string;
    threshold: number;
    triggered_at: string | null;
    triggered_detail: string | null;
    created_at: string;
  }

  const mapAlert = (row: StockAlertRow) => ({
    id: row.id,
    symbol: row.symbol,
    kind: row.kind,
    threshold: row.threshold,
    triggeredAt: row.triggered_at,
    triggeredDetail: row.triggered_detail,
    createdAt: row.created_at,
  });

  router.get('/alerts', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const symbol =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim().toUpperCase()
          : null;
      const rows = (
        symbol
          ? db
              .prepare(`SELECT * FROM stock_alerts WHERE workspace = ? AND symbol = ? ORDER BY created_at DESC`)
              .all(workspace, symbol)
          : db
              .prepare(`SELECT * FROM stock_alerts WHERE workspace = ? ORDER BY created_at DESC`)
              .all(workspace)
      ) as unknown as StockAlertRow[];
      res.json({ alerts: rows.map(mapAlert) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/alerts', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const body = alertBodySchema.parse(req.body);
      const symbol = body.symbol.toUpperCase();
      if (!/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }
      const count = (
        db.prepare(`SELECT COUNT(*) AS n FROM stock_alerts WHERE workspace = ?`).get(workspace) as {
          n: number;
        }
      ).n;
      if (count >= 100) {
        throw new HttpError(400, 'ALERT_LIMIT', 'You can keep up to 100 stock alerts.');
      }
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO stock_alerts (id, workspace, symbol, kind, threshold, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, workspace, symbol, body.kind, body.threshold, createdAt);
      res.status(201).json(
        mapAlert({
          id,
          symbol,
          kind: body.kind,
          threshold: body.threshold,
          triggered_at: null,
          triggered_detail: null,
          created_at: createdAt,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/alerts/:id/rearm', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      db.prepare(
        `UPDATE stock_alerts SET triggered_at = NULL, triggered_detail = NULL WHERE id = ? AND workspace = ?`,
      ).run(req.params.id, workspace);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/alerts/:id', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      db.prepare(`DELETE FROM stock_alerts WHERE id = ? AND workspace = ?`).run(req.params.id, workspace);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ---- My Plan: targets, thesis, tags ----
  const planBodySchema = z.object({
    targetBuy: z.number().finite().positive().nullable().optional(),
    targetSell: z.number().finite().positive().nullable().optional(),
    thesis: z.string().max(4000).optional(),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
  });

  const readPlan = (workspace: string, symbol: string) => {
    const row = db
      .prepare(`SELECT * FROM stock_plans WHERE workspace = ? AND symbol = ?`)
      .get(workspace, symbol) as
      | {
          target_buy: number | null;
          target_sell: number | null;
          thesis: string;
          tags: string;
          updated_at: string;
        }
      | undefined;
    let tags: string[] = [];
    if (row) {
      try {
        const parsed: unknown = JSON.parse(row.tags);
        if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string');
      } catch {
        tags = [];
      }
    }
    return {
      symbol,
      targetBuy: row?.target_buy ?? null,
      targetSell: row?.target_sell ?? null,
      thesis: row?.thesis ?? '',
      tags,
      updatedAt: row?.updated_at ?? null,
    };
  };

  router.get('/plans', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const rows = db
        .prepare(`SELECT symbol FROM stock_plans WHERE workspace = ?`)
        .all(workspace) as Array<{ symbol: string }>;
      res.json({ plans: rows.map((r) => readPlan(workspace, r.symbol)) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/plan/:symbol', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const symbol = req.params.symbol.trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }
      res.json(readPlan(workspace, symbol));
    } catch (err) {
      next(err);
    }
  });

  router.put('/plan/:symbol', (req, res, next) => {
    try {
      const workspace = resolveWorkspace(db, req);
      const symbol = req.params.symbol.trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9._^=-]{1,20}$/.test(symbol)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide a valid ticker symbol.');
      }
      const body = planBodySchema.parse(req.body);
      const current = readPlan(workspace, symbol);
      const next_ = {
        targetBuy: body.targetBuy === undefined ? current.targetBuy : body.targetBuy,
        targetSell: body.targetSell === undefined ? current.targetSell : body.targetSell,
        thesis: body.thesis ?? current.thesis,
        tags: body.tags ?? current.tags,
      };
      db.prepare(
        `INSERT INTO stock_plans (workspace, symbol, target_buy, target_sell, thesis, tags, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace, symbol) DO UPDATE SET
           target_buy = excluded.target_buy, target_sell = excluded.target_sell,
           thesis = excluded.thesis, tags = excluded.tags, updated_at = excluded.updated_at`,
      ).run(
        workspace,
        symbol,
        next_.targetBuy,
        next_.targetSell,
        next_.thesis,
        JSON.stringify(next_.tags),
        new Date().toISOString(),
      );
      res.json(readPlan(workspace, symbol));
    } catch (err) {
      next(err);
    }
  });

  // ---- Benchmark compare (% return, both rebased to 0 at the start of the range) ----
  router.get('/compare', async (req, res, next) => {
    try {
      const symbol = String(req.query.symbol ?? '').trim().toUpperCase();
      const benchmark = String(req.query.benchmark ?? '').trim().toUpperCase();
      const re = /^[A-Z0-9._^=-]{1,20}$/;
      if (!re.test(symbol) || !re.test(benchmark)) {
        throw new HttpError(400, 'INVALID_SYMBOL', 'Please provide valid ticker symbols.');
      }
      const range = rangeSchema.parse(req.query.range ?? '1Y');
      const loadSeries = async (sym: string) => {
        const { url, isIntraday } = buildYahooChartUrl(sym, range);
        const data = await fetchYahooJson<YahooChartResponse>(url);
        const result = data.chart?.result?.[0];
        if (!result) throw new HttpError(404, 'SYMBOL_NOT_FOUND', `No data found for "${sym}".`);
        const ts = result.timestamp ?? [];
        const closes = result.indicators?.quote?.[0]?.close ?? [];
        const pts: Array<{ timestamp: number; date: string; close: number }> = [];
        for (let i = 0; i < Math.min(ts.length, closes.length); i += 1) {
          const t = ts[i];
          const c = closes[i];
          if (typeof t !== 'number' || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
          const iso = new Date(t * 1000).toISOString();
          pts.push({ timestamp: t, date: isIntraday ? iso.slice(0, 16) + 'Z' : iso.slice(0, 10), close: c });
        }
        return pts;
      };
      const [stockPts, benchPts] = await Promise.all([loadSeries(symbol), loadSeries(benchmark)]);
      const points: ReturnPoint[] = alignReturns(stockPts, benchPts);
      res.json({ symbol, benchmark, range, points });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
