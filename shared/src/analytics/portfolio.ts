import type {
  Account,
  AccountSubtype,
  BenchmarkPoint,
  Currency,
  EnrichedHolding,
  Holding,
  HoldingAssetClass,
  InvestmentActivity,
  MarketQuote,
  PortfolioSnapshot,
  TimeRange,
} from '../types/finance';
import type {
  AllocationSlice,
  PortfolioPerformancePoint,
  RebalanceCalculateResponse,
  RebalanceTradeSuggestion,
} from '../types/api';

const DEFAULT_FX_RATE = 1.385;

const ACCOUNT_SUBTYPE_LABELS: Record<AccountSubtype, string> = {
  chequing: 'Chequing',
  savings: 'Savings',
  credit_card: 'Credit Card',
  tfsa: 'TFSA',
  rrsp: 'RRSP',
  fhsa: 'FHSA',
  non_reg: 'Non-Registered',
  resp: 'RESP',
  mortgage: 'Mortgage',
  loan: 'Loan',
  loc: 'Line of Credit',
  property: 'Property',
  other: 'Other',
};

const ASSET_CLASS_LABELS: Record<HoldingAssetClass, string> = {
  equity: 'Equities',
  fixed_income: 'Fixed Income',
  cash_equiv: 'Cash & Equivalents',
  reit: 'REITs',
  crypto: 'Crypto',
  other: 'Other',
};

export interface PortfolioAllocations {
  byAccountType: AllocationSlice[];
  byAssetClass: AllocationSlice[];
  byCurrency: AllocationSlice[];
  bySector: AllocationSlice[];
}

export interface DividendSummary {
  ytdDividendsCad: number;
  trailing12mDividendsCad: number;
  estimatedAnnualDividendCad: number;
  portfolioYieldPct: number;
  monthlyDividends: Array<{ month: string; amountCad: number }>;
}

function round2(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function round4(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeFxRate(fxRate: number): number {
  return Number.isFinite(fxRate) && fxRate > 0 ? fxRate : DEFAULT_FX_RATE;
}

export function toCad(amount: number, currency: Currency, fxRate: number): number {
  if (!Number.isFinite(amount)) {
    return 0;
  }
  const value = currency === 'USD' ? amount * safeFxRate(fxRate) : amount;
  return Object.is(value, -0) ? 0 : value;
}

function findQuote(
  quotesBySymbol: Record<string, MarketQuote>,
  symbol: string,
): MarketQuote | undefined {
  return quotesBySymbol[symbol] ?? quotesBySymbol[symbol.toUpperCase()];
}

export function enrichHoldings(
  holdings: Holding[],
  quotesBySymbol: Record<string, MarketQuote>,
  accountsById: Record<string, Account>,
  fxRate: number,
): EnrichedHolding[] {
  const rate = safeFxRate(fxRate);

  const preliminary = holdings.map((h) => {
    const quote = findQuote(quotesBySymbol, h.symbol);
    const currentPrice =
      quote && Number.isFinite(quote.price) && quote.price >= 0 ? quote.price : h.avgCost;
    const hasPreviousClose =
      Boolean(quote) && Number.isFinite(quote!.previousClose) && quote!.previousClose > 0;
    const previousClose = hasPreviousClose ? quote!.previousClose : currentPrice;

    const dayChangePct = hasPreviousClose
      ? round4(((currentPrice - previousClose) / previousClose) * 100)
      : quote && Number.isFinite(quote.changePct)
        ? round4(quote.changePct)
        : 0;

    const rawMarketValue = h.quantity * currentPrice;
    const rawCostBasis = h.quantity * h.avgCost;

    const marketValue = round2(rawMarketValue);
    const marketValueCad = round2(toCad(rawMarketValue, h.currency, rate));
    const costBasis = round2(rawCostBasis);
    const costBasisCad = round2(toCad(rawCostBasis, h.currency, rate));

    const unrealizedGain = round2(marketValue - costBasis);
    const unrealizedGainCad = round2(marketValueCad - costBasisCad);
    const unrealizedGainPct =
      rawCostBasis > 0 ? round4(((rawMarketValue - rawCostBasis) / rawCostBasis) * 100) : 0;

    const estimatedAnnualDividendCad = round2(
      toCad(h.quantity * Math.max(0, h.annualDividendPerShare), h.currency, rate),
    );

    const account = accountsById[h.accountId];
    const accountName = account?.name ?? 'Unknown Account';
    const accountSubtype: AccountSubtype = account?.subtype ?? 'other';

    return {
      holding: h,
      currentPrice,
      previousClose,
      dayChangePct,
      marketValue,
      marketValueCad,
      costBasis,
      costBasisCad,
      unrealizedGain,
      unrealizedGainCad,
      unrealizedGainPct,
      estimatedAnnualDividendCad,
      accountName,
      accountSubtype,
    };
  });

  const totalMarketValueCad = preliminary.reduce((sum, item) => sum + item.marketValueCad, 0);

  return preliminary.map((item) => {
    const actualWeight =
      totalMarketValueCad > 0 ? round4((item.marketValueCad / totalMarketValueCad) * 100) : 0;
    const weightDrift = round4(actualWeight - item.holding.targetWeight);

    return {
      ...item.holding,
      currentPrice: item.currentPrice,
      previousClose: item.previousClose,
      dayChangePct: item.dayChangePct,
      marketValue: item.marketValue,
      marketValueCad: item.marketValueCad,
      costBasis: item.costBasis,
      costBasisCad: item.costBasisCad,
      unrealizedGain: item.unrealizedGain,
      unrealizedGainCad: item.unrealizedGainCad,
      unrealizedGainPct: item.unrealizedGainPct,
      actualWeight,
      weightDrift,
      estimatedAnnualDividendCad: item.estimatedAnnualDividendCad,
      accountName: item.accountName,
      accountSubtype: item.accountSubtype,
    };
  });
}

function buildSlices(buckets: Map<string, { label: string; valueCad: number }>): AllocationSlice[] {
  const entries = Array.from(buckets.entries())
    .map(([key, val]) => ({
      key,
      label: val.label,
      valueCad: round2(val.valueCad),
    }))
    .filter((entry) => entry.valueCad > 0);

  const total = entries.reduce((sum, entry) => sum + entry.valueCad, 0);
  if (total <= 0) {
    return [];
  }

  return entries
    .map((entry) => ({
      ...entry,
      pct: round4((entry.valueCad / total) * 100),
    }))
    .sort((a, b) => b.valueCad - a.valueCad || a.label.localeCompare(b.label));
}

function addToBucket(
  map: Map<string, { label: string; valueCad: number }>,
  key: string,
  label: string,
  valueCad: number,
): void {
  if (!Number.isFinite(valueCad) || valueCad <= 0) {
    return;
  }
  const existing = map.get(key);
  if (existing) {
    existing.valueCad += valueCad;
  } else {
    map.set(key, { label, valueCad });
  }
}

export function getDetailedAssetSlice(h: EnrichedHolding): { key: string; label: string } {
  if (h.assetClass === 'cash_equiv') {
    return { key: 'cash_etf', label: 'Money Market / Cash ETFs' };
  }
  if (h.assetClass === 'fixed_income') {
    return { key: 'fixed_income', label: 'Fixed Income / Bonds' };
  }
  if (h.assetClass === 'reit') {
    return { key: 'reit', label: 'REITs & Real Estate' };
  }
  if (h.assetClass === 'crypto') {
    return { key: 'crypto', label: 'Cryptocurrency' };
  }
  if (h.assetClass === 'other') {
    return { key: 'other', label: 'Other' };
  }

  const hay = `${h.sector} ${h.name}`.toUpperCase();
  const isEtf =
    /\b(ETF|INDEX|ISHARES|VANGUARD|BMO|HORIZONS|GLOBAL X|PURPOSE|BALANCED|ALL-EQUITY|DIVIDEND)\b/.test(
      hay,
    );

  if (isEtf) {
    if (h.geography === 'US') {
      return { key: 'equity_us_etf', label: 'US Equity ETFs' };
    }
    if (h.geography === 'Global' || h.geography === 'International') {
      return { key: 'equity_global_etf', label: 'Global / Intl ETFs' };
    }
    return { key: 'equity_ca_etf', label: 'Canadian Equity ETFs' };
  }

  if (h.geography === 'US') {
    return { key: 'equity_us_stock', label: 'US Stocks' };
  }
  if (h.geography === 'Global' || h.geography === 'International') {
    return { key: 'equity_intl_stock', label: 'Global / Intl Stocks' };
  }
  return { key: 'equity_ca_stock', label: 'Canadian Stocks' };
}

export function computeAllocations(
  holdings: EnrichedHolding[],
  accounts: Account[],
  fxRate: number,
): PortfolioAllocations {
  const rate = safeFxRate(fxRate);

  const byAccountTypeMap = new Map<string, { label: string; valueCad: number }>();
  const byAssetClassMap = new Map<string, { label: string; valueCad: number }>();
  const byCurrencyMap = new Map<string, { label: string; valueCad: number }>();
  const bySectorMap = new Map<string, { label: string; valueCad: number }>();

  for (const h of holdings) {
    const valCad = Math.max(0, h.marketValueCad);
    if (valCad <= 0) {
      continue;
    }

    const acctLabel = ACCOUNT_SUBTYPE_LABELS[h.accountSubtype] ?? h.accountSubtype;
    addToBucket(byAccountTypeMap, h.accountSubtype, acctLabel, valCad);

    const detailedAsset = getDetailedAssetSlice(h);
    addToBucket(byAssetClassMap, detailedAsset.key, detailedAsset.label, valCad);

    addToBucket(byCurrencyMap, h.currency, h.currency, valCad);

    const sector = h.sector.trim() || 'Other';
    addToBucket(bySectorMap, sector, sector, valCad);
  }

  // Include uninvested cash in investment accounts
  for (const acct of accounts) {
    if (acct.accountClass !== 'investment' || acct.isHidden || acct.balance <= 0) {
      continue;
    }
    const cashCad = toCad(acct.balance, acct.currency, rate);
    if (cashCad <= 0) {
      continue;
    }

    const acctLabel = ACCOUNT_SUBTYPE_LABELS[acct.subtype] ?? acct.subtype;
    addToBucket(byAccountTypeMap, acct.subtype, acctLabel, cashCad);
    addToBucket(byAssetClassMap, 'cash_equiv', 'Uninvested Cash', cashCad);
    addToBucket(byCurrencyMap, acct.currency, acct.currency, cashCad);
    addToBucket(bySectorMap, 'Cash', 'Uninvested Cash', cashCad);
  }

  return {
    byAccountType: buildSlices(byAccountTypeMap),
    byAssetClass: buildSlices(byAssetClassMap),
    byCurrency: buildSlices(byCurrencyMap),
    bySector: buildSlices(bySectorMap),
  };
}

function subtractMonthsIso(isoDate: string, months: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr); // 1..12
  const day = Number(dStr);

  const totalMonths = year * 12 + (month - 1) - months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthZero = ((totalMonths % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDayInTargetMonth);

  const mm = String(targetMonthZero + 1).padStart(2, '0');
  const dd = String(targetDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

function subtractDaysIso(isoDate: string, days: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) - days));
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getRangeStartDate(latestDate: string, range: TimeRange): string | null {
  switch (range) {
    case '1D':
      return subtractDaysIso(latestDate, 1);
    case '1W':
      return subtractDaysIso(latestDate, 7);
    case '1M':
      return subtractMonthsIso(latestDate, 1);
    case '3M':
      return subtractMonthsIso(latestDate, 3);
    case '6M':
      return subtractMonthsIso(latestDate, 6);
    case 'YTD':
      return `${latestDate.slice(0, 4)}-01-01`;
    case '1Y':
      return subtractMonthsIso(latestDate, 12);
    case 'ALL':
      return null;
  }
}

export function computePerformanceSeries(
  snapshots: PortfolioSnapshot[],
  sp500History: BenchmarkPoint[],
  tsxHistory: BenchmarkPoint[],
  range: TimeRange,
  customRange?: { from?: string; to?: string },
): PortfolioPerformancePoint[] {
  if (snapshots.length === 0) {
    return [];
  }

  const sortedSnapshots = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const hasCustomRange = Boolean(customRange?.from || customRange?.to);

  let filtered: PortfolioSnapshot[];
  if (hasCustomRange) {
    const from = customRange?.from || null;
    const to = customRange?.to || null;
    filtered = sortedSnapshots.filter(
      (s) => (from === null || s.date >= from) && (to === null || s.date <= to),
    );
  } else {
    const latestDate = sortedSnapshots[sortedSnapshots.length - 1].date;
    const startDate = getRangeStartDate(latestDate, range);
    filtered =
      startDate === null
        ? sortedSnapshots
        : sortedSnapshots.filter((s) => s.date >= startDate);
  }

  if (filtered.length === 0) {
    return [];
  }

  const sortedSp = [...sp500History]
    .filter((p) => Number.isFinite(p.close) && p.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const sortedTsx = [...tsxHistory]
    .filter((p) => Number.isFinite(p.close) && p.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  let portfolioBase: number | null =
    filtered[0].totalValueCad > 0 ? filtered[0].totalValueCad : null;

  let spIdx = -1;
  let tsxIdx = -1;
  let spBase: number | null = null;
  let tsxBase: number | null = null;

  return filtered.map((snap) => {
    while (spIdx + 1 < sortedSp.length && sortedSp[spIdx + 1].date <= snap.date) {
      spIdx += 1;
    }
    while (tsxIdx + 1 < sortedTsx.length && sortedTsx[tsxIdx + 1].date <= snap.date) {
      tsxIdx += 1;
    }

    const spClose = spIdx >= 0 ? sortedSp[spIdx].close : null;
    if (spClose !== null && spBase === null) {
      spBase = spClose;
    }

    const tsxClose = tsxIdx >= 0 ? sortedTsx[tsxIdx].close : null;
    if (tsxClose !== null && tsxBase === null) {
      tsxBase = tsxClose;
    }

    if (portfolioBase === null && snap.totalValueCad > 0) {
      portfolioBase = snap.totalValueCad;
    }

    const portfolioReturnPct =
      portfolioBase !== null && portfolioBase > 0
        ? round4(((snap.totalValueCad - portfolioBase) / portfolioBase) * 100)
        : 0;

    const sp500ReturnPct =
      spClose !== null && spBase !== null && spBase > 0
        ? round4(((spClose - spBase) / spBase) * 100)
        : null;

    const tsxReturnPct =
      tsxClose !== null && tsxBase !== null && tsxBase > 0
        ? round4(((tsxClose - tsxBase) / tsxBase) * 100)
        : null;

    return {
      date: snap.date,
      portfolioValueCad: round2(snap.totalValueCad),
      contributionsCad: round2(snap.contributionsCad),
      portfolioReturnPct,
      sp500ReturnPct,
      tsxReturnPct,
    };
  });
}

export function computeRebalancePlan(
  holdings: EnrichedHolding[],
  quotesBySymbol: Record<string, MarketQuote>,
  contributionCad: number,
  allowSells: boolean,
  fxRate: number,
  overrideTargets?: Record<string, number>,
): RebalanceCalculateResponse {
  const rate = safeFxRate(fxRate);
  const safeContribution = Number.isFinite(contributionCad) ? Math.max(0, contributionCad) : 0;

  // Aggregate by symbol so multi-account positions in the same ticker combine cleanly
  interface SymbolBucket {
    symbol: string;
    name: string;
    currency: Currency;
    currentValueCad: number;
    rawTargetWeight: number;
    currentPrice: number;
    accountIds: Set<string>;
    accountNames: Set<string>;
    holdingIds: string[];
  }

  const symbolMap = new Map<string, SymbolBucket>();
  for (const h of holdings) {
    const upperSymbol = h.symbol.toUpperCase();
    const bucketKey = `${upperSymbol}::${h.currency}`;
    const quote = findQuote(quotesBySymbol, h.symbol);
    const price =
      quote && Number.isFinite(quote.price) && quote.price > 0
        ? quote.price
        : h.currentPrice > 0
          ? h.currentPrice
          : h.avgCost;

    const existing = symbolMap.get(bucketKey);
    if (existing) {
      existing.currentValueCad += h.marketValueCad;
      existing.rawTargetWeight += h.targetWeight;
      existing.accountIds.add(h.accountId);
      if (h.accountName) existing.accountNames.add(h.accountName);
      if (!existing.holdingIds.includes(h.id)) existing.holdingIds.push(h.id);
    } else {
      symbolMap.set(bucketKey, {
        symbol: h.symbol,
        name: h.name,
        currency: h.currency,
        currentValueCad: h.marketValueCad,
        rawTargetWeight: h.targetWeight,
        currentPrice: price,
        accountIds: new Set([h.accountId]),
        accountNames: new Set(h.accountName ? [h.accountName] : []),
        holdingIds: [h.id],
      });
    }
  }

  const normalizedOverrides = new Map<string, number>();
  if (overrideTargets) {
    for (const [key, value] of Object.entries(overrideTargets)) {
      normalizedOverrides.set(key.toUpperCase(), value);
    }
  }

  const buckets = Array.from(symbolMap.values()).map((b) => {
    const override = normalizedOverrides.get(b.symbol.toUpperCase());
    const rawTarget =
      override !== undefined && Number.isFinite(override) ? Math.max(0, override) : Math.max(0, b.rawTargetWeight);
    return {
      ...b,
      rawTarget,
    };
  });

  const rawTargetSum = buckets.reduce((sum, b) => sum + b.rawTarget, 0);
  const shouldNormalize = rawTargetSum > 0 && Math.abs(rawTargetSum - 100) > 1e-6;

  const currentTotalCad = buckets.reduce((sum, b) => sum + b.currentValueCad, 0);
  const totalAfter = round2(currentTotalCad + safeContribution);

  const normalizedBuckets = buckets.map((b) => {
    const targetWeightPct =
      rawTargetSum > 0
        ? shouldNormalize
          ? round4((b.rawTarget / rawTargetSum) * 100)
          : round4(b.rawTarget)
        : 0;
    const currentWeightPct =
      currentTotalCad > 0 ? round4((b.currentValueCad / currentTotalCad) * 100) : 0;
    const driftPct = round4(currentWeightPct - targetWeightPct);
    const targetValueAfterCad = totalAfter * (targetWeightPct / 100);
    const rawDeltaCad = rawTargetSum > 0 ? targetValueAfterCad - b.currentValueCad : 0;

    return {
      ...b,
      targetWeightPct,
      currentWeightPct,
      driftPct,
      rawDeltaCad,
    };
  });

  const totalPositiveGap = normalizedBuckets.reduce(
    (sum, b) => sum + Math.max(0, b.rawDeltaCad),
    0,
  );

  const suggestions: RebalanceTradeSuggestion[] = normalizedBuckets.map((b) => {
    let signedTradeCad = 0;

    if (rawTargetSum > 0) {
      if (allowSells) {
        signedTradeCad = b.rawDeltaCad;
      } else if (safeContribution > 0 && totalPositiveGap > 0) {
        const gap = Math.max(0, b.rawDeltaCad);
        signedTradeCad = safeContribution * (gap / totalPositiveGap);
      }
    }

    const roundedAmount = round2(Math.abs(signedTradeCad));
    let action: 'buy' | 'sell' | 'hold' = 'hold';
    if (roundedAmount >= 0.01) {
      action = signedTradeCad >= 0 ? 'buy' : 'sell';
    }

    const finalAmountCad = action === 'hold' ? 0 : roundedAmount;
    const nativeAmount = b.currency === 'USD' ? finalAmountCad / rate : finalAmountCad;
    const estimatedShares =
      action === 'hold' || b.currentPrice <= 0 ? 0 : round4(nativeAmount / b.currentPrice);

    return {
      symbol: b.symbol,
      name: b.name,
      currency: b.currency,
      currentValueCad: round2(b.currentValueCad),
      currentWeightPct: b.currentWeightPct,
      targetWeightPct: b.targetWeightPct,
      driftPct: b.driftPct,
      action,
      amountCad: finalAmountCad,
      estimatedShares,
      currentPrice: round2(b.currentPrice),
      accountIds: Array.from(b.accountIds),
      accountNames: Array.from(b.accountNames),
      holdingIds: b.holdingIds,
    };
  });

  return {
    totalPortfolioAfterContributionCad: totalAfter,
    contributionCad: round2(safeContribution),
    fxRate: rate,
    suggestions,
  };
}

export function computeDividendSummary(
  activities: InvestmentActivity[],
  enrichedHoldings: EnrichedHolding[],
  fxRate: number,
  asOfDate?: string,
): DividendSummary {
  const rate = safeFxRate(fxRate);
  const dividendActivities = activities.filter((a) => a.type === 'dividend');

  const refDate =
    asOfDate ??
    (activities.length > 0
      ? activities.reduce((max, a) => (a.date > max ? a.date : max), activities[0].date)
      : new Date().toISOString().slice(0, 10));

  const currentYearPrefix = `${refDate.slice(0, 4)}-`;
  const trailingStart = subtractMonthsIso(refDate, 12);

  let ytdSum = 0;
  let trailing12mSum = 0;
  const monthlyMap = new Map<string, number>();

  for (const act of dividendActivities) {
    const amountCad = toCad(act.amount, act.currency, rate);
    if (act.date <= refDate) {
      if (act.date.startsWith(currentYearPrefix)) {
        ytdSum += amountCad;
      }
      if (act.date > trailingStart) {
        trailing12mSum += amountCad;
      }

      const monthKey = act.date.slice(0, 7);
      monthlyMap.set(monthKey, (monthlyMap.get(monthKey) ?? 0) + amountCad);
    }
  }

  const monthlyDividends = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, amountCad]) => ({
      month,
      amountCad: round2(amountCad),
    }));

  const estimatedAnnualDividendCad = round2(
    enrichedHoldings.reduce((sum, h) => sum + h.estimatedAnnualDividendCad, 0),
  );
  const totalHoldingsValueCad = enrichedHoldings.reduce((sum, h) => sum + h.marketValueCad, 0);
  const portfolioYieldPct =
    totalHoldingsValueCad > 0
      ? round4((estimatedAnnualDividendCad / totalHoldingsValueCad) * 100)
      : 0;

  return {
    ytdDividendsCad: round2(ytdSum),
    trailing12mDividendsCad: round2(trailing12mSum),
    estimatedAnnualDividendCad,
    portfolioYieldPct,
    monthlyDividends,
  };
}

export interface YahooDividendEvent {
  amount?: number;
  date?: number;
}

export function computeTrailingAnnualDividendPerShare(
  dividends: Record<string, YahooDividendEvent> | undefined | null,
  nowEpochSec: number = Math.floor(Date.now() / 1000),
): number {
  if (!dividends || typeof dividends !== 'object') return 0;
  const cutoffSec = nowEpochSec - 365 * 24 * 60 * 60;
  let total = 0;
  for (const event of Object.values(dividends)) {
    if (!event || typeof event.amount !== 'number' || !Number.isFinite(event.amount) || event.amount <= 0) {
      continue;
    }
    const ts = typeof event.date === 'number' && Number.isFinite(event.date) ? event.date : null;
    if (ts !== null && ts < cutoffSec) {
      continue;
    }
    if (ts !== null && ts > nowEpochSec + 7 * 24 * 60 * 60) {
      continue;
    }
    total += event.amount;
  }
  return round4(total);
}

export interface PortfolioPerformer {
  symbol: string;
  name: string;
  unrealizedGainPct: number;
  unrealizedGainCad: number;
}

export interface PortfolioInsights {
  portfolioReturnPct: number;
  sp500ReturnPct: number | null;
  tsxReturnPct: number | null;
  alphaVsSp500Pct: number | null;
  alphaVsTsxPct: number | null;
  maxDrawdownPct: number;
  usdExposurePct: number;
  bestPerformer: PortfolioPerformer | null;
  worstPerformer: PortfolioPerformer | null;
}

export function computePortfolioInsights(
  performanceSeries: PortfolioPerformancePoint[],
  holdings: EnrichedHolding[],
  totalCashUsdCad: number,
  totalPortfolioCad: number,
): PortfolioInsights {
  const latest = performanceSeries.length > 0 ? performanceSeries[performanceSeries.length - 1] : null;
  const portfolioReturnPct = latest ? round2(latest.portfolioReturnPct) : 0;
  const sp500ReturnPct =
    latest && latest.sp500ReturnPct !== null ? round2(latest.sp500ReturnPct) : null;
  const tsxReturnPct =
    latest && latest.tsxReturnPct !== null ? round2(latest.tsxReturnPct) : null;

  const alphaVsSp500Pct =
    sp500ReturnPct !== null ? round2(portfolioReturnPct - sp500ReturnPct) : null;
  const alphaVsTsxPct =
    tsxReturnPct !== null ? round2(portfolioReturnPct - tsxReturnPct) : null;

  // Max peak-to-trough drawdown across the visible performance series
  let peakValue = 0;
  let maxDrawdownPct = 0;
  for (const pt of performanceSeries) {
    if (!Number.isFinite(pt.portfolioValueCad) || pt.portfolioValueCad <= 0) continue;
    if (pt.portfolioValueCad > peakValue) {
      peakValue = pt.portfolioValueCad;
    } else if (peakValue > 0) {
      const dd = ((pt.portfolioValueCad - peakValue) / peakValue) * 100;
      if (dd < maxDrawdownPct) {
        maxDrawdownPct = dd;
      }
    }
  }

  const safeTotal = Number.isFinite(totalPortfolioCad) && totalPortfolioCad > 0 ? totalPortfolioCad : 0;
  const usdHoldingsCad = holdings
    .filter((h) => h.currency === 'USD')
    .reduce((sum, h) => sum + h.marketValueCad, 0);
  const usdExposureCad = usdHoldingsCad + (Number.isFinite(totalCashUsdCad) ? Math.max(0, totalCashUsdCad) : 0);
  const usdExposurePct = safeTotal > 0 ? round2((usdExposureCad / safeTotal) * 100) : 0;

  // Aggregate unrealized gain % by symbol for multi-account holdings
  const bySymbol = new Map<
    string,
    { symbol: string; name: string; costBasisCad: number; gainCad: number }
  >();
  for (const h of holdings) {
    const key = h.symbol.toUpperCase();
    const existing = bySymbol.get(key);
    if (existing) {
      existing.costBasisCad += h.costBasisCad;
      existing.gainCad += h.unrealizedGainCad;
    } else {
      bySymbol.set(key, {
        symbol: h.symbol,
        name: h.name,
        costBasisCad: h.costBasisCad,
        gainCad: h.unrealizedGainCad,
      });
    }
  }

  const performers: PortfolioPerformer[] = Array.from(bySymbol.values())
    .filter((p) => p.costBasisCad > 0)
    .map((p) => ({
      symbol: p.symbol,
      name: p.name,
      unrealizedGainCad: round2(p.gainCad),
      unrealizedGainPct: round2((p.gainCad / p.costBasisCad) * 100),
    }))
    .sort((a, b) => b.unrealizedGainPct - a.unrealizedGainPct);

  const bestPerformer = performers.length > 0 ? performers[0] : null;
  const worstPerformer =
    performers.length > 1
      ? performers[performers.length - 1]
      : performers.length === 1
        ? null
        : null;

  return {
    portfolioReturnPct,
    sp500ReturnPct,
    tsxReturnPct,
    alphaVsSp500Pct,
    alphaVsTsxPct,
    maxDrawdownPct: round2(maxDrawdownPct),
    usdExposurePct,
    bestPerformer,
    worstPerformer,
  };
}

