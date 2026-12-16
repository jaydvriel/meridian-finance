import type {
  CanadianTaxSummaryResponse,
  TaxAcbPosition,
  TaxIncomeEntry,
  TaxRealizedGainEntry,
} from '../types/api.js';
import type { Account, InvestmentActivity } from '../types/finance.js';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export function computeCanadianTaxSummary(
  accounts: Account[],
  activities: InvestmentActivity[],
  fxRate: number,
  taxYear: number,
): CanadianTaxSummaryResponse {
  const effectiveFx = Number.isFinite(fxRate) && fxRate > 0 ? fxRate : 1;
  const accountsById = new Map<string, Account>();
  const nonRegAccountIds = new Set<string>();

  for (const acc of accounts) {
    accountsById.set(acc.id, acc);
    if (acc.accountClass === 'investment' && acc.subtype === 'non_reg') {
      nonRegAccountIds.add(acc.id);
    }
  }

  // Collect available years from activities + requested taxYear + current year
  const yearsSet = new Set<number>([taxYear, new Date().getUTCFullYear()]);
  for (const act of activities) {
    const yr = Number(act.date.slice(0, 4));
    if (Number.isInteger(yr) && yr >= 1990 && yr <= 2100) {
      yearsSet.add(yr);
    }
  }
  const availableYears = Array.from(yearsSet).sort((a, b) => b - a);

  // Sort chronologically; buys before sells on the same day to match CRA ordering
  const typeOrder: Record<InvestmentActivity['type'], number> = {
    buy: 0,
    split: 1,
    sell: 2,
    dividend: 3,
    interest: 4,
    deposit: 5,
    withdrawal: 6,
    fee: 7,
  };
  const sorted = [...activities].sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    const t = (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9);
    if (t !== 0) return t;
    return a.id.localeCompare(b.id);
  });

  // Track weighted-average ACB per symbol across taxable (non_reg) accounts
  interface AcbBucket {
    symbol: string;
    shares: number;
    totalCostCad: number;
    accountNames: Set<string>;
    accountIds: Set<string>;
  }
  const acbMap = new Map<string, AcbBucket>();
  const realizedGains: TaxRealizedGainEntry[] = [];

  const incomeMap = new Map<
    string,
    {
      symbol: string;
      incomeType: 'dividend' | 'interest';
      totalCad: number;
      totalOriginal: number;
      currency: 'CAD' | 'USD';
      count: number;
      accountIds: Set<string>;
    }
  >();

  let totalProceedsCad = 0;
  let totalAdjustedCostBaseCad = 0;
  let taxableDividendsCad = 0;
  let taxableInterestCad = 0;
  let foreignUsdDividendsCad = 0;
  let registeredIncomeExcludedCad = 0;

  for (const act of sorted) {
    const actYear = Number(act.date.slice(0, 4));
    const acc = accountsById.get(act.accountId);
    const isNonReg = nonRegAccountIds.has(act.accountId);
    const fxMult = act.currency === 'USD' ? effectiveFx : 1;
    const feesCad = Math.max(0, Number(act.fees) || 0) * fxMult;
    const rawSymbol = (act.symbol ?? '').trim().toUpperCase();

    if (!isNonReg) {
      // Track sheltered dividend/interest income solely as informational context
      if (actYear === taxYear && (act.type === 'dividend' || act.type === 'interest')) {
        registeredIncomeExcludedCad += Math.abs(Number(act.amount) || 0) * fxMult;
      }
      continue;
    }

    if (act.type === 'buy' && rawSymbol) {
      const qty = Math.max(0, Number(act.quantity) || 0);
      if (qty <= 0) continue;
      const grossCad =
        act.price !== null && act.price > 0
          ? qty * act.price * fxMult
          : Math.abs(Number(act.amount) || 0) * fxMult;
      const totalBuyCostCad = grossCad + feesCad;

      const bucket = acbMap.get(rawSymbol) ?? {
        symbol: rawSymbol,
        shares: 0,
        totalCostCad: 0,
        accountNames: new Set<string>(),
        accountIds: new Set<string>(),
      };
      bucket.shares += qty;
      bucket.totalCostCad += totalBuyCostCad;
      if (acc?.name) bucket.accountNames.add(acc.name);
      bucket.accountIds.add(act.accountId);
      acbMap.set(rawSymbol, bucket);
    } else if (act.type === 'split' && rawSymbol) {
      const qty = Number(act.quantity) || 0;
      const bucket = acbMap.get(rawSymbol);
      if (bucket && qty > 0) {
        bucket.shares += qty;
        bucket.accountIds.add(act.accountId);
      }
    } else if (act.type === 'sell' && rawSymbol) {
      const qty = Math.max(0, Number(act.quantity) || 0);
      if (qty <= 0) continue;
      const bucket = acbMap.get(rawSymbol) ?? {
        symbol: rawSymbol,
        shares: 0,
        totalCostCad: 0,
        accountNames: new Set<string>(),
        accountIds: new Set<string>(),
      };
      const acbPerShareCad = bucket.shares > 0 ? bucket.totalCostCad / bucket.shares : 0;
      const costBasisCad = Math.min(qty, bucket.shares > 0 ? bucket.shares : qty) * acbPerShareCad;
      const grossProceedsCad =
        act.price !== null && act.price > 0
          ? qty * act.price * fxMult
          : Math.abs(Number(act.amount) || 0) * fxMult;
      const netProceedsCad = Math.max(0, grossProceedsCad - feesCad);

      bucket.shares = Math.max(0, bucket.shares - qty);
      bucket.totalCostCad = Math.max(0, bucket.totalCostCad - costBasisCad);
      if (acc?.name) bucket.accountNames.add(acc.name);
      bucket.accountIds.add(act.accountId);
      acbMap.set(rawSymbol, bucket);

      if (actYear === taxYear) {
        const gainOrLossCad = netProceedsCad - costBasisCad;
        totalProceedsCad += netProceedsCad;
        totalAdjustedCostBaseCad += costBasisCad;
        realizedGains.push({
          id: act.id,
          date: act.date,
          symbol: rawSymbol,
          accountId: act.accountId,
          accountName: acc?.name ?? 'Non-Registered',
          quantity: round4(qty),
          proceedsCad: round2(netProceedsCad),
          adjustedCostBaseCad: round2(costBasisCad),
          feesCad: round2(feesCad),
          gainOrLossCad: round2(gainOrLossCad),
          currency: act.currency,
        });
      }
    } else if (actYear === taxYear && (act.type === 'dividend' || act.type === 'interest')) {
      const origAmt = Math.abs(Number(act.amount) || 0);
      const amtCad = origAmt * fxMult;
      if (act.type === 'dividend') {
        taxableDividendsCad += amtCad;
        if (act.currency === 'USD') {
          foreignUsdDividendsCad += amtCad;
        }
      } else {
        taxableInterestCad += amtCad;
      }

      const keySymbol = rawSymbol || (act.type === 'interest' ? 'INTEREST' : 'OTHER');
      const mapKey = `${act.type}:${keySymbol}:${act.currency}`;
      const existing = incomeMap.get(mapKey) ?? {
        symbol: keySymbol,
        incomeType: act.type,
        totalCad: 0,
        totalOriginal: 0,
        currency: act.currency,
        count: 0,
        accountIds: new Set<string>(),
      };
      existing.totalCad += amtCad;
      existing.totalOriginal += origAmt;
      existing.count += 1;
      existing.accountIds.add(act.accountId);
      incomeMap.set(mapKey, existing);
    }
  }

  const acbPositions: TaxAcbPosition[] = Array.from(acbMap.values())
    .filter((b) => b.shares > 0.00005)
    .map((b) => ({
      symbol: b.symbol,
      shares: round4(b.shares),
      acbTotalCad: round2(b.totalCostCad),
      acbPerShareCad: round4(b.shares > 0 ? b.totalCostCad / b.shares : 0),
      accountNames: Array.from(b.accountNames).sort((a, bName) => a.localeCompare(bName)),
      accountIds: Array.from(b.accountIds).sort(),
    }))
    .sort((a, b) => b.acbTotalCad - a.acbTotalCad);

  const incomeEntries: TaxIncomeEntry[] = Array.from(incomeMap.values())
    .map((entry) => ({
      symbol: entry.symbol,
      incomeType: entry.incomeType,
      totalCad: round2(entry.totalCad),
      totalOriginal: round2(entry.totalOriginal),
      currency: entry.currency,
      isForeignUsd: entry.currency === 'USD',
      count: entry.count,
      accountIds: Array.from(entry.accountIds).sort(),
    }))
    .sort((a, b) => b.totalCad - a.totalCad);

  const inclusionRate = 0.5;
  const netCapitalGainCad = round2(totalProceedsCad - totalAdjustedCostBaseCad);
  const taxableCapitalGainCad = round2(Math.max(0, netCapitalGainCad) * inclusionRate);

  return {
    taxYear,
    availableYears,
    inclusionRate,
    fxRate: effectiveFx,
    nonRegisteredAccountCount: nonRegAccountIds.size,
    totalProceedsCad: round2(totalProceedsCad),
    totalAdjustedCostBaseCad: round2(totalAdjustedCostBaseCad),
    netCapitalGainCad,
    taxableCapitalGainCad,
    taxableDividendsCad: round2(taxableDividendsCad),
    taxableInterestCad: round2(taxableInterestCad),
    foreignUsdDividendsCad: round2(foreignUsdDividendsCad),
    registeredIncomeExcludedCad: round2(registeredIncomeExcludedCad),
    realizedGains: realizedGains.sort((a, b) => b.date.localeCompare(a.date)),
    incomeEntries,
    acbPositions,
  };
}
