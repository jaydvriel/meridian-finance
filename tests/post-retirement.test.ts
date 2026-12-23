import { describe, expect, it } from 'vitest';
import { estimateAnnualIncomeTax } from '../shared/src/analytics/payrollTax';
import {
  getPensionLabel,
  runPostRetirementSimulation,
  simulateHouseholdPostRetirement,
  splitTotalByProportions,
  type PostRetirementInputs,
} from '../shared/src/simulation/postRetirement';

function baseInputs(overrides: Partial<PostRetirementInputs> = {}): PostRetirementInputs {
  return {
    startingBalances: {
      tfsa: 200_000,
      rrsp: 300_000,
      nonReg: 200_000,
      cash: 50_000,
    },
    retirementAge: 60,
    planUntilAge: 90,
    monthlySpendingCad: 4_000,
    slowGoAge: 75,
    slowGoPct: 85,
    noGoAge: 85,
    noGoPct: 75,
    noGoHealthcareMonthly: 0,
    qppMonthly: 900,
    qppStartAge: 65,
    oasMonthly: 720,
    oasStartAge: 65,
    pensionMonthly: 0,
    pensionStartAge: 65,
    expectedReturnPct: 5.0,
    cashReturnPct: 2.5,
    inflationPct: 2.1,
    withdrawalOrder: 'balanced',
    taxMode: 'quebec_auto',
    customTaxRatePct: 15,
    nonRegInclusionPct: 50,
    startCalendarYear: 2026,
    ...overrides,
  };
}

describe('Quebec Post-Retirement Tax & Drawdown Engine', () => {
  it('computes 2026 Quebec + Federal tax with 16.5% abatement and $0 below BPA', () => {
    expect(estimateAnnualIncomeTax(0, 'QC').totalTax).toBe(0);
    expect(estimateAnnualIncomeTax(15_000, 'QC').totalTax).toBe(0);

    const qcTax = estimateAnnualIncomeTax(60_000, 'QC');
    const onTax = estimateAnnualIncomeTax(60_000, 'ON');

    expect(qcTax.federalTax).toBeGreaterThan(0);
    expect(qcTax.provincialTax).toBeGreaterThan(0);
    expect(qcTax.totalTax).toBeCloseTo(qcTax.federalTax + qcTax.provincialTax, 2);
    // Quebec federal tax includes the 16.5% abatement so federalTax is lower than Ontario at same income
    expect(qcTax.federalTax).toBeLessThan(onTax.federalTax);
    expect(qcTax.effectiveRatePct).toBeGreaterThan(10);
    expect(qcTax.effectiveRatePct).toBeLessThan(35);
  });

  it('splits total nest egg by live account proportions', () => {
    const split = splitTotalByProportions(1_000_000, {
      tfsa: 25,
      rrsp: 50,
      nonReg: 15,
      cash: 10,
    });
    expect(split.tfsa).toBe(250_000);
    expect(split.rrsp).toBe(500_000);
    expect(split.nonReg).toBe(150_000);
    expect(split.cash).toBe(100_000);
  });

  it('turns on QPP, OAS, and Other Pension at their exact separate start ages', () => {
    const result = runPostRetirementSimulation(
      baseInputs({
        qppMonthly: 1000,
        qppStartAge: 62,
        oasMonthly: 700,
        oasStartAge: 67,
        pensionMonthly: 500,
        pensionStartAge: 60,
      }),
    );

    const age61 = result.rows.find((r) => r.age === 61)!;
    const age62 = result.rows.find((r) => r.age === 62)!;
    const age66 = result.rows.find((r) => r.age === 66)!;
    const age67 = result.rows.find((r) => r.age === 67)!;

    expect(age61.pensionReal).toBe(6000);
    expect(age61.qppReal).toBe(0);
    expect(age62.qppReal).toBe(12000);
    expect(age66.oasReal).toBe(0);
    expect(age67.oasReal).toBe(8400);
  });

  it('scales spending through Go-Go, Slow-Go, and No-Go phases with healthcare add-on', () => {
    const result = runPostRetirementSimulation(
      baseInputs({
        monthlySpendingCad: 4000,
        slowGoAge: 75,
        slowGoPct: 85,
        noGoAge: 85,
        noGoPct: 75,
        noGoHealthcareMonthly: 500,
      }),
    );

    const goGo = result.rows.find((r) => r.age === 65)!;
    const slowGo = result.rows.find((r) => r.age === 75)!;
    const noGo = result.rows.find((r) => r.age === 85)!;

    expect(goGo.phase).toBe('go_go');
    expect(goGo.targetAfterTaxSpendingReal).toBeCloseTo(48_000, 1);

    expect(slowGo.phase).toBe('slow_go');
    expect(slowGo.targetAfterTaxSpendingReal).toBeCloseTo(48_000 * 0.85, 1);

    expect(noGo.phase).toBe('no_go');
    expect(noGo.targetAfterTaxSpendingReal).toBeCloseTo(48_000 * 0.75 + 6_000, 1);
  });

  it('preserves TFSA last and charges less early tax under non_reg_first than rrsp_first', () => {
    const rrspFirst = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 200_000, rrsp: 300_000, nonReg: 200_000, cash: 0 },
        monthlySpendingCad: 6000,
        withdrawalOrder: 'rrsp_first',
      }),
    );
    const nonRegFirst = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 200_000, rrsp: 300_000, nonReg: 200_000, cash: 0 },
        monthlySpendingCad: 6000,
        withdrawalOrder: 'non_reg_first',
      }),
    );

    // Year 0: RRSP-first drains RRSP and keeps TFSA untouched
    expect(rrspFirst.rows[0].drawRrspReal).toBeGreaterThan(0);
    expect(rrspFirst.rows[0].drawTfsaReal).toBe(0);

    // Year 0: Non-Reg-first drains Non-Reg and keeps TFSA untouched
    expect(nonRegFirst.rows[0].drawNonRegReal).toBeGreaterThan(0);
    expect(nonRegFirst.rows[0].drawTfsaReal).toBe(0);

    // RRSP-first produces higher Year-0 tax than Non-Reg-first (100% taxable vs 50% inclusion)
    expect(rrspFirst.rows[0].estimatedTaxReal).toBeGreaterThan(nonRegFirst.rows[0].estimatedTaxReal);
  });

  it('detects depletion age when spending exceeds sustainable returns', () => {
    const result = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 50_000, rrsp: 50_000, nonReg: 0, cash: 0 },
        monthlySpendingCad: 5000,
        qppMonthly: 0,
        oasMonthly: 0,
        pensionMonthly: 0,
        expectedReturnPct: 2.0,
      }),
    );

    expect(result.depletedAge).not.toBeNull();
    expect(result.depletedAge!).toBeLessThan(65);
    expect(result.endingTotalReal).toBe(0);
  });

  it('supports multiple categorized pensions with optional endAge and inflation indexing', () => {
    const result = runPostRetirementSimulation(
      baseInputs({
        retirementAge: 60,
        qppMonthly: 0,
        oasMonthly: 0,
        pensionMonthly: 0,
        inflationPct: 2.0,
        additionalPensions: [
          {
            id: 'p-rregop',
            name: 'RREGOP',
            category: 'rregop',
            monthlyAmount: 2000,
            startAge: 60,
            indexed: true,
          },
          {
            id: 'p-bridge',
            name: 'Bridge Benefit',
            category: 'employer_db',
            monthlyAmount: 500,
            startAge: 60,
            endAge: 64,
            indexed: true,
          },
          {
            id: 'p-annuity',
            name: 'Fixed Annuity',
            category: 'annuity',
            monthlyAmount: 1000,
            startAge: 60,
            indexed: false,
          },
        ],
      }),
    );

    const age60 = result.rows.find((r) => r.age === 60)!;
    const age64 = result.rows.find((r) => r.age === 64)!;
    const age65 = result.rows.find((r) => r.age === 65)!;

    // Year 0: 24,000 + 6,000 + 12,000 = 42,000
    expect(age60.pensionReal).toBe(42_000);
    // Age 64 (yearIndex 4): bridge still active, unindexed annuity eroded by 1.02^4
    expect(age64.pensionReal).toBeCloseTo(24_000 + 6_000 + 12_000 / Math.pow(1.02, 4), 1);
    // Age 65 (yearIndex 5): bridge ended, only RREGOP + eroded annuity remain
    expect(age65.pensionReal).toBeCloseTo(24_000 + 12_000 / Math.pow(1.02, 5), 1);
  });

  it('returns dynamic province, QPP/CPP pensionLabel, and non-QC provincial taxes for ON, BC, and AB', () => {
    expect(getPensionLabel()).toBe('QPP (RRQ)');
    expect(getPensionLabel('QC')).toBe('QPP (RRQ)');
    expect(getPensionLabel('ON')).toBe('CPP');
    expect(getPensionLabel('BC')).toBe('CPP');
    expect(getPensionLabel('AB')).toBe('CPP');
    expect(getPensionLabel('NS')).toBe('CPP');

    const sharedScenario: Partial<PostRetirementInputs> = {
      startingBalances: { tfsa: 0, rrsp: 1_500_000, nonReg: 0, cash: 0 },
      monthlySpendingCad: 4_000,
      qppMonthly: 0,
      oasMonthly: 0,
      pensionMonthly: 0,
      withdrawalOrder: 'rrsp_first',
      taxMode: 'quebec_auto',
    };

    const defaultRes = runPostRetirementSimulation(baseInputs(sharedScenario));
    const qcRes = runPostRetirementSimulation(baseInputs({ ...sharedScenario, province: 'QC' }));
    const onRes = runPostRetirementSimulation(baseInputs({ ...sharedScenario, province: 'ON' }));
    const bcRes = runPostRetirementSimulation(baseInputs({ ...sharedScenario, province: 'BC' }));
    const abRes = runPostRetirementSimulation(baseInputs({ ...sharedScenario, province: 'AB' }));

    expect(defaultRes.province).toBe('QC');
    expect(defaultRes.pensionLabel).toBe('QPP (RRQ)');
    expect(qcRes.province).toBe('QC');
    expect(qcRes.pensionLabel).toBe('QPP (RRQ)');
    expect(onRes.province).toBe('ON');
    expect(onRes.pensionLabel).toBe('CPP');
    expect(bcRes.province).toBe('BC');
    expect(bcRes.pensionLabel).toBe('CPP');
    expect(abRes.province).toBe('AB');
    expect(abRes.pensionLabel).toBe('CPP');

    // Year-0 estimated tax aligns with estimateAnnualIncomeTax for each province
    for (const [prov, res] of [
      ['QC', qcRes],
      ['ON', onRes],
      ['BC', bcRes],
      ['AB', abRes],
    ] as const) {
      const expectedYear0Tax = estimateAnnualIncomeTax(res.rows[0].taxableIncomeReal, prov).totalTax;
      expect(res.rows[0].estimatedTaxReal).toBeCloseTo(expectedYear0Tax, 1);
    }

    // ON, BC, and AB have materially lower income tax than QC at ~$75k RRSP drawdown
    expect(onRes.rows[0].estimatedTaxReal).toBeLessThan(qcRes.rows[0].estimatedTaxReal);
    expect(bcRes.rows[0].estimatedTaxReal).toBeLessThan(qcRes.rows[0].estimatedTaxReal);
    expect(abRes.rows[0].estimatedTaxReal).toBeLessThan(qcRes.rows[0].estimatedTaxReal);
    expect(onRes.totalTaxesPaidReal).toBeLessThan(qcRes.totalTaxesPaidReal);
    expect(bcRes.totalTaxesPaidReal).toBeLessThan(qcRes.totalTaxesPaidReal);
    expect(abRes.totalTaxesPaidReal).toBeLessThan(qcRes.totalTaxesPaidReal);

    // Lower tax provinces preserve more ending capital
    expect(onRes.endingTotalReal).toBeGreaterThan(qcRes.endingTotalReal);
    expect(bcRes.endingTotalReal).toBeGreaterThan(qcRes.endingTotalReal);

    // Custom flat mode still emits dynamic province & pensionLabel while honoring customTaxRatePct
    const flatBc = runPostRetirementSimulation(
      baseInputs({
        ...sharedScenario,
        province: 'BC',
        taxMode: 'custom_flat',
        customTaxRatePct: 20,
      }),
    );
    expect(flatBc.province).toBe('BC');
    expect(flatBc.pensionLabel).toBe('CPP');
    expect(flatBc.rows[0].effectiveTaxRatePct).toBe(20);
  });

  it('splits portfolioTaxesPaidReal from guaranteedIncomeTaxesPaidReal so pension/QPP/OAS tax is never misattributed to a small depleted portfolio', () => {
    // Small TFSA-only portfolio ($20k) + large taxable pension ($60k/yr) + QPP + OAS:
    // Portfolio draws are 0% taxable (TFSA) and deplete in year 0, while pensions pay decades of tax.
    const tfsaWithBigPension = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 20_000, rrsp: 0, nonReg: 0, cash: 0 },
        retirementAge: 65,
        planUntilAge: 85,
        monthlySpendingCad: 6_500,
        qppMonthly: 900,
        qppStartAge: 65,
        oasMonthly: 720,
        oasStartAge: 65,
        pensionMonthly: 3_500,
        pensionStartAge: 65,
      }),
    );

    expect(tfsaWithBigPension.depletedAge).toBe(65);
    expect(tfsaWithBigPension.portfolioTaxesPaidReal).toBe(0);
    expect(tfsaWithBigPension.guaranteedIncomeTaxesPaidReal).toBeGreaterThan(50_000);
    expect(tfsaWithBigPension.totalTaxesPaidReal).toBeCloseTo(
      tfsaWithBigPension.portfolioTaxesPaidReal + tfsaWithBigPension.guaranteedIncomeTaxesPaidReal,
      1,
    );

    // RRSP-only portfolio with no guaranteed income: all tax is attributable to portfolio draws.
    const rrspOnly = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 0, rrsp: 600_000, nonReg: 0, cash: 0 },
        retirementAge: 65,
        planUntilAge: 85,
        monthlySpendingCad: 4_000,
        qppMonthly: 0,
        oasMonthly: 0,
        pensionMonthly: 0,
      }),
    );

    expect(rrspOnly.guaranteedIncomeTaxesPaidReal).toBe(0);
    expect(rrspOnly.portfolioTaxesPaidReal).toBeCloseTo(rrspOnly.totalTaxesPaidReal, 1);
    expect(rrspOnly.portfolioTaxesPaidReal).toBeGreaterThan(0);

    // Mixed scenario: both guaranteed income and RRSP draws contribute; sum equals totalTaxesPaidReal
    const mixed = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 0, rrsp: 400_000, nonReg: 0, cash: 0 },
        retirementAge: 65,
        planUntilAge: 85,
        monthlySpendingCad: 5_000,
        qppMonthly: 900,
        qppStartAge: 65,
        oasMonthly: 720,
        oasStartAge: 65,
        pensionMonthly: 1_500,
        pensionStartAge: 65,
      }),
    );

    expect(mixed.guaranteedIncomeTaxesPaidReal).toBeGreaterThan(0);
    expect(mixed.portfolioTaxesPaidReal).toBeGreaterThan(0);
    expect(
      mixed.portfolioTaxesPaidReal + mixed.guaranteedIncomeTaxesPaidReal,
    ).toBeCloseTo(mixed.totalTaxesPaidReal, 0);

    // Household simulation aggregates portfolio vs guaranteed tax splits
    const hh = simulateHouseholdPostRetirement([
      {
        id: 'p1',
        name: 'Partner 1',
        inputs: baseInputs({
          startingBalances: { tfsa: 20_000, rrsp: 0, nonReg: 0, cash: 0 },
          qppMonthly: 900,
          qppStartAge: 65,
          oasMonthly: 720,
          oasStartAge: 65,
          pensionMonthly: 2_500,
          pensionStartAge: 65,
        }),
      },
      {
        id: 'p2',
        name: 'Partner 2',
        inputs: baseInputs({
          startingBalances: { tfsa: 0, rrsp: 400_000, nonReg: 0, cash: 0 },
          qppMonthly: 0,
          oasMonthly: 0,
          pensionMonthly: 0,
        }),
      },
    ]);

    expect(hh.combinedPortfolioTaxesPaidReal).toBeCloseTo(
      hh.partners[0].portfolioTaxesPaidReal + hh.partners[1].portfolioTaxesPaidReal,
      2,
    );
    expect(hh.combinedGuaranteedIncomeTaxesPaidReal).toBeCloseTo(
      hh.partners[0].guaranteedIncomeTaxesPaidReal + hh.partners[1].guaranteedIncomeTaxesPaidReal,
      2,
    );
    expect(
      hh.combinedPortfolioTaxesPaidReal + hh.combinedGuaranteedIncomeTaxesPaidReal,
    ).toBeCloseTo(hh.combinedTaxesPaidReal, 1);
  });

  it('tracks yearOneShortfallReal and firstShortfallAge accurately for funded, year-1 short, and later-short plans', () => {
    // 1. Fully funded plan: no shortfall
    const funded = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 400_000, rrsp: 400_000, nonReg: 200_000, cash: 50_000 },
        monthlySpendingCad: 4_000,
      }),
    );
    expect(funded.firstShortfallAge).toBeNull();
    expect(funded.yearOneShortfallReal).toBe(0);

    // 2. Immediate Year-1 shortfall (tiny portfolio, high spending, no pensions)
    const yearOneShort = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 10_000, rrsp: 0, nonReg: 0, cash: 0 },
        retirementAge: 60,
        planUntilAge: 85,
        monthlySpendingCad: 4_000,
        qppMonthly: 0,
        oasMonthly: 0,
        pensionMonthly: 0,
      }),
    );
    expect(yearOneShort.firstShortfallAge).toBe(60);
    expect(yearOneShort.yearOneShortfallReal).toBeCloseTo(38_000, 0);

    // 3. Funded in Year 1, runs out later
    const laterShort = runPostRetirementSimulation(
      baseInputs({
        startingBalances: { tfsa: 60_000, rrsp: 60_000, nonReg: 0, cash: 0 },
        retirementAge: 60,
        planUntilAge: 85,
        monthlySpendingCad: 5_000,
        qppMonthly: 0,
        oasMonthly: 0,
        pensionMonthly: 0,
        expectedReturnPct: 2.0,
      }),
    );
    expect(laterShort.yearOneShortfallReal).toBe(0);
    expect(laterShort.firstShortfallAge).not.toBeNull();
    expect(laterShort.firstShortfallAge!).toBeGreaterThan(60);
  });
});
