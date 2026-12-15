import type { PayFrequency, SalaryDeduction } from '../types/finance';

export interface PayrollCalculationInput {
  province: string;
  payFrequency: PayFrequency;
  grossPerPay: number;
  /** Optional pre-tax deductions per paycheque (e.g., RRSP / RPP employee contribution). */
  preTaxDeductionsPerPay?: number;
}

export interface CalculatedPayrollDeduction {
  id: string;
  label: string;
  kind: Extract<SalaryDeduction['kind'], 'tax' | 'statutory'>;
  amount: number;
}

export interface PayrollCalculationResult {
  province: string;
  payFrequency: PayFrequency;
  periodsPerYear: number;
  grossPerPay: number;
  annualGross: number;
  federalTax: number;
  provincialTax: number;
  pensionPlan: number;
  pensionLabel: string;
  ei: number;
  qpip: number;
  totalStatutoryAndTax: number;
  netPerPay: number;
  effectiveTaxRatePct: number;
  deductions: CalculatedPayrollDeduction[];
}

interface TaxBracket {
  upTo: number;
  rate: number;
}

interface ProvincialTaxConfig {
  name: string;
  bpa: number;
  lowestRate: number;
  brackets: TaxBracket[];
  surtax?: Array<{ threshold: number; rate: number }>;
}

const PAY_PERIODS_PER_YEAR: Record<PayFrequency, number> = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
};

// 2026 Federal brackets & credits (CRA)
const FEDERAL_BRACKETS_2026: TaxBracket[] = [
  { upTo: 58_523, rate: 0.14 },
  { upTo: 117_045, rate: 0.205 },
  { upTo: 181_440, rate: 0.26 },
  { upTo: 258_482, rate: 0.29 },
  { upTo: Infinity, rate: 0.33 },
];
const FEDERAL_BPA_MAX_2026 = 16_452;
const FEDERAL_BPA_MIN_2026 = 14_829;
const FEDERAL_BPA_PHASEOUT_START_2026 = 181_440;
const FEDERAL_BPA_PHASEOUT_END_2026 = 258_482;
const CANADA_EMPLOYMENT_AMOUNT_2026 = 1_501;
const QUEBEC_FEDERAL_ABATEMENT_RATE = 0.165;

// 2026 CPP / QPP / EI / QPIP constants
const PENSION_BASIC_EXEMPTION_2026 = 3_500;
const PENSION_YMPE_2026 = 74_600;
const PENSION_YAMPE_2026 = 85_000;
const PENSION_TIER2_RATE_2026 = 0.04;

const CPP_BASE_RATE_2026 = 0.0495;
const CPP_ENHANCED_RATE_2026 = 0.01;
const QPP_BASE_RATE_2026 = 0.053;
const QPP_ENHANCED_RATE_2026 = 0.01;

const EI_MAX_INSURABLE_2026 = 68_900;
const EI_RATE_ROC_2026 = 0.0163;
const EI_RATE_QC_2026 = 0.013;

const QPIP_MAX_INSURABLE_2026 = 103_000;
const QPIP_RATE_QC_2026 = 0.0043;

// 2026 Provincial & Territorial brackets
const PROVINCIAL_CONFIGS_2026: Record<string, ProvincialTaxConfig> = {
  QC: {
    name: 'Quebec',
    bpa: 18_952,
    lowestRate: 0.14,
    brackets: [
      { upTo: 54_345, rate: 0.14 },
      { upTo: 108_680, rate: 0.19 },
      { upTo: 132_245, rate: 0.24 },
      { upTo: Infinity, rate: 0.2575 },
    ],
  },
  ON: {
    name: 'Ontario',
    bpa: 12_989,
    lowestRate: 0.0505,
    brackets: [
      { upTo: 53_891, rate: 0.0505 },
      { upTo: 107_785, rate: 0.0915 },
      { upTo: 150_000, rate: 0.1116 },
      { upTo: 220_000, rate: 0.1216 },
      { upTo: Infinity, rate: 0.1316 },
    ],
    surtax: [
      { threshold: 5_818, rate: 0.2 },
      { threshold: 7_446, rate: 0.36 },
    ],
  },
  BC: {
    name: 'British Columbia',
    bpa: 13_216,
    lowestRate: 0.0506,
    brackets: [
      { upTo: 50_363, rate: 0.0506 },
      { upTo: 100_728, rate: 0.077 },
      { upTo: 115_648, rate: 0.105 },
      { upTo: 140_430, rate: 0.1229 },
      { upTo: 190_405, rate: 0.147 },
      { upTo: 265_545, rate: 0.168 },
      { upTo: Infinity, rate: 0.205 },
    ],
  },
  AB: {
    name: 'Alberta',
    bpa: 22_769,
    lowestRate: 0.08,
    brackets: [
      { upTo: 61_200, rate: 0.08 },
      { upTo: 154_259, rate: 0.1 },
      { upTo: 185_111, rate: 0.12 },
      { upTo: 246_813, rate: 0.13 },
      { upTo: 370_220, rate: 0.14 },
      { upTo: Infinity, rate: 0.15 },
    ],
  },
  MB: {
    name: 'Manitoba',
    bpa: 16_206,
    lowestRate: 0.108,
    brackets: [
      { upTo: 47_564, rate: 0.108 },
      { upTo: 101_200, rate: 0.1275 },
      { upTo: Infinity, rate: 0.174 },
    ],
  },
  SK: {
    name: 'Saskatchewan',
    bpa: 19_491,
    lowestRate: 0.105,
    brackets: [
      { upTo: 54_532, rate: 0.105 },
      { upTo: 155_805, rate: 0.125 },
      { upTo: Infinity, rate: 0.145 },
    ],
  },
  NS: {
    name: 'Nova Scotia',
    bpa: 11_744,
    lowestRate: 0.0879,
    brackets: [
      { upTo: 30_507, rate: 0.0879 },
      { upTo: 61_015, rate: 0.1495 },
      { upTo: 95_883, rate: 0.1667 },
      { upTo: 154_650, rate: 0.175 },
      { upTo: Infinity, rate: 0.21 },
    ],
  },
  NB: {
    name: 'New Brunswick',
    bpa: 13_664,
    lowestRate: 0.094,
    brackets: [
      { upTo: 52_333, rate: 0.094 },
      { upTo: 104_666, rate: 0.14 },
      { upTo: 190_060, rate: 0.16 },
      { upTo: Infinity, rate: 0.195 },
    ],
  },
  NL: {
    name: 'Newfoundland & Labrador',
    bpa: 11_292,
    lowestRate: 0.087,
    brackets: [
      { upTo: 44_929, rate: 0.087 },
      { upTo: 89_858, rate: 0.145 },
      { upTo: 160_498, rate: 0.158 },
      { upTo: 224_697, rate: 0.178 },
      { upTo: 287_244, rate: 0.198 },
      { upTo: 574_488, rate: 0.208 },
      { upTo: 1_148_976, rate: 0.213 },
      { upTo: Infinity, rate: 0.218 },
    ],
  },
  PE: {
    name: 'Prince Edward Island',
    bpa: 14_650,
    lowestRate: 0.095,
    brackets: [
      { upTo: 33_964, rate: 0.095 },
      { upTo: 65_820, rate: 0.1347 },
      { upTo: 106_890, rate: 0.166 },
      { upTo: 142_250, rate: 0.1762 },
      { upTo: Infinity, rate: 0.19 },
    ],
  },
  YT: {
    name: 'Yukon',
    bpa: 16_452,
    lowestRate: 0.064,
    brackets: [
      { upTo: 58_523, rate: 0.064 },
      { upTo: 117_045, rate: 0.09 },
      { upTo: 181_440, rate: 0.109 },
      { upTo: 500_000, rate: 0.128 },
      { upTo: Infinity, rate: 0.15 },
    ],
  },
  NT: {
    name: 'Northwest Territories',
    bpa: 18_198,
    lowestRate: 0.059,
    brackets: [
      { upTo: 53_003, rate: 0.059 },
      { upTo: 106_009, rate: 0.086 },
      { upTo: 172_346, rate: 0.122 },
      { upTo: Infinity, rate: 0.1405 },
    ],
  },
  NU: {
    name: 'Nunavut',
    bpa: 19_659,
    lowestRate: 0.04,
    brackets: [
      { upTo: 55_801, rate: 0.04 },
      { upTo: 111_602, rate: 0.07 },
      { upTo: 181_439, rate: 0.09 },
      { upTo: Infinity, rate: 0.115 },
    ],
  },
};

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function applyProgressiveBrackets(taxableIncome: number, brackets: TaxBracket[]): number {
  if (taxableIncome <= 0) return 0;
  let tax = 0;
  let prevCap = 0;
  for (const bracket of brackets) {
    if (taxableIncome <= prevCap) break;
    const slice = Math.min(taxableIncome, bracket.upTo) - prevCap;
    tax += slice * bracket.rate;
    prevCap = bracket.upTo;
  }
  return tax;
}

function computeFederalBpa(netIncome: number): number {
  if (netIncome <= FEDERAL_BPA_PHASEOUT_START_2026) return FEDERAL_BPA_MAX_2026;
  if (netIncome >= FEDERAL_BPA_PHASEOUT_END_2026) return FEDERAL_BPA_MIN_2026;
  const ratio =
    (netIncome - FEDERAL_BPA_PHASEOUT_START_2026) /
    (FEDERAL_BPA_PHASEOUT_END_2026 - FEDERAL_BPA_PHASEOUT_START_2026);
  return FEDERAL_BPA_MAX_2026 - ratio * (FEDERAL_BPA_MAX_2026 - FEDERAL_BPA_MIN_2026);
}

/**
 * Computes estimated 2026 Canadian federal & provincial payroll taxes and
 * statutory deductions (QPP/CPP + Tier 2, EI, and QPIP for Quebec).
 */
export function calculatePayrollDeductions(
  input: PayrollCalculationInput,
): PayrollCalculationResult {
  const province = (input.province || 'QC').toUpperCase();
  const periodsPerYear = PAY_PERIODS_PER_YEAR[input.payFrequency] ?? 26;
  const grossPerPay = Math.max(0, Number(input.grossPerPay) || 0);
  const preTaxPerPay = Math.max(0, Number(input.preTaxDeductionsPerPay) || 0);
  const annualGross = grossPerPay * periodsPerYear;
  const annualPreTax = preTaxPerPay * periodsPerYear;

  const isQuebec = province === 'QC';
  const provConfig = PROVINCIAL_CONFIGS_2026[province] ?? PROVINCIAL_CONFIGS_2026.QC;

  // 1. Pension Plan (QPP in QC, CPP elsewhere)
  const pensionableTier1 = Math.max(
    0,
    Math.min(annualGross, PENSION_YMPE_2026) - PENSION_BASIC_EXEMPTION_2026,
  );
  const pensionableTier2 = Math.max(
    0,
    Math.min(annualGross, PENSION_YAMPE_2026) - PENSION_YMPE_2026,
  );
  const basePensionRate = isQuebec ? QPP_BASE_RATE_2026 : CPP_BASE_RATE_2026;
  const enhancedPensionRate = isQuebec ? QPP_ENHANCED_RATE_2026 : CPP_ENHANCED_RATE_2026;

  const annualBasePension = pensionableTier1 * basePensionRate;
  const annualEnhancedPension =
    pensionableTier1 * enhancedPensionRate + pensionableTier2 * PENSION_TIER2_RATE_2026;
  const annualTotalPension = annualBasePension + annualEnhancedPension;

  // 2. Employment Insurance (EI)
  const eiInsurable = Math.min(annualGross, EI_MAX_INSURABLE_2026);
  const eiRate = isQuebec ? EI_RATE_QC_2026 : EI_RATE_ROC_2026;
  const annualEi = eiInsurable * eiRate;

  // 3. Quebec Parental Insurance Plan (QPIP / RQAP)
  const qpipInsurable = isQuebec ? Math.min(annualGross, QPIP_MAX_INSURABLE_2026) : 0;
  const annualQpip = qpipInsurable * QPIP_RATE_QC_2026;

  // 4. Taxable Income (enhanced QPP/CPP & pre-tax deductions reduce taxable income)
  const annualTaxableIncome = Math.max(0, annualGross - annualEnhancedPension - annualPreTax);

  // 5. Federal Income Tax
  const fedBpa = computeFederalBpa(annualTaxableIncome);
  const fedEmploymentCredit = Math.min(annualGross, CANADA_EMPLOYMENT_AMOUNT_2026);
  const fedCreditsBase =
    fedBpa + annualBasePension + annualEi + annualQpip + fedEmploymentCredit;
  const rawFederalTax = applyProgressiveBrackets(annualTaxableIncome, FEDERAL_BRACKETS_2026);
  const basicFederalTax = Math.max(0, rawFederalTax - fedCreditsBase * 0.14);
  const annualFederalTax = isQuebec
    ? basicFederalTax * (1 - QUEBEC_FEDERAL_ABATEMENT_RATE)
    : basicFederalTax;

  // 6. Provincial Income Tax
  const rawProvTax = applyProgressiveBrackets(annualTaxableIncome, provConfig.brackets);
  const provCreditsBase = provConfig.bpa + annualBasePension + annualEi + annualQpip;
  let annualProvincialTax = Math.max(0, rawProvTax - provCreditsBase * provConfig.lowestRate);

  if (provConfig.surtax && annualProvincialTax > 0) {
    let surtax = 0;
    for (const tier of provConfig.surtax) {
      if (annualProvincialTax > tier.threshold) {
        surtax += (annualProvincialTax - tier.threshold) * tier.rate;
      }
    }
    annualProvincialTax += surtax;
  }

  // Convert back to per-paycheque amounts
  const federalTax = round2(annualFederalTax / periodsPerYear);
  const provincialTax = round2(annualProvincialTax / periodsPerYear);
  const pensionPlan = round2(annualTotalPension / periodsPerYear);
  const ei = round2(annualEi / periodsPerYear);
  const qpip = round2(annualQpip / periodsPerYear);

  const pensionLabel = isQuebec ? 'QPP (RRQ)' : 'CPP';
  const deductions: CalculatedPayrollDeduction[] = [
    {
      id: 'ded-fed-tax',
      label: 'Federal Income Tax',
      kind: 'tax',
      amount: federalTax,
    },
    {
      id: 'ded-prov-tax',
      label: `${provConfig.name} Provincial Tax`,
      kind: 'tax',
      amount: provincialTax,
    },
    {
      id: 'ded-pension',
      label: pensionLabel,
      kind: 'statutory',
      amount: pensionPlan,
    },
    {
      id: 'ded-ei',
      label: isQuebec ? 'EI (Assurance-emploi)' : 'EI (Employment Insurance)',
      kind: 'statutory',
      amount: ei,
    },
  ];

  if (isQuebec) {
    deductions.push({
      id: 'ded-qpip',
      label: 'QPIP (RQAP)',
      kind: 'statutory',
      amount: qpip,
    });
  }

  const totalStatutoryAndTax = round2(federalTax + provincialTax + pensionPlan + ei + qpip);
  const netPerPay = round2(Math.max(0, grossPerPay - totalStatutoryAndTax - preTaxPerPay));
  const effectiveTaxRatePct =
    grossPerPay > 0 ? round2((totalStatutoryAndTax / grossPerPay) * 100) : 0;

  return {
    province,
    payFrequency: input.payFrequency,
    periodsPerYear,
    grossPerPay: round2(grossPerPay),
    annualGross: round2(annualGross),
    federalTax,
    provincialTax,
    pensionPlan,
    pensionLabel,
    ei,
    qpip,
    totalStatutoryAndTax,
    netPerPay,
    effectiveTaxRatePct,
    deductions,
  };
}

export interface AnnualIncomeTaxResult {
  province: string;
  taxableIncome: number;
  federalTax: number;
  provincialTax: number;
  totalTax: number;
  effectiveRatePct: number;
  marginalRatePct: number;
}

function getMarginalRate(taxableIncome: number, brackets: TaxBracket[]): number {
  if (taxableIncome <= 0) return 0;
  for (const bracket of brackets) {
    if (taxableIncome <= bracket.upTo) {
      return bracket.rate;
    }
  }
  return brackets[brackets.length - 1]?.rate ?? 0;
}

/**
 * Estimates annual Federal + Provincial income tax on retirement / passive income
 * (no CPP/QPP/EI/QPIP payroll contributions or employment amount).
 * Applies the 16.5% Quebec federal tax abatement when province === 'QC'.
 */
export function estimateAnnualIncomeTax(
  taxableIncomeCad: number,
  province = 'QC',
): AnnualIncomeTaxResult {
  const normalizedProv = province.trim().toUpperCase() || 'QC';
  const isQuebec = normalizedProv === 'QC';
  const provConfig = PROVINCIAL_CONFIGS_2026[normalizedProv] ?? PROVINCIAL_CONFIGS_2026.QC;
  const income = Math.max(0, taxableIncomeCad);

  if (income <= 0) {
    return {
      province: normalizedProv,
      taxableIncome: 0,
      federalTax: 0,
      provincialTax: 0,
      totalTax: 0,
      effectiveRatePct: 0,
      marginalRatePct: 0,
    };
  }

  // Federal income tax (BPA only, minus Quebec 16.5% abatement)
  const fedBpa = computeFederalBpa(income);
  const rawFederalTax = applyProgressiveBrackets(income, FEDERAL_BRACKETS_2026);
  const basicFederalTax = Math.max(0, rawFederalTax - fedBpa * 0.14);
  const annualFederalTax = isQuebec
    ? basicFederalTax * (1 - QUEBEC_FEDERAL_ABATEMENT_RATE)
    : basicFederalTax;

  // Provincial income tax (BPA only + optional surtax)
  const rawProvTax = applyProgressiveBrackets(income, provConfig.brackets);
  let annualProvincialTax = Math.max(0, rawProvTax - provConfig.bpa * provConfig.lowestRate);

  if (provConfig.surtax && annualProvincialTax > 0) {
    let surtax = 0;
    for (const tier of provConfig.surtax) {
      if (annualProvincialTax > tier.threshold) {
        surtax += (annualProvincialTax - tier.threshold) * tier.rate;
      }
    }
    annualProvincialTax += surtax;
  }

  const federalTax = round2(annualFederalTax);
  const provincialTax = round2(annualProvincialTax);
  const totalTax = round2(federalTax + provincialTax);
  const effectiveRatePct = round2((totalTax / income) * 100);

  const fedMarginal =
    income > fedBpa
      ? getMarginalRate(income, FEDERAL_BRACKETS_2026) *
        (isQuebec ? 1 - QUEBEC_FEDERAL_ABATEMENT_RATE : 1)
      : 0;
  const provMarginal =
    income > provConfig.bpa ? getMarginalRate(income, provConfig.brackets) : 0;
  const marginalRatePct = round2((fedMarginal + provMarginal) * 100);

  return {
    province: normalizedProv,
    taxableIncome: round2(income),
    federalTax,
    provincialTax,
    totalTax,
    effectiveRatePct,
    marginalRatePct,
  };
}
