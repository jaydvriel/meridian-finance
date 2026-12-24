import { estimateAnnualIncomeTax } from '../analytics/payrollTax';
import type { ProvinceCode } from '../types/finance';

export type WithdrawalOrder = 'rrsp_first' | 'non_reg_first' | 'balanced';
export type PostRetirementTaxMode = 'quebec_auto' | 'custom_flat';
export type SpendingPhase = 'go_go' | 'slow_go' | 'no_go';

export function getPensionLabel(province?: ProvinceCode): 'QPP (RRQ)' | 'CPP' {
  return (province ?? 'QC') === 'QC' ? 'QPP (RRQ)' : 'CPP';
}

export interface PostRetirementBuckets {
  tfsa: number;
  rrsp: number;
  nonReg: number;
  cash: number;
}

export type PensionCategory =
  | 'rregop'
  | 'employer_db'
  | 'employer_dc'
  | 'cpp'
  | 'annuity'
  | 'foreign'
  | 'other';

export interface AdditionalPension {
  id: string;
  name: string;
  category: PensionCategory;
  /** Monthly payout in CAD (today's CAD when indexed, nominal CAD otherwise). */
  monthlyAmount: number;
  startAge: number;
  /** Optional end age (e.g. bridge benefit ending at 65). Omit for lifetime. */
  endAge?: number;
  /** When false, monthly amount stays flat in nominal dollars and erodes with inflation. Defaults to true. */
  indexed?: boolean;
  /** Percentage of inflation applied to this pension (e.g. 0 = fixed, 50 = 50% of CPI, 100 = full CPI). */
  indexingPct?: number;
}

export interface PostRetirementInputs {
  startingBalances: PostRetirementBuckets;
  retirementAge: number;
  planUntilAge: number;
  /** Base monthly after-tax spending during the Active / Go-Go phase (today's CAD). */
  monthlySpendingCad: number;
  slowGoAge: number;
  slowGoPct: number;
  noGoAge: number;
  noGoPct: number;
  noGoHealthcareMonthly: number;
  /** Quebec Pension Plan (QPP / RRQ) or CPP in today's CAD, starting ages 60-70. */
  qppMonthly: number;
  qppStartAge: number;
  /** Old Age Security (OAS / PSV) in today's CAD, starting ages 65-70. */
  oasMonthly: number;
  oasStartAge: number;
  /** Legacy single employer / DB pension (e.g. RREGOP) in today's CAD. */
  pensionMonthly: number;
  pensionStartAge: number;
  /** Optional list of categorized pensions (supports multiple pensions, bridge end ages, and indexing). */
  additionalPensions?: AdditionalPension[];
  expectedReturnPct: number;
  cashReturnPct: number;
  inflationPct: number;
  withdrawalOrder: WithdrawalOrder;
  taxMode: PostRetirementTaxMode;
  customTaxRatePct: number;
  /** Estimated taxable fraction of Non-Reg withdrawals (default 50% for capital gains). */
  nonRegInclusionPct: number;
  startCalendarYear?: number;
  /** Canadian province/territory used for provincial income tax & CPP/QPP label (defaults to 'QC'). */
  province?: ProvinceCode;
}

export interface PostRetirementYearRow {
  yearIndex: number;
  age: number;
  calendarYear: number;
  phase: SpendingPhase;
  targetAfterTaxSpendingReal: number;
  targetAfterTaxSpendingNominal: number;
  qppReal: number;
  oasReal: number;
  pensionReal: number;
  guaranteedIncomeReal: number;
  drawTfsaReal: number;
  drawRrspReal: number;
  drawNonRegReal: number;
  drawCashReal: number;
  totalDrawReal: number;
  taxableIncomeReal: number;
  estimatedTaxReal: number;
  effectiveTaxRatePct: number;
  marginalTaxRatePct: number;
  endingTfsaReal: number;
  endingRrspReal: number;
  endingNonRegReal: number;
  endingCashReal: number;
  endingTotalReal: number;
  qppNominal: number;
  oasNominal: number;
  pensionNominal: number;
  totalDrawNominal: number;
  estimatedTaxNominal: number;
  endingTfsaNominal: number;
  endingRrspNominal: number;
  endingNonRegNominal: number;
  endingCashNominal: number;
  endingTotalNominal: number;
  shortfallReal: number;
}

export interface PostRetirementResult {
  province: ProvinceCode;
  pensionLabel: 'QPP (RRQ)' | 'CPP';
  rows: PostRetirementYearRow[];
  depletedAge: number | null;
  firstShortfallAge: number | null;
  yearOneShortfallReal: number;
  horizonYears: number;
  yearOneNetMonthlyDraw: number;
  initialDrawRatePct: number;
  totalTaxesPaidReal: number;
  portfolioTaxesPaidReal: number;
  guaranteedIncomeTaxesPaidReal: number;
  avgEffectiveTaxRatePct: number;
  endingTotalReal: number;
  endingTotalNominal: number;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sumBuckets(b: PostRetirementBuckets): number {
  return Math.max(0, b.tfsa) + Math.max(0, b.rrsp) + Math.max(0, b.nonReg) + Math.max(0, b.cash);
}

function allocateWithdrawals(
  grossNeeded: number,
  balances: PostRetirementBuckets,
  order: WithdrawalOrder,
): PostRetirementBuckets {
  const draws: PostRetirementBuckets = { tfsa: 0, rrsp: 0, nonReg: 0, cash: 0 };
  let remaining = Math.max(0, grossNeeded);

  // 1. Always spend uninvested cash first (0% tax)
  const fromCash = Math.min(remaining, Math.max(0, balances.cash));
  draws.cash = fromCash;
  remaining -= fromCash;

  if (remaining > 0.01) {
    if (order === 'rrsp_first') {
      const fromRrsp = Math.min(remaining, Math.max(0, balances.rrsp));
      draws.rrsp = fromRrsp;
      remaining -= fromRrsp;

      const fromNonReg = Math.min(remaining, Math.max(0, balances.nonReg));
      draws.nonReg = fromNonReg;
      remaining -= fromNonReg;
    } else if (order === 'non_reg_first') {
      const fromNonReg = Math.min(remaining, Math.max(0, balances.nonReg));
      draws.nonReg = fromNonReg;
      remaining -= fromNonReg;

      const fromRrsp = Math.min(remaining, Math.max(0, balances.rrsp));
      draws.rrsp = fromRrsp;
      remaining -= fromRrsp;
    } else {
      // Balanced: split 50/50 between RRSP and Non-Reg, overflowing into whichever still has funds
      const half = remaining * 0.5;
      const rrspAvail = Math.max(0, balances.rrsp);
      const nonRegAvail = Math.max(0, balances.nonReg);

      let fromRrsp = Math.min(half, rrspAvail);
      let fromNonReg = Math.min(half, nonRegAvail);
      remaining -= fromRrsp + fromNonReg;

      if (remaining > 0.01) {
        const extraRrsp = Math.min(remaining, rrspAvail - fromRrsp);
        fromRrsp += extraRrsp;
        remaining -= extraRrsp;
      }
      if (remaining > 0.01) {
        const extraNonReg = Math.min(remaining, nonRegAvail - fromNonReg);
        fromNonReg += extraNonReg;
        remaining -= extraNonReg;
      }

      draws.rrsp = fromRrsp;
      draws.nonReg = fromNonReg;
    }
  }

  // 2. Always preserve TFSA for last (0% tax, compounds tax-free)
  if (remaining > 0.01) {
    const fromTfsa = Math.min(remaining, Math.max(0, balances.tfsa));
    draws.tfsa = fromTfsa;
  }

  return draws;
}

function computeTaxForIncome(
  taxableIncomeReal: number,
  inputs: PostRetirementInputs,
): { totalTax: number; effectiveRatePct: number; marginalRatePct: number } {
  const income = Math.max(0, taxableIncomeReal);
  if (income <= 0) {
    return { totalTax: 0, effectiveRatePct: 0, marginalRatePct: 0 };
  }
  if (inputs.taxMode === 'custom_flat') {
    const rate = Math.min(60, Math.max(0, inputs.customTaxRatePct)) / 100;
    return {
      totalTax: income * rate,
      effectiveRatePct: rate * 100,
      marginalRatePct: rate * 100,
    };
  }
  const province: ProvinceCode = inputs.province ?? 'QC';
  const provTax = estimateAnnualIncomeTax(income, province);
  return {
    totalTax: provTax.totalTax,
    effectiveRatePct: provTax.effectiveRatePct,
    marginalRatePct: provTax.marginalRatePct,
  };
}

/**
 * Splits a projected total portfolio value across TFSA / RRSP / Non-Reg / Cash
 * using current live account proportions (defaults to a sensible split if total is 0).
 */
export function splitTotalByProportions(
  totalCad: number,
  proportions: PostRetirementBuckets,
): PostRetirementBuckets {
  const safeTotal = Math.max(0, totalCad);
  const propSum = sumBuckets(proportions);
  if (propSum <= 0) {
    return {
      tfsa: Math.round(safeTotal * 0.35),
      rrsp: Math.round(safeTotal * 0.35),
      nonReg: Math.round(safeTotal * 0.2),
      cash: Math.round(safeTotal * 0.1),
    };
  }
  return {
    tfsa: Math.round((safeTotal * Math.max(0, proportions.tfsa)) / propSum),
    rrsp: Math.round((safeTotal * Math.max(0, proportions.rrsp)) / propSum),
    nonReg: Math.round((safeTotal * Math.max(0, proportions.nonReg)) / propSum),
    cash: Math.round((safeTotal * Math.max(0, proportions.cash)) / propSum),
  };
}

export interface PostRetirementRunOptions {
  /** Nominal investment return (decimal, e.g. 0.07) for each year index; falls back to expectedReturnPct. */
  investReturnByYear?: ArrayLike<number>;
}

export function runPostRetirementSimulation(
  inputs: PostRetirementInputs,
  options?: PostRetirementRunOptions,
): PostRetirementResult {
  const startYear = inputs.startCalendarYear ?? new Date().getFullYear();
  const retireAge = Math.min(85, Math.max(30, Math.round(inputs.retirementAge)));
  const planEndAge = Math.min(105, Math.max(retireAge + 1, Math.round(inputs.planUntilAge)));
  const horizonYears = planEndAge - retireAge;

  const infl = Math.max(0, inputs.inflationPct) / 100;
  const invRealReturn = (1 + Math.max(0, inputs.expectedReturnPct) / 100) / (1 + infl) - 1;
  const cashRealReturn = (1 + Math.max(0, inputs.cashReturnPct) / 100) / (1 + infl) - 1;
  const nonRegInclusion = Math.min(100, Math.max(0, inputs.nonRegInclusionPct)) / 100;

  const balancesReal: PostRetirementBuckets = {
    tfsa: Math.max(0, inputs.startingBalances.tfsa),
    rrsp: Math.max(0, inputs.startingBalances.rrsp),
    nonReg: Math.max(0, inputs.startingBalances.nonReg),
    cash: Math.max(0, inputs.startingBalances.cash),
  };

  const rows: PostRetirementYearRow[] = [];
  let depletedAge: number | null = null;
  let firstShortfallAge: number | null = null;
  let totalTaxesPaidReal = 0;
  let portfolioTaxesPaidReal = 0;
  let guaranteedIncomeTaxesPaidReal = 0;
  let totalTaxableIncomeReal = 0;

  for (let y = 0; y <= horizonYears; y += 1) {
    const age = retireAge + y;
    const inflFactor = Math.pow(1 + infl, y);

    let phase: SpendingPhase = 'go_go';
    let phaseMultiplier = 1;
    let healthcareAddOnReal = 0;
    if (age >= inputs.noGoAge) {
      phase = 'no_go';
      phaseMultiplier = Math.max(0, inputs.noGoPct) / 100;
      healthcareAddOnReal = Math.max(0, inputs.noGoHealthcareMonthly) * 12;
    } else if (age >= inputs.slowGoAge) {
      phase = 'slow_go';
      phaseMultiplier = Math.max(0, inputs.slowGoPct) / 100;
    }

    const targetAfterTaxSpendingReal =
      Math.max(0, inputs.monthlySpendingCad) * 12 * phaseMultiplier + healthcareAddOnReal;

    const qppReal = age >= inputs.qppStartAge ? Math.max(0, inputs.qppMonthly) * 12 : 0;
    const oasReal = age >= inputs.oasStartAge ? Math.max(0, inputs.oasMonthly) * 12 : 0;
    const legacyPensionReal =
      age >= inputs.pensionStartAge ? Math.max(0, inputs.pensionMonthly) * 12 : 0;
    let additionalPensionReal = 0;
    if (Array.isArray(inputs.additionalPensions)) {
      for (const p of inputs.additionalPensions) {
        if (!p || !(p.monthlyAmount > 0)) continue;
        if (age < p.startAge) continue;
        if (p.endAge != null && Number.isFinite(p.endAge) && age > p.endAge) continue;
        const annual = Math.max(0, p.monthlyAmount) * 12;
        const indexRatio =
          p.indexingPct !== undefined && Number.isFinite(p.indexingPct)
            ? Math.max(0, Math.min(200, p.indexingPct)) / 100
            : p.indexed === false
              ? 0
              : 1;
        const nominalFactor = Math.pow(1 + (Math.max(0, inputs.inflationPct) / 100) * indexRatio, y);
        additionalPensionReal += (annual * nominalFactor) / inflFactor;
      }
    }
    const pensionReal = legacyPensionReal + additionalPensionReal;
    const guaranteedIncomeReal = qppReal + oasReal + pensionReal;

    // Solve for gross withdrawal needed to hit after-tax spending target
    // using fixed-point iteration with real 2026 QC + Federal progressive tax.
    const availableTotal = sumBuckets(balancesReal);
    let grossNeeded = Math.max(0, targetAfterTaxSpendingReal - guaranteedIncomeReal);
    let draws = allocateWithdrawals(grossNeeded, balancesReal, inputs.withdrawalOrder);
    let taxableIncomeReal =
      guaranteedIncomeReal + draws.rrsp + draws.nonReg * nonRegInclusion;
    let taxInfo = computeTaxForIncome(taxableIncomeReal, inputs);

    for (let iter = 0; iter < 10; iter += 1) {
      const totalDraw = sumBuckets(draws);
      const afterTaxCash = guaranteedIncomeReal + totalDraw - taxInfo.totalTax;
      const gap = targetAfterTaxSpendingReal - afterTaxCash;
      if (Math.abs(gap) < 1) {
        break;
      }
      const nextGross = Math.min(availableTotal, Math.max(0, grossNeeded + gap));
      if (Math.abs(nextGross - grossNeeded) < 0.5) {
        break;
      }
      grossNeeded = nextGross;
      draws = allocateWithdrawals(grossNeeded, balancesReal, inputs.withdrawalOrder);
      taxableIncomeReal =
        guaranteedIncomeReal + draws.rrsp + draws.nonReg * nonRegInclusion;
      taxInfo = computeTaxForIncome(taxableIncomeReal, inputs);
    }

    // Apply withdrawals (except year 0 we record start balances after year-0 spending)
    balancesReal.cash = Math.max(0, balancesReal.cash - draws.cash);
    balancesReal.rrsp = Math.max(0, balancesReal.rrsp - draws.rrsp);
    balancesReal.nonReg = Math.max(0, balancesReal.nonReg - draws.nonReg);
    balancesReal.tfsa = Math.max(0, balancesReal.tfsa - draws.tfsa);

    const totalDrawReal = sumBuckets(draws);
    const afterTaxAchieved = guaranteedIncomeReal + totalDrawReal - taxInfo.totalTax;
    const shortfallReal = Math.max(0, targetAfterTaxSpendingReal - afterTaxAchieved);

    if (y > 0) {
      balancesReal.cash *= 1 + cashRealReturn;
      const yearReal =
        options?.investReturnByYear && Number.isFinite(options.investReturnByYear[y])
          ? (1 + options.investReturnByYear[y]) / (1 + infl) - 1
          : invRealReturn;
      balancesReal.rrsp *= 1 + yearReal;
      balancesReal.nonReg *= 1 + yearReal;
      balancesReal.tfsa *= 1 + yearReal;
    }

    const endingTotalReal = sumBuckets(balancesReal);
    if (depletedAge === null && endingTotalReal <= 1) {
      depletedAge = age;
    }
    if (firstShortfallAge === null && shortfallReal > 1) {
      firstShortfallAge = age;
    }

    const guaranteedTaxInfo = computeTaxForIncome(guaranteedIncomeReal, inputs);
    const guaranteedTaxReal = Math.min(taxInfo.totalTax, guaranteedTaxInfo.totalTax);
    const portfolioTaxReal = Math.max(0, taxInfo.totalTax - guaranteedTaxReal);

    totalTaxesPaidReal += taxInfo.totalTax;
    guaranteedIncomeTaxesPaidReal += guaranteedTaxReal;
    portfolioTaxesPaidReal += portfolioTaxReal;
    totalTaxableIncomeReal += taxableIncomeReal;

    rows.push({
      yearIndex: y,
      age,
      calendarYear: startYear + y,
      phase,
      targetAfterTaxSpendingReal: round2(targetAfterTaxSpendingReal),
      targetAfterTaxSpendingNominal: round2(targetAfterTaxSpendingReal * inflFactor),
      qppReal: round2(qppReal),
      oasReal: round2(oasReal),
      pensionReal: round2(pensionReal),
      guaranteedIncomeReal: round2(guaranteedIncomeReal),
      drawTfsaReal: round2(draws.tfsa),
      drawRrspReal: round2(draws.rrsp),
      drawNonRegReal: round2(draws.nonReg),
      drawCashReal: round2(draws.cash),
      totalDrawReal: round2(totalDrawReal),
      taxableIncomeReal: round2(taxableIncomeReal),
      estimatedTaxReal: round2(taxInfo.totalTax),
      effectiveTaxRatePct: round2(taxInfo.effectiveRatePct),
      marginalTaxRatePct: round2(taxInfo.marginalRatePct),
      endingTfsaReal: round2(balancesReal.tfsa),
      endingRrspReal: round2(balancesReal.rrsp),
      endingNonRegReal: round2(balancesReal.nonReg),
      endingCashReal: round2(balancesReal.cash),
      endingTotalReal: round2(endingTotalReal),
      qppNominal: round2(qppReal * inflFactor),
      oasNominal: round2(oasReal * inflFactor),
      pensionNominal: round2(pensionReal * inflFactor),
      totalDrawNominal: round2(totalDrawReal * inflFactor),
      estimatedTaxNominal: round2(taxInfo.totalTax * inflFactor),
      endingTfsaNominal: round2(balancesReal.tfsa * inflFactor),
      endingRrspNominal: round2(balancesReal.rrsp * inflFactor),
      endingNonRegNominal: round2(balancesReal.nonReg * inflFactor),
      endingCashNominal: round2(balancesReal.cash * inflFactor),
      endingTotalNominal: round2(endingTotalReal * inflFactor),
      shortfallReal: round2(shortfallReal),
    });
  }

  const firstRow = rows[0];
  const lastRow = rows[rows.length - 1];
  const startingTotal = sumBuckets(inputs.startingBalances);
  const yearOneNetMonthlyDraw = firstRow ? round2(firstRow.totalDrawReal / 12) : 0;
  const yearOneShortfallReal =
    firstRow && firstRow.shortfallReal > 1 ? firstRow.shortfallReal : 0;
  const initialDrawRatePct =
    startingTotal > 0 && firstRow ? round2((firstRow.totalDrawReal / startingTotal) * 100) : 0;
  const avgEffectiveTaxRatePct =
    totalTaxableIncomeReal > 0 ? round2((totalTaxesPaidReal / totalTaxableIncomeReal) * 100) : 0;

  const province: ProvinceCode = inputs.province ?? 'QC';
  const pensionLabel = getPensionLabel(province);

  return {
    province,
    pensionLabel,
    rows,
    depletedAge,
    firstShortfallAge,
    yearOneShortfallReal,
    horizonYears,
    yearOneNetMonthlyDraw,
    initialDrawRatePct,
    totalTaxesPaidReal: round2(totalTaxesPaidReal),
    portfolioTaxesPaidReal: round2(portfolioTaxesPaidReal),
    guaranteedIncomeTaxesPaidReal: round2(guaranteedIncomeTaxesPaidReal),
    avgEffectiveTaxRatePct,
    endingTotalReal: lastRow?.endingTotalReal ?? 0,
    endingTotalNominal: lastRow?.endingTotalNominal ?? 0,
  };
}

export interface HouseholdPartnerInput {
  id: string;
  name: string;
  inputs: PostRetirementInputs;
}

export interface HouseholdPartnerResultSummary {
  id: string;
  name: string;
  startingTotal: number;
  retirementAge: number;
  totalTaxesPaidReal: number;
  portfolioTaxesPaidReal: number;
  guaranteedIncomeTaxesPaidReal: number;
  avgEffectiveTaxRatePct: number;
  endingTotalReal: number;
  endingTotalNominal: number;
  depletedAge: number | null;
  yearOneTaxReal: number;
  yearOneGuaranteedReal: number;
  yearOneDrawReal: number;
  result: PostRetirementResult;
}

export interface HouseholdPostRetirementYearPartnerSnapshot {
  id: string;
  name: string;
  age: number;
  guaranteedIncomeReal: number;
  totalDrawReal: number;
  estimatedTaxReal: number;
  effectiveTaxRatePct: number;
  endingTotalReal: number;
}

export interface HouseholdPostRetirementYearRow {
  calendarYear: number;
  combinedAfterTaxSpendReal: number;
  combinedGuaranteedIncomeReal: number;
  combinedTotalDrawReal: number;
  combinedTaxReal: number;
  combinedEffectiveTaxPct: number;
  combinedEndingTotalReal: number;
  partners: HouseholdPostRetirementYearPartnerSnapshot[];
}

export interface HouseholdPostRetirementResult {
  partners: HouseholdPartnerResultSummary[];
  rows: HouseholdPostRetirementYearRow[];
  combinedStartingTotal: number;
  combinedTaxesPaidReal: number;
  combinedPortfolioTaxesPaidReal: number;
  combinedGuaranteedIncomeTaxesPaidReal: number;
  combinedAvgEffectiveTaxRatePct: number;
  combinedEndingTotalReal: number;
  combinedEndingTotalNominal: number;
  yearOneCombinedTaxReal: number;
}

/**
 * Simulates each household member independently under individual 2026 Canadian
 * progressive tax brackets & OAS clawback thresholds, then aggregates both
 * individual impacts and combined household totals by calendar year.
 */
export function simulateHouseholdPostRetirement(
  partnerInputs: readonly HouseholdPartnerInput[],
): HouseholdPostRetirementResult {
  const partners: HouseholdPartnerResultSummary[] = partnerInputs.map((p) => {
    const res = runPostRetirementSimulation(p.inputs);
    const startingTotal = sumBuckets(p.inputs.startingBalances);
    const first = res.rows[0];
    return {
      id: p.id,
      name: p.name,
      startingTotal: round2(startingTotal),
      retirementAge: p.inputs.retirementAge,
      totalTaxesPaidReal: res.totalTaxesPaidReal,
      portfolioTaxesPaidReal: res.portfolioTaxesPaidReal,
      guaranteedIncomeTaxesPaidReal: res.guaranteedIncomeTaxesPaidReal,
      avgEffectiveTaxRatePct: res.avgEffectiveTaxRatePct,
      endingTotalReal: res.endingTotalReal,
      endingTotalNominal: res.endingTotalNominal,
      depletedAge: res.depletedAge,
      yearOneTaxReal: first?.estimatedTaxReal ?? 0,
      yearOneGuaranteedReal: first?.guaranteedIncomeReal ?? 0,
      yearOneDrawReal: first?.totalDrawReal ?? 0,
      result: res,
    };
  });

  const yearsSet = new Set<number>();
  for (const p of partners) {
    for (const r of p.result.rows) {
      yearsSet.add(r.calendarYear);
    }
  }
  const sortedYears = Array.from(yearsSet).sort((a, b) => a - b);

  const rows: HouseholdPostRetirementYearRow[] = sortedYears.map((calendarYear) => {
    let combinedAfterTaxSpendReal = 0;
    let combinedGuaranteedIncomeReal = 0;
    let combinedTotalDrawReal = 0;
    let combinedTaxReal = 0;
    let combinedEndingTotalReal = 0;
    let combinedTaxableIncomeReal = 0;
    const snapshots: HouseholdPostRetirementYearPartnerSnapshot[] = [];

    for (const p of partners) {
      const r = p.result.rows.find((row) => row.calendarYear === calendarYear);
      if (!r) continue;
      combinedAfterTaxSpendReal += r.targetAfterTaxSpendingReal;
      combinedGuaranteedIncomeReal += r.guaranteedIncomeReal;
      combinedTotalDrawReal += r.totalDrawReal;
      combinedTaxReal += r.estimatedTaxReal;
      combinedEndingTotalReal += r.endingTotalReal;
      combinedTaxableIncomeReal += r.taxableIncomeReal;
      snapshots.push({
        id: p.id,
        name: p.name,
        age: r.age,
        guaranteedIncomeReal: r.guaranteedIncomeReal,
        totalDrawReal: r.totalDrawReal,
        estimatedTaxReal: r.estimatedTaxReal,
        effectiveTaxRatePct: r.effectiveTaxRatePct,
        endingTotalReal: r.endingTotalReal,
      });
    }

    return {
      calendarYear,
      combinedAfterTaxSpendReal: round2(combinedAfterTaxSpendReal),
      combinedGuaranteedIncomeReal: round2(combinedGuaranteedIncomeReal),
      combinedTotalDrawReal: round2(combinedTotalDrawReal),
      combinedTaxReal: round2(combinedTaxReal),
      combinedEffectiveTaxPct:
        combinedTaxableIncomeReal > 0
          ? round2((combinedTaxReal / combinedTaxableIncomeReal) * 100)
          : 0,
      combinedEndingTotalReal: round2(combinedEndingTotalReal),
      partners: snapshots,
    };
  });

  const combinedStartingTotal = round2(partners.reduce((s, p) => s + p.startingTotal, 0));
  const combinedTaxesPaidReal = round2(partners.reduce((s, p) => s + p.totalTaxesPaidReal, 0));
  const combinedPortfolioTaxesPaidReal = round2(
    partners.reduce((s, p) => s + p.portfolioTaxesPaidReal, 0),
  );
  const combinedGuaranteedIncomeTaxesPaidReal = round2(
    partners.reduce((s, p) => s + p.guaranteedIncomeTaxesPaidReal, 0),
  );
  const combinedEndingTotalReal = round2(partners.reduce((s, p) => s + p.endingTotalReal, 0));
  const combinedEndingTotalNominal = round2(
    partners.reduce((s, p) => s + p.endingTotalNominal, 0),
  );
  const weightedTaxRateDenom = partners.reduce(
    (s, p) => s + (p.avgEffectiveTaxRatePct > 0 ? p.totalTaxesPaidReal / (p.avgEffectiveTaxRatePct / 100) : 0),
    0,
  );
  const combinedAvgEffectiveTaxRatePct =
    weightedTaxRateDenom > 0 ? round2((combinedTaxesPaidReal / weightedTaxRateDenom) * 100) : 0;

  return {
    partners,
    rows,
    combinedStartingTotal,
    combinedTaxesPaidReal,
    combinedPortfolioTaxesPaidReal,
    combinedGuaranteedIncomeTaxesPaidReal,
    combinedAvgEffectiveTaxRatePct,
    combinedEndingTotalReal,
    combinedEndingTotalNominal,
    yearOneCombinedTaxReal: rows[0]?.combinedTaxReal ?? 0,
  };
}
