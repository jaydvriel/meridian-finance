import type { DatabaseSync } from 'node:sqlite';
import type { AdvisorQuestionResponse, AdvisorRecommendation } from '@shared/types/api';
import type { PostRetirementConfig, ProvinceCode, Workspace } from '@shared/types/finance';
import {
  runPostRetirementSimulation,
  type PostRetirementInputs,
} from '@shared/simulation/postRetirement';
import { normalizeRow, normalizeRows } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/pinAuth.js';
import { fetchDailySnapshot, fetchYahooJson } from '../routes/stocks.js';
import { getEffectiveFxRate } from './marketDataService.js';

function fmt(n: number): string {
  return `$${Math.round(n).toLocaleString('en-CA')}`;
}

function computeAgeFromDob(dob: string | null | undefined, now = new Date()): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [yStr, mStr, dStr] = dob.split('-');
  const birthYear = Number(yStr);
  const birthMonth = Number(mStr);
  const birthDay = Number(dStr);
  if (!Number.isFinite(birthYear) || !Number.isFinite(birthMonth) || !Number.isFinite(birthDay)) {
    return null;
  }
  let age = now.getFullYear() - birthYear;
  if (now.getMonth() + 1 < birthMonth || (now.getMonth() + 1 === birthMonth && now.getDate() < birthDay)) {
    age -= 1;
  }
  return age >= 0 && age <= 120 ? age : null;
}

interface EtfKnowledgeEntry {
  objective: string;
  holdings: string;
  risk: string;
}

const ETF_KNOWLEDGE: Record<string, EtfKnowledgeEntry> = {
  QQQ: {
    objective: 'Tracks the Nasdaq-100 Index — the 100 largest non-financial companies on Nasdaq, tilted heavily toward mega-cap growth & innovation.',
    holdings: '~50%+ Technology (Apple, Microsoft, NVIDIA, Broadcom, Meta, Amazon, Alphabet); ~100 stocks total, top 10 make up ~50%.',
    risk: 'Higher volatility & drawdown risk (rate-sensitive, zero Financials/Energy/Utilities); 15% US dividend withholding tax in TFSA/Non-Reg (exempt in RRSP).',
  },
  VOO: {
    objective: 'Tracks the S&P 500 Index — broad core exposure to 500 leading US large-cap companies across all 11 sectors (0.03% MER).',
    holdings: '~500 US stocks (~31% Tech, ~13% Financials, ~12% Healthcare, ~10% Consumer); top 10 make up ~35% (much broader than QQQ).',
    risk: 'Moderate equity risk (broad US large-cap core). Still 100% USD-denominated; 15% US withholding tax in TFSA/Non-Reg (exempt in RRSP).',
  },
  'VFV.TO': {
    objective: 'CAD-listed unhedged S&P 500 ETF (holds VOO in CAD on TSX) — avoids USD conversion fees in CAD accounts.',
    holdings: 'Same 500 US large-cap companies as VOO (~31% Tech, ~13% Financials, ~12% Healthcare).',
    risk: 'Moderate US equity risk + USD/CAD currency movement; 15% US withholding tax applies inside TFSA, RRSP, and Non-Reg.',
  },
  'XEQT.TO': {
    objective: 'All-in-one 100% global equity ETF (~45% US, ~25% Canada, ~25% Developed Intl, ~5% Emerging) with automatic rebalancing.',
    holdings: '9,000+ global stocks across all sectors and regions — removes single-country or single-sector concentration.',
    risk: '100% equity volatility, but lowest geographic & sector concentration risk for long-term core wealth.',
  },
  'VEQT.TO': {
    objective: 'Vanguard all-in-one 100% global equity ETF (~45% US, ~30% Canada, ~18% Developed Intl, ~7% Emerging).',
    holdings: '13,000+ global stocks across all sectors; slightly higher Canadian weight (~30%) than XEQT (~25%).',
    risk: '100% equity volatility with maximum global diversification and annual distributions.',
  },
};

function parseComparisonTickers(question: string): [string, string] | null {
  const vsMatch = question.match(
    /\b([A-Za-z]{1,6}(?:\.[A-Za-z]{1,3})?)\s+(?:vs\.?|versus|compared\s+to|or)\s+([A-Za-z]{1,6}(?:\.[A-Za-z]{1,3})?)\b/i,
  );
  if (vsMatch) {
    const a = vsMatch[1]!.toUpperCase();
    const b = vsMatch[2]!.toUpperCase();
    if (a !== b && !['OR', 'AND', 'THE', 'FOR', 'VS'].includes(a) && !['OR', 'AND', 'THE', 'FOR', 'VS'].includes(b)) {
      return [a, b];
    }
  }
  const diffMatch = question.match(
    /(?:difference|compare)\s+(?:between\s+)?([A-Za-z]{1,6}(?:\.[A-Za-z]{1,3})?)\s+and\s+([A-Za-z]{1,6}(?:\.[A-Za-z]{1,3})?)\b/i,
  );
  if (diffMatch) {
    return [diffMatch[1]!.toUpperCase(), diffMatch[2]!.toUpperCase()];
  }
  return null;
}

async function fetchOneYearPerf(symbol: string): Promise<{ return1yPct: number | null; volatilityPct: number | null }> {
  try {
    const encoded = encodeURIComponent(symbol);
    const data = await fetchYahooJson<{
      chart?: { result?: Array<{ indicators?: { quote?: Array<{ close?: Array<number | null> }> } }> };
    }>(`https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1y&interval=1wk`);
    const closes = (data.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? []).filter(
      (c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0,
    );
    if (closes.length < 2) return { return1yPct: null, volatilityPct: null };
    const first = closes[0]!;
    const last = closes[closes.length - 1]!;
    const return1yPct = ((last - first) / first) * 100;
    const weeklyReturns: number[] = [];
    for (let i = 1; i < closes.length; i += 1) {
      weeklyReturns.push((closes[i]! - closes[i - 1]!) / closes[i - 1]!);
    }
    const mean = weeklyReturns.reduce((s, r) => s + r, 0) / weeklyReturns.length;
    const variance =
      weeklyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, weeklyReturns.length - 1);
    const volatilityPct = Math.sqrt(variance) * Math.sqrt(52) * 100;
    return { return1yPct, volatilityPct };
  } catch {
    return { return1yPct: null, volatilityPct: null };
  }
}

/**
 * Deep, deterministic Canadian/Quebec CFP-grade financial analyzer backed by
 * the user's live SQLite accounts, holdings, contribution room, cash flow,
 * household members, and retirement/post-retirement configuration.
 */
export async function analyzeFinancialQuestion(
  db: DatabaseSync,
  user: AuthenticatedUser | null,
  workspace: Workspace,
  question: string,
): Promise<AdvisorQuestionResponse> {
  const fxRate = getEffectiveFxRate(db, user?.fxOverride).rate;
  const toCad = (amt: number, curr: string) => (curr === 'USD' ? amt * fxRate : amt);

  // 1. Accounts & Buckets
  const acctRows = normalizeRows<{
    id: string;
    name: string;
    account_class: string;
    subtype: string;
    currency: string;
    balance: number;
    apr: number | null;
  }>(
    db
      .prepare(
        `SELECT id, name, account_class, subtype, currency, balance, apr
         FROM accounts WHERE workspace = ? AND is_hidden = 0`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  let cashCad = 0;
  let tfsaCad = 0;
  let rrspCad = 0;
  let fhsaCad = 0;
  let nonRegCad = 0;
  let debtCad = 0;
  let highAprDebtCad = 0;
  let maxDebtApr = 0;

  for (const a of acctRows) {
    const val = toCad(Number(a.balance || 0), String(a.currency || 'CAD'));
    if (a.account_class === 'credit' || a.account_class === 'liability') {
      const owed = Math.abs(val);
      debtCad += owed;
      const apr = Number(a.apr ?? 0);
      if (apr > maxDebtApr) maxDebtApr = apr;
      if (apr >= 7) highAprDebtCad += owed;
    } else if (a.account_class === 'banking') {
      cashCad += val;
    } else if (a.account_class === 'investment') {
      if (a.subtype === 'tfsa') tfsaCad += val;
      else if (a.subtype === 'rrsp') rrspCad += val;
      else if (a.subtype === 'fhsa') fhsaCad += val;
      else nonRegCad += val;
    }
  }

  const investedCad = tfsaCad + rrspCad + fhsaCad + nonRegCad;
  const netWorthCad = cashCad + investedCad - debtCad;

  // 2. Holdings & Concentration
  const holdingsRows = normalizeRows<{
    symbol: string;
    currency: string;
    quantity: number;
    current_price: number;
    avg_cost: number;
    asset_class: string;
    sector: string | null;
  }>(
    db
      .prepare(
        `SELECT h.symbol, h.currency, h.quantity, COALESCE(mq.price, h.avg_cost) AS current_price,
                h.avg_cost, h.asset_class, h.sector
         FROM holdings h
         JOIN accounts a ON a.id = h.account_id
         LEFT JOIN market_quotes mq ON mq.symbol = h.symbol
         WHERE a.workspace = ? AND a.is_hidden = 0 AND h.quantity > 0`,
      )
      .all(workspace) as Record<string, unknown>[],
  );

  let holdingsTotalCad = 0;
  let usdHoldingsCad = 0;
  let topHoldingSymbol = '';
  let topHoldingValCad = 0;
  let unrealizedGainCad = 0;
  const sectorTotals = new Map<string, number>();
  const ownedBySymbol = new Map<string, number>();

  for (const h of holdingsRows) {
    const qty = Number(h.quantity);
    const mv = toCad(qty * Number(h.current_price), String(h.currency || 'CAD'));
    const cb = toCad(qty * Number(h.avg_cost), String(h.currency || 'CAD'));
    const sym = String(h.symbol).toUpperCase();
    ownedBySymbol.set(sym, (ownedBySymbol.get(sym) ?? 0) + mv);
    holdingsTotalCad += mv;
    unrealizedGainCad += mv - cb;
    if (String(h.currency).toUpperCase() === 'USD') usdHoldingsCad += mv;
    const sec = (h.sector ?? '').trim() || 'Broad / Other';
    sectorTotals.set(sec, (sectorTotals.get(sec) ?? 0) + mv);
    if (mv > topHoldingValCad) {
      topHoldingValCad = mv;
      topHoldingSymbol = sym;
    }
  }
  const topHoldingPct = holdingsTotalCad > 0 ? (topHoldingValCad / holdingsTotalCad) * 100 : 0;
  const sortedSectors = Array.from(sectorTotals.entries())
    .map(([sector, val]) => ({
      sector,
      val,
      pct: holdingsTotalCad > 0 ? (val / holdingsTotalCad) * 100 : 0,
    }))
    .sort((a, b) => b.pct - a.pct);
  const topSector = sortedSectors[0] ?? null;

  // 3. Registered Contribution Room
  const roomRows = normalizeRows<{
    account_type: string;
    annual_limit: number;
    carry_forward_room: number;
    ytd_contributions: number;
  }>(
    db
      .prepare(
        `SELECT account_type, annual_limit, carry_forward_room, ytd_contributions
         FROM registered_rooms
         WHERE workspace = ? AND tax_year = (SELECT MAX(tax_year) FROM registered_rooms WHERE workspace = ?)`,
      )
      .all(workspace, workspace) as Record<string, unknown>[],
  );
  const roomLeft = (type: string) => {
    const r = roomRows.find((x) => x.account_type === type);
    return r ? Math.max(0, r.annual_limit + r.carry_forward_room - r.ytd_contributions) : 0;
  };
  const tfsaRemaining = roomLeft('tfsa');
  const rrspRemaining = roomLeft('rrsp');
  const fhsaRemaining = roomLeft('fhsa');

  // 4. Cash Flow (last 90 days averaged per month)
  const flowRows = normalizeRows<{ bucket: string; total: number }>(
    db
      .prepare(
        `SELECT bucket, SUM(amount_cad) AS total
         FROM transactions
         WHERE workspace = ? AND is_transfer = 0 AND transfer_pair_id IS NULL AND pending = 0
           AND date >= date('now', '-90 days')
         GROUP BY bucket`,
      )
      .all(workspace) as Record<string, unknown>[],
  );
  const monthlyIncome =
    Math.abs(flowRows.find((r) => r.bucket === 'income')?.total ?? 0) / 3;
  const monthlyLiving =
    (Math.abs(flowRows.find((r) => r.bucket === 'needs')?.total ?? 0) +
      Math.abs(flowRows.find((r) => r.bucket === 'wants')?.total ?? 0)) /
    3;
  const monthlySurplus = monthlyIncome - monthlyLiving;
  const savingsRatePct = monthlyIncome > 0 ? (monthlySurplus / monthlyIncome) * 100 : 0;
  const emergencyMonths = monthlyLiving > 0 ? cashCad / monthlyLiving : null;

  // 5. Profile, DOB, Province & Post-Retirement config
  const userRow = user
    ? normalizeRow<{ date_of_birth: string | null; province: string | null; household_id: string | null }>(
        db
          .prepare(`SELECT date_of_birth, province, household_id FROM users WHERE id = ?`)
          .get(user.id) as Record<string, unknown> | undefined,
      )
    : null;
  const age = computeAgeFromDob(userRow?.date_of_birth);
  const province = (userRow?.province as ProvinceCode | null) ?? 'QC';
  const hasHousehold = Boolean(userRow?.household_id);

  const postRetRow = normalizeRow<{ value: string }>(
    db
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(`post_retirement:${workspace}`) as Record<string, unknown> | undefined,
  );
  let postRetSim: ReturnType<typeof runPostRetirementSimulation> | null = null;
  let postRetConfigInputs: PostRetirementInputs | null = null;
  if (postRetRow?.value) {
    try {
      const parsed = JSON.parse(postRetRow.value) as PostRetirementConfig;
      if (parsed?.inputs) {
        postRetConfigInputs = parsed.inputs;
        postRetSim = runPostRetirementSimulation(parsed.inputs);
      }
    } catch {
      // Ignore malformed config
    }
  }

  // 6. Classify intent & generate CFP-grade recommendations
  const comparisonPair = parseComparisonTickers(question);
  const q = question.toLowerCase();
  const recs: AdvisorRecommendation[] = [];
  const highlights: string[] = [];

  if (comparisonPair) {
    const [symA, symB] = comparisonPair;
    const [snapARes, snapBRes, perfA, perfB] = await Promise.all([
      fetchDailySnapshot(db, symA).catch(() => null),
      fetchDailySnapshot(db, symB).catch(() => null),
      fetchOneYearPerf(symA),
      fetchOneYearPerf(symB),
    ]);

    const nameA = snapARes?.name ?? symA;
    const nameB = snapBRes?.name ?? symB;
    const knowA = ETF_KNOWLEDGE[symA];
    const knowB = ETF_KNOWLEDGE[symB];
    const ownedA = ownedBySymbol.get(symA) ?? 0;
    const ownedB = ownedBySymbol.get(symB) ?? 0;

    highlights.push(`${symA} (${nameA}) vs ${symB} (${nameB})`);

    recs.push({
      priority: 'opportunity',
      title: '1. Objectives & Strategy',
      detail: `${symA}: ${knowA?.objective ?? `${nameA} (${snapARes?.currency ?? 'USD'} listed).`}\n${symB}: ${knowB?.objective ?? `${nameB} (${snapBRes?.currency ?? 'USD'} listed).`}`,
      actionLabel: `Compare ${symA} vs ${symB} Chart`,
      actionTo: `/stocks?symbol=${encodeURIComponent(symA)}&benchmarks=${encodeURIComponent(symB)}`,
    });

    const overlapNote =
      ownedA > 0 || ownedB > 0
        ? ` In your portfolio: you currently hold ${fmt(ownedA)} in ${symA} and ${fmt(ownedB)} in ${symB}.`
        : holdingsTotalCad > 0
          ? ` Your current holdings (${fmt(holdingsTotalCad)}) are led by ${topSector ? `${topSector.sector} (${topSector.pct.toFixed(0)}%)` : 'your core positions'}.`
          : '';
    recs.push({
      priority: 'medium',
      title: '2. Stock Holdings & Diversification',
      detail: `${symA}: ${knowA?.holdings ?? 'Single-equity or focused exposure.'} ${symB}: ${knowB?.holdings ?? 'Single-equity or focused exposure.'}${overlapNote}`,
      actionLabel: 'Inspect Your Holdings',
      actionTo: '/investments',
    });

    const fmtPerf = (sym: string, snap: typeof snapARes, perf: typeof perfA) => {
      if (!snap) return `${sym}: live quote unavailable`;
      const ret1y = perf.return1yPct !== null ? `${perf.return1yPct >= 0 ? '+' : ''}${perf.return1yPct.toFixed(1)}% 1Y` : '1Y N/A';
      const hi52 = snap.fiftyTwoWeekHigh ? ` · 52W High $${snap.fiftyTwoWeekHigh.toFixed(2)}` : '';
      return `${sym} $${snap.price.toFixed(2)} ${snap.currency} (${ret1y}${hi52})`;
    };
    recs.push({
      priority: 'positive',
      title: '3. Live Performance',
      detail: `${fmtPerf(symA, snapARes, perfA)} vs ${fmtPerf(symB, snapBRes, perfB)}.`,
      actionLabel: `View ${symA} Chart`,
      actionTo: `/stocks?symbol=${encodeURIComponent(symA)}&benchmarks=${encodeURIComponent(symB)}`,
    });

    const volA = perfA.volatilityPct !== null ? `${perfA.volatilityPct.toFixed(1)}% annualized vol` : null;
    const volB = perfB.volatilityPct !== null ? `${perfB.volatilityPct.toFixed(1)}% annualized vol` : null;
    const volLine = volA && volB ? `Measured 1Y volatility: ${symA} ${volA} vs ${symB} ${volB}. ` : '';
    recs.push({
      priority: 'medium',
      title: '4. Risk & Canadian Account Fit',
      detail: `${volLine}${knowA?.risk ?? ''} ${knowB?.risk ?? ''} Tip: for Canadian investors, holding USD ETFs like ${symA}/${symB} inside an RRSP avoids the 15% US dividend withholding tax (unlike TFSA/Non-Reg).`,
    });

    return {
      answer: highlights[0]!,
      recommendations: recs,
      contextSummary: `Live comparison · ${fmt(investedCad)} invested in your portfolio · TFSA Room ${fmt(tfsaRemaining)}`,
    };
  }

  const isTaxOrWithdrawal =
    /withdraw|rrsp|rrif|non-reg|tfsa|tax|oas|clawback|qpp|cpp|pension|rregop|meltdown|split/.test(q);
  const isRetirement =
    /retire|runway|last|enough|fire|age|horizon|monte carlo|spending|go-go|slow-go/.test(q);
  const isInvestOrAlloc =
    /invest|where|put|allocat|etf|stock|concentrat|rebalanc|usd|cad|contribute|room|fhsa|next \$?|diversif|sector|profit|growth|industry/.test(q);
  const isDiversifyOrSector = /diversif|sector|profit|industry|overweight|underweight|concentrat/.test(q);
  const isBudgetOrDebt =
    /budget|spend|save|saving|cash|emergency|debt|loan|credit|surplus|income/.test(q);

  if (isTaxOrWithdrawal) {
    highlights.push(
      `Buckets: ${fmt(tfsaCad)} TFSA · ${fmt(rrspCad)} RRSP · ${fmt(nonRegCad)} Non-Reg · ${fmt(cashCad)} Cash (${province})`,
    );
    if (postRetSim && postRetConfigInputs) {
      const rrspFirst = runPostRetirementSimulation({ ...postRetConfigInputs, withdrawalOrder: 'rrsp_first' });
      const balanced = runPostRetirementSimulation({ ...postRetConfigInputs, withdrawalOrder: 'balanced' });
      const nonRegFirst = runPostRetirementSimulation({ ...postRetConfigInputs, withdrawalOrder: 'non_reg_first' });

      const best = [
        { label: 'RRSP-first', sim: rrspFirst },
        { label: 'Balanced (50/50)', sim: balanced },
        { label: 'Non-Reg first', sim: nonRegFirst },
      ].sort((a, b) => b.sim.endingTotalReal - a.sim.endingTotalReal)[0]!;

      recs.push({
        priority: 'opportunity',
        title: `Optimal order for your plan: ${best.label}`,
        detail: `Running your live Post-Retirement plan across all 3 orders: ${best.label} leaves ${fmt(best.sim.endingTotalReal)} at age ${postRetConfigInputs.planUntilAge} with ${fmt(best.sim.totalTaxesPaidReal)} lifetime tax (${best.sim.avgEffectiveTaxRatePct.toFixed(1)}% avg), vs RRSP-first (${fmt(rrspFirst.totalTaxesPaidReal)} tax) and Non-Reg first (${fmt(nonRegFirst.totalTaxesPaidReal)} tax).`,
        actionLabel: 'Compare in Post-Retirement',
        actionTo: '/planner?phase=post-retirement',
      });
    } else if (rrspCad > 0 && nonRegCad > 0) {
      recs.push({
        priority: 'opportunity',
        title: 'Blend RRSP + Non-Reg in early retirement, keep TFSA last',
        detail: `With ${fmt(rrspCad)} in RRSP (100% taxable) and ${fmt(nonRegCad)} in Non-Reg (50% capital-gains inclusion), drawing RRSP only up to lower ${province}+Federal brackets while topping up from Non-Reg reduces lifetime tax and protects OAS from clawback (~$93.5k/person).`,
        actionLabel: 'Open Post-Retirement',
        actionTo: '/planner?phase=post-retirement',
      });
    }

    if (hasHousehold) {
      recs.push({
        priority: 'positive',
        title: 'Use Household Dual-Tax & Pension Income Splitting',
        detail: 'In Household mode, Meridian models each spouse under separate 2026 tax brackets and individual OAS clawback thresholds. At age 65+, eligible RRIF/DB pension income can be split up to 50% to equalize brackets.',
        actionLabel: 'View Household Plan',
        actionTo: '/planner?phase=post-retirement&scope=household',
      });
    }

    recs.push({
      priority: 'positive',
      title: 'Preserve TFSA for last (0% tax, 0% OAS clawback)',
      detail: `Your ${fmt(tfsaCad)} TFSA compounds tax-free and never counts toward net income for OAS clawback or Quebec credits.`,
    });
  } else if (isRetirement) {
    const swrAnnual = investedCad * 0.04;
    highlights.push(
      `Investable: ${fmt(investedCad)} (4% SWR ≈ ${fmt(swrAnnual / 12)}/mo)${age !== null ? ` · Current Age ${age}` : ''}`,
    );

    if (postRetSim && postRetConfigInputs) {
      const depletedMsg = postRetSim.depletedAge
        ? `Depletes at age ${postRetSim.depletedAge}`
        : `Lasts full plan to age ${postRetConfigInputs.planUntilAge} with ${fmt(postRetSim.endingTotalReal)} remaining`;
      recs.push({
        priority: postRetSim.depletedAge ? 'high' : 'positive',
        title: `Post-Retirement Runway: ${depletedMsg}`,
        detail: `Portfolio tax: ${fmt(postRetSim.portfolioTaxesPaidReal)} · QPP/OAS/Pension tax: ${fmt(postRetSim.guaranteedIncomeTaxesPaidReal)} · Year-1 draw: ${fmt(postRetSim.yearOneNetMonthlyDraw)}/mo (${postRetSim.initialDrawRatePct.toFixed(1)}% rate).`,
        actionLabel: 'Tune in Planning Lab',
        actionTo: '/planner?phase=post-retirement',
      });
    }

    if (age === null) {
      recs.push({
        priority: 'medium',
        title: 'Set your Date of Birth in Settings for exact retirement dates',
        detail: 'Adding your Date of Birth in Settings → My Profile automatically anchors Current Age, Target Retire Age, and exact retirement dates in Planning Lab.',
        actionLabel: 'Set Date of Birth',
        actionTo: '/settings#section-profile',
      });
    }

    if (monthlyLiving > 0) {
      const fireTarget = monthlyLiving * 12 * 25;
      const pctToFire = Math.min(100, (investedCad / fireTarget) * 100);
      recs.push({
        priority: pctToFire >= 100 ? 'positive' : 'opportunity',
        title: `25× Expense Benchmark: ${pctToFire.toFixed(0)}% funded`,
        detail: `At ${fmt(monthlyLiving)}/mo recurring living expenses, a 4% SWR portfolio target (before QPP/OAS/pensions) is ${fmt(fireTarget)}. Guaranteed pensions reduce the portfolio needed.`,
        actionLabel: 'Open Planning Lab',
        actionTo: '/planner',
      });
    }
  } else if (isInvestOrAlloc) {
    highlights.push(
      `Invested: ${fmt(investedCad)} · TFSA Room: ${fmt(tfsaRemaining)} · RRSP Room: ${fmt(rrspRemaining)}`,
    );

    if (highAprDebtCad > 0) {
      recs.push({
        priority: 'high',
        title: `Clear ${fmt(highAprDebtCad)} high-APR debt (${maxDebtApr.toFixed(1)}%) before new investing`,
        detail: `Paying off ${maxDebtApr.toFixed(1)}% debt is a guaranteed, tax-free return that beats expected after-tax market returns.`,
        actionLabel: 'Review Debt',
        actionTo: '/accounts',
      });
    }
    if (fhsaRemaining > 0) {
      recs.push({
        priority: 'opportunity',
        title: `FHSA first if eligible (${fmt(fhsaRemaining)} room)`,
        detail: 'Combines RRSP-style tax deduction with TFSA-style tax-free withdrawal for a first home (or rolls into RRSP without using RRSP room).',
        actionLabel: 'Contribution Room',
        actionTo: '/investments?tab=contribution',
      });
    }
    if (tfsaRemaining > 0) {
      recs.push({
        priority: 'opportunity',
        title: `TFSA next (${fmt(tfsaRemaining)} room available)`,
        detail: 'Tax-free growth, flexible withdrawals anytime, and zero OAS clawback impact in retirement.',
        actionLabel: 'Contribution Room',
        actionTo: '/investments?tab=contribution',
      });
    }
    if (rrspRemaining > 0) {
      recs.push({
        priority: 'medium',
        title: `RRSP (${fmt(rrspRemaining)} room) for higher marginal brackets`,
        detail: 'Best when your current marginal tax rate is higher than your expected retirement rate (or to boost child/income-tested benefits).',
        actionLabel: 'Contribution Room',
        actionTo: '/investments?tab=contribution',
      });
    }
    if (isDiversifyOrSector) {
      const sectorSummary =
        sortedSectors.length > 0
          ? sortedSectors
              .slice(0, 4)
              .map((s) => `${s.sector} (${s.pct.toFixed(0)}%)`)
              .join(', ')
          : 'No individual equity sectors recorded yet';
      const coreSectors = ['Technology', 'Financials', 'Healthcare', 'Industrials', 'Energy', 'Consumer'];
      const presentLower = new Set(sortedSectors.map((s) => s.sector.toLowerCase()));
      const missingSectors = coreSectors.filter(
        (c) => !Array.from(presentLower).some((p) => p.includes(c.toLowerCase())),
      );

      recs.push({
        priority: topSector && topSector.pct > 35 ? 'medium' : 'opportunity',
        title:
          topSector && topSector.pct > 35
            ? `Reduce ${topSector.sector} concentration (${topSector.pct.toFixed(0)}% of holdings)`
            : 'Balance core growth sectors via low-cost broad ETFs',
        detail: `Current sector mix: ${sectorSummary}.${missingSectors.length > 0 ? ` Underrepresented durable sectors to consider: ${missingSectors.slice(0, 4).join(', ')} (e.g., all-in-one ETFs like XEQT/VEQT or sector ETFs for AI/Semis, Healthcare, Industrials, and Canadian Financials).` : ''}`,
        actionLabel: 'Inspect Sector Breakdown',
        actionTo: '/investments',
      });
    }
    if (topHoldingPct > 25 && holdingsTotalCad > 5000) {
      recs.push({
        priority: 'medium',
        title: `Concentration check: ${topHoldingSymbol} is ${topHoldingPct.toFixed(1)}% of holdings`,
        detail: `Single-position weight above 20–25% increases idiosyncratic risk. Consider trimming or directing new contributions into broad ETFs.`,
        actionLabel: 'Rebalance Portfolio',
        actionTo: '/investments',
      });
    }
  } else if (isBudgetOrDebt) {
    highlights.push(
      `Cash Flow (90d avg): ${fmt(monthlyIncome)}/mo in · ${fmt(monthlyLiving)}/mo out · Savings Rate: ${savingsRatePct.toFixed(1)}%`,
    );
    if (emergencyMonths !== null) {
      recs.push({
        priority: emergencyMonths < 3 ? 'high' : emergencyMonths > 9 ? 'opportunity' : 'positive',
        title: `Emergency Buffer: ${emergencyMonths.toFixed(1)} months of living expenses (${fmt(cashCad)})`,
        detail:
          emergencyMonths < 3
            ? 'Target 3–6 months of core living expenses in liquid cash/HISA before aggressive investing.'
            : emergencyMonths > 9 && tfsaRemaining > 1000
              ? `You hold >9 months in cash while ${fmt(tfsaRemaining)} of TFSA room is unused. Consider putting excess cash to work.`
              : 'Your liquid cash buffer is in the healthy 3–9 month range.',
        actionLabel: 'Open Budget',
        actionTo: '/budget',
      });
    }
    if (highAprDebtCad > 0) {
      recs.push({
        priority: 'high',
        title: `Target ${fmt(highAprDebtCad)} high-interest debt`,
        detail: `Direct monthly surplus (${fmt(Math.max(0, monthlySurplus))}/mo) to your highest-APR balance first (avalanche method).`,
        actionLabel: 'View Accounts',
        actionTo: '/accounts',
      });
    }
  } else {
    // Comprehensive 360° CFP Health Check
    highlights.push(
      `Net Worth: ${fmt(netWorthCad)} · Invested: ${fmt(investedCad)} · Cash: ${fmt(cashCad)} · Debt: ${fmt(debtCad)}`,
    );
    if (highAprDebtCad > 0) {
      recs.push({
        priority: 'high',
        title: `1. Eliminate ${fmt(highAprDebtCad)} high-APR debt (${maxDebtApr.toFixed(1)}%)`,
        detail: 'Guaranteed tax-free return before allocating to lower-yielding assets.',
        actionLabel: 'Accounts',
        actionTo: '/accounts',
      });
    }
    if (tfsaRemaining > 500 && cashCad + nonRegCad > 5000) {
      recs.push({
        priority: 'opportunity',
        title: `2. Shelter ${fmt(tfsaRemaining)} in unused TFSA room`,
        detail: `You have ${fmt(cashCad)} cash and ${fmt(nonRegCad)} Non-Reg alongside ${fmt(tfsaRemaining)} in tax-free room.`,
        actionLabel: 'Contribution Room',
        actionTo: '/investments?tab=contribution',
      });
    }
    if (isDiversifyOrSector) {
      const sectorSummary =
        sortedSectors.length > 0
          ? sortedSectors
              .slice(0, 4)
              .map((s) => `${s.sector} (${s.pct.toFixed(0)}%)`)
              .join(', ')
          : 'No individual equity sectors recorded yet';
      const coreSectors = ['Technology', 'Financials', 'Healthcare', 'Industrials', 'Energy', 'Consumer'];
      const presentLower = new Set(sortedSectors.map((s) => s.sector.toLowerCase()));
      const missingSectors = coreSectors.filter(
        (c) => !Array.from(presentLower).some((p) => p.includes(c.toLowerCase())),
      );

      recs.push({
        priority: topSector && topSector.pct > 35 ? 'medium' : 'opportunity',
        title:
          topSector && topSector.pct > 35
            ? `Reduce ${topSector.sector} concentration (${topSector.pct.toFixed(0)}% of holdings)`
            : 'Balance core growth sectors via low-cost broad ETFs',
        detail: `Current sector mix: ${sectorSummary}.${missingSectors.length > 0 ? ` Underrepresented durable sectors to consider: ${missingSectors.slice(0, 4).join(', ')} (e.g., all-in-one ETFs like XEQT/VEQT or sector ETFs for AI/Semis, Healthcare, Industrials, and Canadian Financials).` : ''}`,
        actionLabel: 'Inspect Sector Breakdown',
        actionTo: '/investments',
      });
    }
    if (topHoldingPct > 25 && holdingsTotalCad > 5000) {
      recs.push({
        priority: 'medium',
        title: `3. Diversify ${topHoldingSymbol} (${topHoldingPct.toFixed(1)}% of holdings)`,
        detail: 'Concentrating >25% in one ticker adds avoidable volatility.',
        actionLabel: 'Investments',
        actionTo: '/investments',
      });
    }
    recs.push({
      priority: 'positive',
      title: 'Review Retirement & Tax Sequencing in Planning Lab',
      detail: `Model your exact ${province} tax brackets, QPP/OAS/pensions, and withdrawal order.`,
      actionLabel: 'Planning Lab',
      actionTo: '/planner',
    });
  }

  if (recs.length === 0) {
    recs.push({
      priority: 'positive',
      title: 'Your core financial metrics are well-positioned',
      detail: `Net worth is ${fmt(netWorthCad)} (${fmt(investedCad)} invested, ${fmt(cashCad)} cash, ${fmt(debtCad)} debt) with ${fmt(unrealizedGainCad)} unrealized gain.`,
    });
  }

  const answer =
    highlights[0] ??
    `Analysis based on your live ${province} profile (${fmt(netWorthCad)} net worth).`;
  const contextSummary = [
    `Net Worth ${fmt(netWorthCad)}`,
    `Invested ${fmt(investedCad)}`,
    `Cash ${fmt(cashCad)}`,
    debtCad > 0 ? `Debt ${fmt(debtCad)}` : null,
    `TFSA Room ${fmt(tfsaRemaining)}`,
    age !== null ? `Age ${age}` : null,
    `Province ${province}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return {
    answer,
    recommendations: recs,
    contextSummary,
  };
}
