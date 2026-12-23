import type { DatabaseSync } from 'node:sqlite';
import { normalizeRow, normalizeRows, runInTransaction } from '../db/connection.js';
import type { RefreshQuotesResponse } from '@shared/types/api';
import type { Currency, MarketQuote, Workspace } from '@shared/types/finance';
import {
  computeTrailingAnnualDividendPerShare,
  type YahooDividendEvent,
} from '@shared/analytics/portfolio';

export interface EffectiveFxRate {
  rate: number;
  source: string;
  override: number | null;
}

interface MarketQuoteRow {
  symbol: string;
  name: string;
  price: number;
  previous_close: number;
  change_pct: number;
  currency: Currency;
  asset_type: 'etf' | 'equity' | 'fx' | 'index';
  source: MarketQuote['source'];
  fetched_at: string;
}

interface HoldingSymbolRow {
  symbol: string;
  name: string;
  currency: Currency;
  asset_class: string;
}

const DEFAULT_FX_RATE = 1.385;
const REQUEST_TIMEOUT_MS = 4000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function mapQuoteRow(row: MarketQuoteRow): MarketQuote {
  return {
    symbol: row.symbol,
    name: row.name,
    price: Number(row.price),
    previousClose: Number(row.previous_close),
    changePct: Number(row.change_pct),
    currency: row.currency,
    assetType: row.asset_type,
    source: row.source,
    fetchedAt: row.fetched_at,
  };
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MeridianFinance/1.0',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getEffectiveFxRate(
  db: DatabaseSync,
  userOverride?: number | null,
): EffectiveFxRate {
  if (
    userOverride !== null &&
    userOverride !== undefined &&
    Number.isFinite(userOverride) &&
    userOverride > 0
  ) {
    return {
      rate: userOverride,
      source: 'manual',
      override: userOverride,
    };
  }

  const settingRow = normalizeRow<{ value: string }>(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'fx_override'`).get() as
      | Record<string, unknown>
      | undefined,
  );

  if (settingRow && settingRow.value !== 'null' && settingRow.value.trim() !== '') {
    let parsed: unknown = settingRow.value;
    try {
      parsed = JSON.parse(settingRow.value);
    } catch {
      parsed = Number(settingRow.value);
    }
    const overrideNum = typeof parsed === 'number' ? parsed : Number(parsed);
    if (Number.isFinite(overrideNum) && overrideNum > 0) {
      return {
        rate: overrideNum,
        source: 'manual',
        override: overrideNum,
      };
    }
  }

  const fxRow = normalizeRow<{ price: number; source: string }>(
    db.prepare(`SELECT price, source FROM market_quotes WHERE symbol = 'FXUSDCAD'`).get() as
      | Record<string, unknown>
      | undefined,
  );

  if (fxRow && Number.isFinite(Number(fxRow.price)) && Number(fxRow.price) > 0) {
    return {
      rate: Number(fxRow.price),
      source: fxRow.source || 'bank_of_canada',
      override: null,
    };
  }

  return {
    rate: DEFAULT_FX_RATE,
    source: 'fallback',
    override: null,
  };
}

interface BocValetResponse {
  observations?: Array<{
    d?: string;
    FXUSDCAD?: { v?: string | number };
  }>;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        regularMarketPrice?: number;
        regularMarketTime?: number;
        regularMarketPreviousClose?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        gmtoffset?: number;
        shortName?: string;
        longName?: string;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          close?: Array<number | null>;
        }>;
      };
      events?: {
        dividends?: Record<string, YahooDividendEvent>;
      };
    }>;
  };
}

function toExchangeDate(unixSeconds: number, gmtOffsetSeconds?: number): string {
  const offset =
    typeof gmtOffsetSeconds === 'number' && Number.isFinite(gmtOffsetSeconds)
      ? gmtOffsetSeconds
      : 0;
  return new Date((unixSeconds + offset) * 1000).toISOString().slice(0, 10);
}

function inferAssetType(symbol: string, assetClass?: string): 'etf' | 'equity' | 'fx' | 'index' {
  if (symbol.startsWith('^')) return 'index';
  if (symbol === 'FXUSDCAD') return 'fx';
  if (assetClass === 'cash_equiv' || assetClass === 'fixed_income') return 'etf';
  if (/\.(TO|V|NE)$/i.test(symbol) && ['XEQT.TO', 'VFV.TO', 'VDY.TO', 'CASH.TO', 'VEQT.TO', 'VGRO.TO', 'XGRO.TO', 'ZSP.TO', 'VAB.TO', 'ZAG.TO', 'CBIL.TO'].includes(symbol.toUpperCase())) {
    return 'etf';
  }
  return 'equity';
}

export async function refreshMarketQuotesAndBenchmarks(
  db: DatabaseSync,
  workspace: Workspace,
): Promise<RefreshQuotesResponse> {
  const now = new Date().toISOString();

  // 1. Fetch Bank of Canada Valet FXUSDCAD
  const bocData = await fetchJsonWithTimeout<BocValetResponse>(
    'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?recent=1',
  );
  const latestObs = bocData?.observations?.[bocData.observations.length - 1];
  const rawFx = latestObs?.FXUSDCAD?.v;
  const fxVal = rawFx !== undefined ? Number(rawFx) : NaN;

  // 2. Gather holding symbols + benchmarks
  const holdingRows = normalizeRows<HoldingSymbolRow>(
    db
      .prepare(`SELECT DISTINCT symbol, name, currency, asset_class FROM holdings WHERE workspace = ?`)
      .all(workspace) as Record<string, unknown>[],
  );

  const symbolTargets: Array<{
    symbol: string;
    name: string;
    currency: Currency;
    assetType: 'etf' | 'equity' | 'fx' | 'index';
  }> = [];
  const seen = new Set<string>();

  for (const h of holdingRows) {
    const sym = h.symbol.trim();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    symbolTargets.push({
      symbol: sym,
      name: h.name || sym,
      currency: h.currency === 'USD' ? 'USD' : 'CAD',
      assetType: inferAssetType(sym, h.asset_class),
    });
  }

  for (const bench of [
    { symbol: '^GSPC', name: 'S&P 500 Index', currency: 'USD' as Currency, assetType: 'index' as const },
    { symbol: '^GSPTSE', name: 'S&P/TSX Composite Index', currency: 'CAD' as Currency, assetType: 'index' as const },
  ]) {
    if (!seen.has(bench.symbol)) {
      seen.add(bench.symbol);
      symbolTargets.push(bench);
    }
  }

  // 3. Fetch Yahoo Finance chart endpoints in parallel with graceful fallback
  const yahooResults = await Promise.allSettled(
    symbolTargets.map(async (target) => {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(target.symbol)}?range=1y&interval=1d&events=div`;
      const data = await fetchJsonWithTimeout<YahooChartResponse>(url);
      let intradayPrevClose: number | null = null;
      const chartResult = data?.chart?.result?.[0];
      if (chartResult && !target.symbol.startsWith('^') && target.assetType !== 'fx') {
        const meta = chartResult.meta ?? {};
        const hasMetaPrev =
          (typeof meta.regularMarketPreviousClose === 'number' && meta.regularMarketPreviousClose > 0) ||
          (typeof meta.previousClose === 'number' && meta.previousClose > 0);
        // Yahoo's range=1y&interval=1d often omits meta.regularMarketPreviousClose and can
        // carry stale/null prior-day daily bars; fetch range=5d&interval=1h for exact prior close.
        if (!hasMetaPrev) {
          const marketDate =
            typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime)
              ? toExchangeDate(meta.regularMarketTime, meta.gmtoffset)
              : null;
          if (marketDate) {
            const hourlyUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(target.symbol)}?range=5d&interval=1h`;
            const hourly = await fetchJsonWithTimeout<YahooChartResponse>(hourlyUrl);
            const hRes = hourly?.chart?.result?.[0];
            const hTs = hRes?.timestamp ?? [];
            const hCloses = hRes?.indicators?.quote?.[0]?.close ?? [];
            const hOffset = hRes?.meta?.gmtoffset ?? meta.gmtoffset;
            for (let i = Math.min(hTs.length, hCloses.length) - 1; i >= 0; i -= 1) {
              const t = hTs[i];
              const c = hCloses[i];
              if (typeof t === 'number' && typeof c === 'number' && Number.isFinite(c) && c > 0) {
                if (toExchangeDate(t, hOffset) < marketDate) {
                  intradayPrevClose = round2(c);
                  break;
                }
              }
            }
          }
        }
      }
      return { target, data, intradayPrevClose };
    }),
  );

  // 4. Persist any successful updates inside a transaction
  let updatedDividendsCount = 0;
  runInTransaction(db, () => {
    const upsertQuoteStmt = db.prepare(`
      INSERT INTO market_quotes
        (symbol, name, price, previous_close, change_pct, currency, asset_type, source, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        name = excluded.name,
        price = excluded.price,
        previous_close = excluded.previous_close,
        change_pct = excluded.change_pct,
        currency = excluded.currency,
        asset_type = excluded.asset_type,
        source = excluded.source,
        fetched_at = excluded.fetched_at
    `);

    if (Number.isFinite(fxVal) && fxVal > 0) {
      const prevFxRow = normalizeRow<{ price: number }>(
        db.prepare(`SELECT price FROM market_quotes WHERE symbol = 'FXUSDCAD'`).get() as
          | Record<string, unknown>
          | undefined,
      );
      const prevClose = prevFxRow && Number(prevFxRow.price) > 0 ? Number(prevFxRow.price) : fxVal;
      const fxRounded = round4(fxVal);
      const changePct = prevClose > 0 ? round2(((fxRounded - prevClose) / prevClose) * 100) : 0;
      upsertQuoteStmt.run(
        'FXUSDCAD',
        'USD/CAD Exchange Rate',
        fxRounded,
        prevClose,
        changePct,
        'CAD',
        'fx',
        'bank_of_canada',
        now,
      );
    }

    const upsertBenchStmt = db.prepare(`
      INSERT INTO benchmark_history (symbol, date, close)
      VALUES (?, ?, ?)
      ON CONFLICT(symbol, date) DO UPDATE SET close = excluded.close
    `);

    const updateHoldingDivStmt = db.prepare(`
      UPDATE holdings
      SET annual_dividend_per_share = ?, updated_at = ?
      WHERE workspace = ?
        AND UPPER(symbol) = UPPER(?)
        AND (annual_dividend_per_share = 0 OR source != 'manual')
    `);

    for (const settled of yahooResults) {
      if (settled.status !== 'fulfilled') continue;
      const { target, data, intradayPrevClose } = settled.value;
      const chartResult = data?.chart?.result?.[0];
      if (!chartResult) continue;

      const meta = chartResult.meta ?? {};
      const timestamps = chartResult.timestamp ?? [];
      const closes = chartResult.indicators?.quote?.[0]?.close ?? [];

      const validCloses: Array<{ date: string; close: number }> = [];
      for (let i = 0; i < Math.min(timestamps.length, closes.length); i += 1) {
        const ts = timestamps[i];
        const c = closes[i];
        if (typeof ts === 'number' && typeof c === 'number' && Number.isFinite(c) && c > 0) {
          const date = toExchangeDate(ts, meta.gmtoffset);
          validCloses.push({ date, close: round2(c) });
        }
      }

      const rawPrice =
        typeof meta.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
          ? meta.regularMarketPrice
          : validCloses.length > 0
            ? validCloses[validCloses.length - 1].close
            : NaN;

      if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;

      const price = round2(rawPrice);
      const marketDate =
        typeof meta.regularMarketTime === 'number' && Number.isFinite(meta.regularMarketTime)
          ? toExchangeDate(meta.regularMarketTime, meta.gmtoffset)
          : null;

      // On range=1y Yahoo chart responses, regularMarketPreviousClose / previousClose are often
      // omitted, and validCloses may NOT include today's intraday bar yet — so blindly taking
      // validCloses[length - 2] yields the close from TWO sessions ago (yesterday + today gains).
      // Pick the latest daily bar strictly BEFORE marketDate when available.
      let priorSessionClose: number | null = null;
      if (marketDate && validCloses.length > 0) {
        for (let i = validCloses.length - 1; i >= 0; i -= 1) {
          if (validCloses[i].date < marketDate) {
            priorSessionClose = validCloses[i].close;
            break;
          }
        }
      }

      const fallbackPrev =
        intradayPrevClose !== null
          ? intradayPrevClose
          : priorSessionClose !== null
            ? priorSessionClose
            : validCloses.length >= 2
              ? validCloses[validCloses.length - 2].close
              : price;
      // Note: On range=1y charts, Yahoo's meta.chartPreviousClose is the close from 1 year ago,
      // NOT yesterday's close. Prefer regularMarketPreviousClose / previousClose / prior daily bar.
      const rawPrev =
        typeof meta.regularMarketPreviousClose === 'number' && meta.regularMarketPreviousClose > 0
          ? meta.regularMarketPreviousClose
          : typeof meta.previousClose === 'number' && meta.previousClose > 0
            ? meta.previousClose
            : fallbackPrev;
      const previousClose = round2(rawPrev);
      const changePct = previousClose > 0 ? round2(((price - previousClose) / previousClose) * 100) : 0;

      const resolvedCurrency: Currency =
        meta.currency?.toUpperCase() === 'USD'
          ? 'USD'
          : meta.currency?.toUpperCase() === 'CAD'
            ? 'CAD'
            : target.currency;
      const resolvedName = meta.shortName || meta.longName || target.name;

      upsertQuoteStmt.run(
        target.symbol,
        resolvedName,
        price,
        previousClose,
        changePct,
        resolvedCurrency,
        target.assetType,
        'yahoo',
        now,
      );

      if ((target.symbol === '^GSPC' || target.symbol === '^GSPTSE') && validCloses.length > 0) {
        for (const pt of validCloses) {
          upsertBenchStmt.run(target.symbol, pt.date, pt.close);
        }
      } else if (!target.symbol.startsWith('^') && target.assetType !== 'fx') {
        const trailingDiv = computeTrailingAnnualDividendPerShare(chartResult.events?.dividends);
        if (trailingDiv > 0) {
          const divResult = updateHoldingDivStmt.run(trailingDiv, now, workspace, target.symbol);
          updatedDividendsCount += Number(divResult.changes);
        }
      }
    }
  });

  // 5. Return cached/updated quotes for FXUSDCAD + targets
  const querySymbols = ['FXUSDCAD', ...symbolTargets.map((t) => t.symbol)];
  const placeholders = querySymbols.map(() => '?').join(', ');
  const quoteRows = normalizeRows<MarketQuoteRow>(
    db
      .prepare(`SELECT * FROM market_quotes WHERE symbol IN (${placeholders}) ORDER BY symbol ASC`)
      .all(...querySymbols) as Record<string, unknown>[],
  );

  return {
    updatedQuotes: quoteRows.map(mapQuoteRow),
    fxRate: getEffectiveFxRate(db).rate,
    refreshedAt: now,
    updatedDividendsCount,
  };
}
