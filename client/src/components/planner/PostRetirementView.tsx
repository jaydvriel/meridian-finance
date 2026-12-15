import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Legend,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  runPostRetirementSimulation,
  type AdditionalPension,
  type PensionCategory,
  type PostRetirementBuckets,
  type PostRetirementInputs,
  type PostRetirementTaxMode,
  type PostRetirementYearRow,
  type SpendingPhase,
  type WithdrawalOrder,
} from '@shared/simulation/postRetirement';
import type { Workspace } from '@shared/types/finance';
import { RetirementRiskCard } from './RetirementRiskCard';
import { InfoTooltip, MoneyText, SegmentedControl, StatusBadge, type SegmentedOption } from '../ui';
import { formatCompactCurrency, formatCurrency, formatPct } from '../../utils/format';

const PENSION_CATEGORY_OPTIONS: ReadonlyArray<{ value: PensionCategory; label: string; defaultName: string }> = [
  { value: 'rregop', label: 'RREGOP / Gov.', defaultName: 'RREGOP' },
  { value: 'employer_db', label: 'Employer DB', defaultName: 'Employer DB Pension' },
  { value: 'employer_dc', label: 'Employer DC', defaultName: 'Employer DC Pension' },
  { value: 'cpp', label: 'CPP', defaultName: 'CPP' },
  { value: 'annuity', label: 'Annuity', defaultName: 'Annuity' },
  { value: 'foreign', label: 'Foreign Pension', defaultName: 'Foreign Pension' },
  { value: 'other', label: 'Other', defaultName: 'Other Pension' },
];

type ValuationMode = 'real' | 'nominal';

const VALUATION_OPTIONS: ReadonlyArray<SegmentedOption<ValuationMode>> = [
  { value: 'real', label: "Real (Today's CAD)" },
  { value: 'nominal', label: 'Nominal CAD' },
];

const WITHDRAWAL_OPTIONS: ReadonlyArray<SegmentedOption<WithdrawalOrder>> = [
  { value: 'rrsp_first', label: 'RRSP-first' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'non_reg_first', label: 'Non-Reg' },
];

const TAX_MODE_OPTIONS: ReadonlyArray<SegmentedOption<PostRetirementTaxMode>> = [
  { value: 'quebec_auto', label: 'Quebec 2026' },
  { value: 'custom_flat', label: 'Custom %' },
];

const RETURN_PRESETS = [
  { label: 'Conservative 4%', value: 4.0 },
  { label: 'Balanced 5%', value: 5.0 },
  { label: 'Growth 6.5%', value: 6.5 },
];

const PHASE_META: Record<SpendingPhase, { label: string; tone: 'positive' | 'benchmark' | 'warning' }> = {
  go_go: { label: 'Go-Go', tone: 'positive' },
  slow_go: { label: 'Slow-Go', tone: 'benchmark' },
  no_go: { label: 'No-Go', tone: 'warning' },
};

export interface PostRetirementViewProps {
  workspace: Workspace;
  defaultBuckets: PostRetirementBuckets;
  defaultRetirementAge: number;
  defaultMonthlySpendingCad: number;
  defaultInflationPct: number;
}

function buildDefaults(
  props: Omit<PostRetirementViewProps, 'workspace'>,
): PostRetirementInputs {
  const retireAge = Math.min(80, Math.max(30, Math.round(props.defaultRetirementAge)));
  return {
    startingBalances: {
      tfsa: Math.max(0, Math.round(props.defaultBuckets.tfsa)),
      rrsp: Math.max(0, Math.round(props.defaultBuckets.rrsp)),
      nonReg: Math.max(0, Math.round(props.defaultBuckets.nonReg)),
      cash: Math.max(0, Math.round(props.defaultBuckets.cash)),
    },
    retirementAge: retireAge,
    planUntilAge: Math.max(retireAge + 25, 90),
    monthlySpendingCad: Math.max(0, Math.round(props.defaultMonthlySpendingCad)),
    slowGoAge: Math.max(retireAge + 5, 75),
    slowGoPct: 85,
    noGoAge: Math.max(retireAge + 10, 85),
    noGoPct: 75,
    noGoHealthcareMonthly: 0,
    qppMonthly: 900,
    qppStartAge: 65,
    oasMonthly: 720,
    oasStartAge: 65,
    pensionMonthly: 0,
    pensionStartAge: 65,
    additionalPensions: [],
    expectedReturnPct: 5.0,
    cashReturnPct: 2.5,
    inflationPct: Math.min(10, Math.max(0, Number(props.defaultInflationPct.toFixed(1)))),
    withdrawalOrder: 'balanced',
    taxMode: 'quebec_auto',
    customTaxRatePct: 15,
    nonRegInclusionPct: 50,
  };
}

function loadSavedInputs(key: string): PostRetirementInputs | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PostRetirementInputs>;
    if (!parsed || !parsed.startingBalances || typeof parsed.monthlySpendingCad !== 'number') {
      return null;
    }
    const existingList = Array.isArray(parsed.additionalPensions) ? parsed.additionalPensions : [];
    const legacyMonthly = typeof parsed.pensionMonthly === 'number' ? parsed.pensionMonthly : 0;
    const legacyStartAge = typeof parsed.pensionStartAge === 'number' ? parsed.pensionStartAge : 65;
    if (legacyMonthly > 0) {
      return {
        ...(parsed as PostRetirementInputs),
        pensionMonthly: 0,
        additionalPensions: [
          {
            id: 'legacy-pension-1',
            name: 'Other Pension',
            category: 'other',
            monthlyAmount: legacyMonthly,
            startAge: legacyStartAge,
            indexed: true,
          },
          ...existingList,
        ],
      };
    }
    return {
      ...(parsed as PostRetirementInputs),
      additionalPensions: existingList,
    };
  } catch {
    return null;
  }
}

interface TooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: PostRetirementYearRow }>;
  valuationMode: ValuationMode;
}

function BucketChartTooltip({ active, payload, valuationMode }: TooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const isReal = valuationMode === 'real';

  return (
    <div className="planner-tooltip">
      <div className="planner-tooltip-header">
        <span>Age {row.age}</span>
        <span>{row.calendarYear}</span>
      </div>
      <div className="planner-tooltip-list">
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-1)' }} />
            TFSA
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.endingTfsaReal : row.endingTfsaNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-2)' }} />
            RRSP / RRIF
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.endingRrspReal : row.endingRrspNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-3)' }} />
            Non-Reg
          </span>
          <span className="planner-tooltip-val">
            <MoneyText
              amount={isReal ? row.endingNonRegReal : row.endingNonRegNominal}
              currency="CAD"
            />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-4)' }} />
            Cash
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.endingCashReal : row.endingCashNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row" style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 4 }}>
          <span className="planner-tooltip-name" style={{ fontWeight: 600 }}>Total</span>
          <span className="planner-tooltip-val" style={{ fontWeight: 600 }}>
            <MoneyText amount={isReal ? row.endingTotalReal : row.endingTotalNominal} currency="CAD" />
          </span>
        </div>
      </div>
    </div>
  );
}

function IncomeMixTooltip({ active, payload, valuationMode }: TooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const isReal = valuationMode === 'real';

  return (
    <div className="planner-tooltip">
      <div className="planner-tooltip-header">
        <span>Age {row.age}</span>
        <span>{PHASE_META[row.phase].label}</span>
      </div>
      <div className="planner-tooltip-list">
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-1)' }} />
            QPP (RRQ)
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.qppReal : row.qppNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-2)' }} />
            OAS (PSV)
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.oasReal : row.oasNominal} currency="CAD" />
          </span>
        </div>
        {row.pensionReal > 0 ? (
          <div className="planner-tooltip-row">
            <span className="planner-tooltip-name">
              <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-3)' }} />
              Pension
            </span>
            <span className="planner-tooltip-val">
              <MoneyText amount={isReal ? row.pensionReal : row.pensionNominal} currency="CAD" />
            </span>
          </div>
        ) : null}
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-4)' }} />
            Portfolio Draw
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.totalDrawReal : row.totalDrawNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row" style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 4 }}>
          <span className="planner-tooltip-name text-negative">
            Est. Tax ({formatPct(row.effectiveTaxRatePct, false, 1)})
          </span>
          <span className="planner-tooltip-val text-negative">
            -<MoneyText amount={isReal ? row.estimatedTaxReal : row.estimatedTaxNominal} currency="CAD" />
          </span>
        </div>
      </div>
    </div>
  );
}

export function PostRetirementView({
  workspace,
  defaultBuckets,
  defaultRetirementAge,
  defaultMonthlySpendingCad,
  defaultInflationPct,
}: PostRetirementViewProps) {
  const storageKey = `meridian-post-retirement:${workspace}`;

  const computedDefaults = useMemo(
    () =>
      buildDefaults({
        defaultBuckets,
        defaultRetirementAge,
        defaultMonthlySpendingCad,
        defaultInflationPct,
      }),
    [defaultBuckets, defaultRetirementAge, defaultMonthlySpendingCad, defaultInflationPct],
  );

  const [inputs, setInputs] = useState<PostRetirementInputs>(() => {
    const saved = loadSavedInputs(storageKey);
    return saved ? { ...computedDefaults, ...saved, startingBalances: { ...computedDefaults.startingBalances, ...saved.startingBalances } } : computedDefaults;
  });

  const [valuationMode, setValuationMode] = useState<ValuationMode>('real');

  // Persist user tweaks per workspace
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(inputs));
    } catch {
      // Ignore storage quota errors
    }
  }, [storageKey, inputs]);

  const updateField = <K extends keyof PostRetirementInputs>(
    key: K,
    value: PostRetirementInputs[K],
  ) => {
    setInputs((prev) => ({ ...prev, [key]: value }));
  };

  const updateBucket = (bucket: keyof PostRetirementBuckets, value: number) => {
    setInputs((prev) => ({
      ...prev,
      startingBalances: {
        ...prev.startingBalances,
        [bucket]: Math.max(0, Math.round(value)),
      },
    }));
  };

  const additionalPensions = inputs.additionalPensions ?? [];
  const totalAdditionalPensionMonthly = additionalPensions.reduce(
    (sum, p) => sum + (Number.isFinite(p.monthlyAmount) ? Math.max(0, p.monthlyAmount) : 0),
    0,
  );

  const addPension = (category: PensionCategory = 'employer_db') => {
    const meta =
      PENSION_CATEGORY_OPTIONS.find((opt) => opt.value === category) ??
      PENSION_CATEGORY_OPTIONS[PENSION_CATEGORY_OPTIONS.length - 1];
    const newItem: AdditionalPension = {
      id: `pension-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: meta.defaultName,
      category: meta.value,
      monthlyAmount: 0,
      startAge: Math.max(50, Math.min(75, inputs.retirementAge)),
      indexed: true,
    };
    setInputs((prev) => ({
      ...prev,
      pensionMonthly: 0,
      additionalPensions: [...(prev.additionalPensions ?? []), newItem],
    }));
  };

  const updatePension = (id: string, patch: Partial<AdditionalPension>) => {
    setInputs((prev) => ({
      ...prev,
      additionalPensions: (prev.additionalPensions ?? []).map((p) =>
        p.id === id ? { ...p, ...patch } : p,
      ),
    }));
  };

  const removePension = (id: string) => {
    setInputs((prev) => ({
      ...prev,
      additionalPensions: (prev.additionalPensions ?? []).filter((p) => p.id !== id),
    }));
  };

  const handleReset = () => {
    setInputs(computedDefaults);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
  };

  const result = useMemo(() => runPostRetirementSimulation(inputs), [inputs]);
  const isReal = valuationMode === 'real';
  const lastsFullPlan = result.depletedAge === null;
  const totalStarting =
    inputs.startingBalances.tfsa +
    inputs.startingBalances.rrsp +
    inputs.startingBalances.nonReg +
    inputs.startingBalances.cash;

  const bucketChartData = useMemo(
    () =>
      result.rows.map((row) => ({
        ...row,
        tfsa: isReal ? row.endingTfsaReal : row.endingTfsaNominal,
        rrsp: isReal ? row.endingRrspReal : row.endingRrspNominal,
        nonReg: isReal ? row.endingNonRegReal : row.endingNonRegNominal,
        cash: isReal ? row.endingCashReal : row.endingCashNominal,
      })),
    [result.rows, isReal],
  );

  const runwayChartWrapRef = useRef<HTMLDivElement | null>(null);
  const lastRunwayMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const runwayBrushDragRef = useRef(false);
  const [runwayDrag, setRunwayDrag] = useState<{
    active: boolean;
    startAge: number;
    endAge: number;
    mouseX: number;
    mouseY: number;
  } | null>(null);

  useEffect(() => {
    if (!runwayDrag?.active) return;
    const handleUp = () => setRunwayDrag(null);
    window.addEventListener('mouseup', handleUp);
    return () => window.removeEventListener('mouseup', handleUp);
  }, [runwayDrag?.active]);

  const runwayDragSummary = useMemo(() => {
    if (!runwayDrag || bucketChartData.length === 0) return null;
    const fromAge = Math.min(runwayDrag.startAge, runwayDrag.endAge);
    const toAge = Math.max(runwayDrag.startAge, runwayDrag.endAge);
    if (fromAge === toAge) return null;

    const startRow = bucketChartData.find((r) => r.age === fromAge);
    const endRow = bucketChartData.find((r) => r.age === toAge);
    if (!startRow || !endRow) return null;

    const startTotal = startRow.tfsa + startRow.rrsp + startRow.nonReg + startRow.cash;
    const endTotal = endRow.tfsa + endRow.rrsp + endRow.nonReg + endRow.cash;
    const diffTotal = endTotal - startTotal;
    const diffPct = startTotal > 0 ? (diffTotal / startTotal) * 100 : 0;
    const years = toAge - fromAge;

    return {
      fromAge,
      toAge,
      fromYear: startRow.calendarYear,
      toYear: endRow.calendarYear,
      timeGapLabel: `${years} ${years === 1 ? 'year' : 'years'}`,
      startTotal,
      endTotal,
      diffTotal,
      diffPct,
      deltas: [
        { label: 'TFSA', color: 'var(--chart-1)', diff: endRow.tfsa - startRow.tfsa },
        { label: 'RRSP / RRIF', color: 'var(--chart-2)', diff: endRow.rrsp - startRow.rrsp },
        { label: 'Non-Reg', color: 'var(--chart-3)', diff: endRow.nonReg - startRow.nonReg },
        { label: 'Cash', color: 'var(--chart-4)', diff: endRow.cash - startRow.cash },
      ],
    };
  }, [runwayDrag, bucketChartData]);

  const incomeChartData = useMemo(
    () =>
      result.rows.slice(1).map((row) => ({
        ...row,
        qpp: isReal ? row.qppReal : row.qppNominal,
        oas: isReal ? row.oasReal : row.oasNominal,
        pension: isReal ? row.pensionReal : row.pensionNominal,
        draw: isReal ? row.totalDrawReal : row.totalDrawNominal,
      })),
    [result.rows, isReal],
  );

  return (
    <div className="planner-workspace-grid">
      {/* Left Controls */}
      <aside className="card planner-controls-card" aria-label="Post-retirement spending controls">
        <div className="card-header">
          <div>
            <h2 className="card-title">Quebec Spending Plan</h2>
            <p className="card-subtitle title-with-info">
              <span>QPP (RRQ), OAS (PSV), bucket order &amp; 2026 QC+Fed tax</span>
              <InfoTooltip
                ariaLabel="About Quebec Spending Plan"
                title="How this plan works"
                description="Simulates each year of retirement by subtracting QPP, OAS, and any pensions from your after-tax spending target, then drawing the shortfall from your portfolio buckets in order."
                items={[
                  {
                    label: 'Spending Phases',
                    description: 'Go-Go (active early retirement), Slow-Go (lower % at your chosen age), and No-Go (late retirement plus optional healthcare add-on).',
                  },
                  {
                    label: 'Taxes',
                    description: 'Uses 2026 combined Quebec + Federal progressive brackets (including the 16.5% Quebec federal abatement) so withdrawals are grossed up to cover taxes owed.',
                  },
                ]}
                align="left"
              />
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleReset}
            title="Re-sync starting balances and defaults from Retirement tab"
          >
            <RotateCcw size={14} />
            <span>Reset</span>
          </button>
        </div>

        <div className="card-body planner-controls-body">
          {/* 1. Starting Buckets */}
          <div className="control-block">
            <div className="control-header">
              <span className="control-label title-with-info">
                <span>Starting Portfolio Buckets</span>
                <InfoTooltip
                  ariaLabel="About starting portfolio buckets"
                  title="Starting Portfolio Buckets"
                  description="Your investable balances at retirement split by tax treatment. Each bucket is drawn down according to your selected withdrawal order."
                  items={[
                    { label: 'TFSA', description: 'Withdrawals are completely tax-free and do not trigger OAS clawback.' },
                    { label: 'RRSP / RRIF', description: 'Withdrawals are 100% taxable as income. Mandatory minimum RRIF withdrawals begin after age 71.' },
                    { label: 'Non-Reg & Cash', description: 'Taxable accounts drawn with lower taxable inclusion than RRSP/RRIF withdrawals.' },
                  ]}
                  align="left"
                />
              </span>
              <span className="text-secondary tabular-nums" style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                <MoneyText amount={totalStarting} currency="CAD" />
              </span>
            </div>
            <div className="pr-buckets-grid">
              <label className="pr-field">
                <span>TFSA (tax-free)</span>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    className="input input-sm tabular-nums"
                    value={inputs.startingBalances.tfsa}
                    onChange={(e) => updateBucket('tfsa', Number(e.target.value) || 0)}
                  />
                </div>
              </label>
              <label className="pr-field">
                <span>RRSP / RRIF</span>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    className="input input-sm tabular-nums"
                    value={inputs.startingBalances.rrsp}
                    onChange={(e) => updateBucket('rrsp', Number(e.target.value) || 0)}
                  />
                </div>
              </label>
              <label className="pr-field">
                <span>Non-Reg</span>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    className="input input-sm tabular-nums"
                    value={inputs.startingBalances.nonReg}
                    onChange={(e) => updateBucket('nonReg', Number(e.target.value) || 0)}
                  />
                </div>
              </label>
              <label className="pr-field">
                <span>Cash</span>
                <div className="input-group">
                  <span className="input-group-addon">$</span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    className="input input-sm tabular-nums"
                    value={inputs.startingBalances.cash}
                    onChange={(e) => updateBucket('cash', Number(e.target.value) || 0)}
                  />
                </div>
              </label>
            </div>
          </div>

          {/* 2. Base Spending & 3 Phases */}
          <div className="control-block">
            <div className="control-header">
              <label htmlFor="pr-spending" className="control-label">
                Go-Go Monthly Spending (After-Tax)
              </label>
              <div className="input-group control-inline-input">
                <span className="input-group-addon">$</span>
                <input
                  id="pr-spending"
                  type="number"
                  min={0}
                  step={100}
                  className="input input-sm tabular-nums"
                  value={Math.round(inputs.monthlySpendingCad)}
                  onChange={(e) =>
                    updateField('monthlySpendingCad', Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
            </div>
            <input
              type="range"
              aria-label="Go-Go Monthly Spending slider"
              className="planner-range"
              min={1000}
              max={15000}
              step={100}
              value={Math.min(15000, Math.max(1000, inputs.monthlySpendingCad))}
              onChange={(e) => updateField('monthlySpendingCad', Number(e.target.value))}
            />

            <div className="pr-phase-grid">
              <label className="pr-field">
                <span>Slow-Go Age</span>
                <input
                  type="number"
                  min={inputs.retirementAge + 1}
                  max={100}
                  className="input input-sm tabular-nums"
                  value={inputs.slowGoAge}
                  onChange={(e) => updateField('slowGoAge', Number(e.target.value) || 75)}
                />
              </label>
              <label className="pr-field">
                <span>Slow-Go %</span>
                <input
                  type="number"
                  min={30}
                  max={150}
                  className="input input-sm tabular-nums"
                  value={inputs.slowGoPct}
                  onChange={(e) => updateField('slowGoPct', Number(e.target.value) || 85)}
                />
              </label>
              <label className="pr-field">
                <span>No-Go Age</span>
                <input
                  type="number"
                  min={inputs.slowGoAge + 1}
                  max={105}
                  className="input input-sm tabular-nums"
                  value={inputs.noGoAge}
                  onChange={(e) => updateField('noGoAge', Number(e.target.value) || 85)}
                />
              </label>
              <label className="pr-field">
                <span>No-Go %</span>
                <input
                  type="number"
                  min={30}
                  max={150}
                  className="input input-sm tabular-nums"
                  value={inputs.noGoPct}
                  onChange={(e) => updateField('noGoPct', Number(e.target.value) || 75)}
                />
              </label>
            </div>
            <label className="pr-field">
              <span>No-Go Healthcare Add-On (Monthly, Today&apos;s CAD)</span>
              <div className="input-group">
                <span className="input-group-addon">$</span>
                <input
                  type="number"
                  min={0}
                  step={50}
                  className="input input-sm tabular-nums"
                  value={inputs.noGoHealthcareMonthly}
                  onChange={(e) =>
                    updateField('noGoHealthcareMonthly', Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
            </label>
          </div>

          {/* 3. QPP (RRQ), OAS (PSV), Other Pension */}
          <div className="control-block">
            <span className="control-label title-with-info">
              <span>Quebec &amp; Federal Retirement Income</span>
              <InfoTooltip
                ariaLabel="About Quebec and Federal retirement income"
                title="Government Pensions"
                description="Inflation-indexed monthly benefits entered in today's dollars. Starting earlier reduces the payout; delaying past 65 increases it."
                items={[
                  { label: 'QPP (RRQ)', description: 'Quebec Pension Plan. Can start between 60 and 72.' },
                  { label: 'OAS (PSV)', description: 'Old Age Security. Starts between 65 and 70; higher taxable income can trigger partial clawback.' },
                ]}
                align="left"
              />
            </span>
            <div className="pr-income-row">
              <label className="pr-field">
                <span>QPP / RRQ ($/mo)</span>
                <input
                  type="number"
                  min={0}
                  step={50}
                  className="input input-sm tabular-nums"
                  value={inputs.qppMonthly}
                  onChange={(e) => updateField('qppMonthly', Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
              <label className="pr-field">
                <span>Start Age</span>
                <input
                  type="number"
                  min={60}
                  max={70}
                  className="input input-sm tabular-nums"
                  value={inputs.qppStartAge}
                  onChange={(e) =>
                    updateField('qppStartAge', Math.min(70, Math.max(60, Number(e.target.value) || 65)))
                  }
                />
              </label>
            </div>
            <div className="pr-income-row">
              <label className="pr-field">
                <span>OAS / PSV ($/mo)</span>
                <input
                  type="number"
                  min={0}
                  step={50}
                  className="input input-sm tabular-nums"
                  value={inputs.oasMonthly}
                  onChange={(e) => updateField('oasMonthly', Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
              <label className="pr-field">
                <span>Start Age</span>
                <input
                  type="number"
                  min={65}
                  max={70}
                  className="input input-sm tabular-nums"
                  value={inputs.oasStartAge}
                  onChange={(e) =>
                    updateField('oasStartAge', Math.min(70, Math.max(65, Number(e.target.value) || 65)))
                  }
                />
              </label>
            </div>
            <div className="pr-pensions-header">
              <span className="control-label" style={{ marginBottom: 0 }}>
                Pensions
              </span>
              {totalAdditionalPensionMonthly > 0 ? (
                <span className="pr-pension-total tabular-nums">
                  ${totalAdditionalPensionMonthly.toLocaleString('en-CA', { maximumFractionDigits: 0 })}/mo total
                </span>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addPension('employer_db')}
              >
                <Plus size={14} />
                <span>Add Pension</span>
              </button>
            </div>

            {additionalPensions.length === 0 ? (
              <div className="pr-pensions-empty">
                No extra pensions added. Click <strong>Add Pension</strong> for RREGOP, employer DB/DC, bridge benefits, annuities, or CPP.
              </div>
            ) : (
              <div className="pr-pensions-list">
                {additionalPensions.map((pension) => (
                  <div key={pension.id} className="pr-pension-card">
                    <div className="pr-pension-card-top">
                      <input
                        type="text"
                        className="input input-sm pr-pension-name"
                        value={pension.name}
                        placeholder="Pension name"
                        aria-label="Pension name"
                        onChange={(e) => updatePension(pension.id, { name: e.target.value })}
                      />
                      <select
                        className="input input-sm"
                        value={pension.category}
                        aria-label="Pension category"
                        onChange={(e) =>
                          updatePension(pension.id, {
                            category: e.target.value as PensionCategory,
                          })
                        }
                      >
                        {PENSION_CATEGORY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="pr-pension-remove"
                        onClick={() => removePension(pension.id)}
                        aria-label={`Remove ${pension.name || 'pension'}`}
                        title="Remove pension"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className="pr-pension-row">
                      <label className="pr-field">
                        <span>Monthly ($/mo)</span>
                        <input
                          type="number"
                          min={0}
                          step={50}
                          className="input input-sm tabular-nums"
                          value={pension.monthlyAmount}
                          onChange={(e) =>
                            updatePension(pension.id, {
                              monthlyAmount: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </label>
                      <label className="pr-field">
                        <span>Start Age</span>
                        <input
                          type="number"
                          min={45}
                          max={85}
                          className="input input-sm tabular-nums"
                          value={pension.startAge}
                          onChange={(e) =>
                            updatePension(pension.id, {
                              startAge: Math.min(85, Math.max(45, Number(e.target.value) || 65)),
                            })
                          }
                        />
                      </label>
                      <label className="pr-field">
                        <span>End Age</span>
                        <input
                          type="number"
                          min={pension.startAge}
                          max={105}
                          placeholder="Lifetime"
                          className="input input-sm tabular-nums"
                          value={pension.endAge ?? ''}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            updatePension(pension.id, {
                              endAge: raw === '' ? undefined : Math.min(105, Math.max(pension.startAge, Number(raw) || pension.startAge)),
                            });
                          }}
                        />
                      </label>
                    </div>
                    <div className="pr-pension-meta">
                      <label className="pr-pension-indexed">
                        <input
                          type="checkbox"
                          checked={pension.indexed !== false}
                          onChange={(e) =>
                            updatePension(pension.id, { indexed: e.target.checked })
                          }
                        />
                        <span>Indexed to inflation</span>
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 4. Withdrawal Order & Quebec Tax */}
          <div className="control-block">
            <span className="control-label title-with-info">
              <span>Withdrawal Order (TFSA Always Last)</span>
              <InfoTooltip
                ariaLabel="About withdrawal order"
                title="Bucket Withdrawal Order"
                description="Decides which account is tapped first after Cash to cover spending shortfalls. TFSA is always saved for last so it keeps compounding tax-free."
                align="left"
              />
            </span>
            <SegmentedControl
              size="sm"
              ariaLabel="Withdrawal order preset"
              options={WITHDRAWAL_OPTIONS}
              value={inputs.withdrawalOrder}
              onChange={(val) => updateField('withdrawalOrder', val)}
            />
          </div>

          <div className="control-block">
            <div className="control-header">
              <span className="control-label title-with-info">
                <span>Tax Rate Model</span>
                <InfoTooltip
                  ariaLabel="About tax rate model"
                  title="Tax Rate Model"
                  description="Auto uses 2026 progressive Quebec + Federal income tax brackets (with Quebec's 16.5% federal abatement). Custom applies a single flat effective tax rate you choose."
                  align="left"
                />
              </span>
              <SegmentedControl
                size="sm"
                ariaLabel="Tax calculation mode"
                options={TAX_MODE_OPTIONS}
                value={inputs.taxMode}
                onChange={(val) => updateField('taxMode', val)}
              />
            </div>
            {inputs.taxMode === 'custom_flat' ? (
              <label className="pr-field">
                <span>Custom Effective Tax Rate (%)</span>
                <input
                  type="number"
                  min={0}
                  max={55}
                  step={0.5}
                  className="input input-sm tabular-nums"
                  value={inputs.customTaxRatePct}
                  onChange={(e) =>
                    updateField('customTaxRatePct', Math.min(55, Math.max(0, Number(e.target.value) || 0)))
                  }
                />
              </label>
            ) : (
              <p className="text-muted" style={{ fontSize: '0.75rem', lineHeight: 1.4 }}>
                Uses 2026 Federal + Quebec brackets (with 16.5% QC abatement). Non-Reg draws assume{' '}
                {inputs.nonRegInclusionPct}% taxable portion; TFSA &amp; Cash are 0% tax.
              </p>
            )}
          </div>

          {/* 5. Horizon, Return, Inflation */}
          <div className="control-block">
            <div className="age-inputs-grid age-inputs-grid--3">
              <label className="pr-field">
                <span>Retire Age</span>
                <input
                  type="number"
                  min={30}
                  max={80}
                  className="input input-sm tabular-nums"
                  value={inputs.retirementAge}
                  onChange={(e) => {
                    const val = Math.min(80, Math.max(30, Number(e.target.value) || 60));
                    setInputs((prev) => ({
                      ...prev,
                      retirementAge: val,
                      planUntilAge: prev.planUntilAge <= val ? val + 25 : prev.planUntilAge,
                    }));
                  }}
                />
              </label>
              <label className="pr-field">
                <span>Plan Until</span>
                <input
                  type="number"
                  min={inputs.retirementAge + 5}
                  max={105}
                  className="input input-sm tabular-nums"
                  value={inputs.planUntilAge}
                  onChange={(e) =>
                    updateField(
                      'planUntilAge',
                      Math.min(105, Math.max(inputs.retirementAge + 5, Number(e.target.value) || 90)),
                    )
                  }
                />
              </label>
              <label className="pr-field">
                <span>Inflation %</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.1}
                  className="input input-sm tabular-nums"
                  value={inputs.inflationPct}
                  onChange={(e) =>
                    updateField('inflationPct', Math.min(10, Math.max(0, Number(e.target.value) || 0)))
                  }
                />
              </label>
            </div>

            <div className="control-header">
              <label htmlFor="pr-return" className="control-label">
                Return in Retirement (%)
              </label>
              <input
                id="pr-return"
                type="number"
                min={0}
                max={12}
                step={0.1}
                className="input input-sm control-inline-input tabular-nums"
                value={inputs.expectedReturnPct}
                onChange={(e) =>
                  updateField('expectedReturnPct', Math.min(12, Math.max(0, Number(e.target.value) || 0)))
                }
              />
            </div>
            <div className="control-presets-row">
              {RETURN_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  className={`preset-pill-btn ${Math.abs(inputs.expectedReturnPct - preset.value) < 0.05 ? 'is-active' : ''}`}
                  onClick={() => updateField('expectedReturnPct', preset.value)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* Right Live Canvas */}
      <div className="planner-results-column">
        {/* KPI Strip */}
        <section className="kpi-grid pr-kpi-grid" aria-label="Post-retirement summary">
          <div className="kpi-card">
            <div className="kpi-card-top">
              <span className="kpi-card-label title-with-info">
                <span>Portfolio Runway</span>
                <InfoTooltip
                  ariaLabel="About Portfolio Runway"
                  title="Portfolio Runway"
                  description={`The age your combined buckets reach $0 under your steady expected return. "Age ${inputs.planUntilAge}+" means money lasts through the entire plan horizon.`}
                  align="left"
                />
              </span>
            </div>
            <div className={`kpi-card-value tabular-nums ${lastsFullPlan ? 'text-positive' : 'text-negative'}`}>
              {lastsFullPlan ? `Age ${inputs.planUntilAge}+` : `Age ${result.depletedAge}`}
            </div>
            <div className="kpi-card-meta text-muted">
              {lastsFullPlan
                ? `Covers all ${result.horizonYears} years of retirement`
                : `Depletes ${inputs.planUntilAge - (result.depletedAge ?? inputs.planUntilAge)} yrs early`}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-card-top">
              <span className="kpi-card-label title-with-info">
                <span>Balance at Age {inputs.planUntilAge}</span>
                <InfoTooltip
                  ariaLabel="About ending balance KPI"
                  title={`Balance at Age ${inputs.planUntilAge}`}
                  description="Projected total left across TFSA, RRSP/RRIF, Non-Reg, and Cash at the end of the plan. Switch Today's $ vs Future $ below to compare purchasing power."
                  align="right"
                />
              </span>
            </div>
            <div className="kpi-card-value tabular-nums">
              <MoneyText
                amount={isReal ? result.endingTotalReal : result.endingTotalNominal}
                currency="CAD"
              />
            </div>
            <div className="kpi-card-meta text-muted">
              {isReal ? "In today's purchasing power" : 'Future nominal dollars'}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-card-top">
              <span className="kpi-card-label title-with-info">
                <span>Year-1 Monthly Draw</span>
                <InfoTooltip
                  ariaLabel="About Year-1 Monthly Draw"
                  title="Year-1 Monthly Draw"
                  description="Average monthly gross amount withdrawn from your portfolio in the first year of retirement (includes extra pulled to cover income taxes). The draw rate is the annual draw divided by your starting balance."
                  align="left"
                />
              </span>
            </div>
            <div className="kpi-card-value tabular-nums">
              <MoneyText amount={result.yearOneNetMonthlyDraw} currency="CAD" />
            </div>
            <div className="kpi-card-meta text-muted">
              {formatPct(result.initialDrawRatePct, false, 1)} initial draw rate
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-card-top">
              <span className="kpi-card-label title-with-info">
                <span>
                  {inputs.taxMode === 'quebec_auto' ? 'Avg Tax Rate (QC+Fed)' : 'Custom Tax Rate'}
                </span>
                <InfoTooltip
                  ariaLabel="About average tax rate"
                  title="Average Effective Tax Rate"
                  description="Total estimated Quebec + Federal income taxes paid over retirement divided by total taxable income (QPP, OAS, pensions, and taxable withdrawals). Lifetime tax is shown in today's dollars."
                  align="right"
                />
              </span>
            </div>
            <div className="kpi-card-value tabular-nums">
              {formatPct(result.avgEffectiveTaxRatePct, false, 1)}
            </div>
            <div className="kpi-card-meta text-muted">
              <MoneyText amount={result.totalTaxesPaidReal} currency="CAD" compact /> est. lifetime tax
            </div>
          </div>
        </section>

        <RetirementRiskCard inputs={inputs} />

        {/* Stacked Bucket Runway Chart */}
        <section className="card">
          <div className="card-header row-between row-wrap">
            <div>
              <h2 className="card-title">Portfolio Bucket Runway</h2>
              <p className="card-subtitle title-with-info">
                <span>
                  TFSA, RRSP/RRIF, Non-Reg &amp; Cash balances from age {inputs.retirementAge} to{' '}
                  {inputs.planUntilAge}
                </span>
                <InfoTooltip
                  ariaLabel="About Portfolio Bucket Runway"
                  title="Portfolio Bucket Runway"
                  description="Shows how each account type grows and drains over time under your steady expected return. Toggle Today's $ (inflation-adjusted) or Future $ (nominal)."
                  align="left"
                />
              </p>
            </div>
            <div className="row-sm row-wrap">
              <StatusBadge
                tone={lastsFullPlan ? 'positive' : 'negative'}
                dot
                label={lastsFullPlan ? 'On Track' : 'Shortfall Risk'}
              />
              <SegmentedControl
                size="sm"
                ariaLabel="Valuation mode"
                options={VALUATION_OPTIONS}
                value={valuationMode}
                onChange={setValuationMode}
              />
            </div>
          </div>

          <div className="card-body">
            <div
              ref={runwayChartWrapRef}
              className="planner-chart-wrap runway-drag-chart-wrap"
              style={{ height: 300 }}
              onMouseDownCapture={(e) => {
                runwayBrushDragRef.current = Boolean(
                  (e.target as Element | null)?.closest?.('.recharts-brush'),
                );
              }}
              onMouseMove={(e) => {
                const bounds = runwayChartWrapRef.current?.getBoundingClientRect();
                if (!bounds) return;
                const x = e.clientX - bounds.left;
                const y = e.clientY - bounds.top;
                lastRunwayMouseRef.current = { x, y };
                if (runwayDrag?.active) {
                  setRunwayDrag((prev) => (prev ? { ...prev, mouseX: x, mouseY: y } : null));
                }
              }}
              onMouseLeave={() => setRunwayDrag(null)}
            >
              {runwayDragSummary && runwayDrag ? (
                <div
                  className="runway-drag-popup"
                  style={{
                    left: Math.max(
                      8,
                      Math.min(
                        (runwayChartWrapRef.current?.clientWidth ?? 600) - 255,
                        runwayDrag.mouseX + 14,
                      ),
                    ),
                    top: Math.max(
                      8,
                      Math.min(
                        (runwayChartWrapRef.current?.clientHeight ?? 300) - 210,
                        runwayDrag.mouseY - 24,
                      ),
                    ),
                  }}
                >
                  <div className="runway-drag-popup-dates tabular-nums">
                    Age {runwayDragSummary.fromAge} ({runwayDragSummary.fromYear}) → Age{' '}
                    {runwayDragSummary.toAge} ({runwayDragSummary.toYear})
                  </div>
                  <div className="runway-drag-popup-gap">{runwayDragSummary.timeGapLabel}</div>

                  <div className="runway-drag-popup-delta tabular-nums">
                    <span
                      className={
                        runwayDragSummary.diffTotal > 0
                          ? 'text-positive'
                          : runwayDragSummary.diffTotal < 0
                            ? 'text-negative'
                            : ''
                      }
                    >
                      {runwayDragSummary.diffTotal >= 0 ? '+' : ''}
                      {formatCurrency(runwayDragSummary.diffTotal, 'CAD')}
                    </span>
                    <span
                      className={
                        runwayDragSummary.diffPct > 0
                          ? 'text-positive'
                          : runwayDragSummary.diffPct < 0
                            ? 'text-negative'
                            : 'text-muted'
                      }
                    >
                      {formatPct(runwayDragSummary.diffPct, true, 2)}
                    </span>
                  </div>

                  <div className="runway-drag-popup-endpoints tabular-nums">
                    <span>{formatCurrency(runwayDragSummary.startTotal, 'CAD')}</span>
                    <span>→</span>
                    <span>{formatCurrency(runwayDragSummary.endTotal, 'CAD')}</span>
                  </div>

                  <div className="runway-drag-popup-buckets">
                    {runwayDragSummary.deltas.map((b) => (
                      <div key={b.label} className="runway-drag-bucket-row tabular-nums">
                        <span className="runway-drag-bucket-label">
                          <span
                            className="runway-drag-bucket-dot"
                            style={{ backgroundColor: b.color }}
                          />
                          {b.label}
                        </span>
                        <span
                          className={
                            b.diff > 0
                              ? 'text-positive'
                              : b.diff < 0
                                ? 'text-negative'
                                : 'text-muted'
                          }
                        >
                          {b.diff >= 0 ? '+' : ''}
                          {formatCompactCurrency(b.diff, 'CAD')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={bucketChartData}
                  margin={{ top: 10, right: 12, left: 4, bottom: 4 }}
                  onMouseDown={(state) => {
                    if (runwayBrushDragRef.current) return;
                    if (state?.activeLabel === undefined || state?.activeLabel === null) return;
                    const age = Number(state.activeLabel);
                    if (!Number.isFinite(age)) return;
                    setRunwayDrag({
                      active: true,
                      startAge: age,
                      endAge: age,
                      mouseX: lastRunwayMouseRef.current.x,
                      mouseY: lastRunwayMouseRef.current.y,
                    });
                  }}
                  onMouseMove={(state) => {
                    if (!runwayDrag?.active || state?.activeLabel === undefined || state?.activeLabel === null) {
                      return;
                    }
                    const nextAge = Number(state.activeLabel);
                    if (!Number.isFinite(nextAge)) return;
                    setRunwayDrag((prev) => (prev ? { ...prev, endAge: nextAge } : null));
                  }}
                  onMouseUp={() => setRunwayDrag(null)}
                >
                  <CartesianGrid
                    stroke="var(--chart-grid)"
                    vertical={true}
                    syncWithTicks={true}
                    strokeDasharray="3 4"
                  />
                  <XAxis
                    dataKey="age"
                    tickFormatter={(age) => `${age}`}
                    tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={(val: number) => formatCompactCurrency(val, 'CAD')}
                    tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  <ReferenceLine y={0} stroke="var(--border-strong)" strokeDasharray="4 4" />
                  {!runwayDrag?.active ? (
                    <Tooltip content={<BucketChartTooltip valuationMode={valuationMode} />} />
                  ) : null}
                  {runwayDragSummary ? (
                    <ReferenceArea
                      x1={runwayDragSummary.fromAge}
                      x2={runwayDragSummary.toAge}
                      fill={
                        runwayDragSummary.diffTotal < 0
                          ? 'var(--negative)'
                          : 'var(--accent-primary)'
                      }
                      fillOpacity={0.14}
                      stroke={
                        runwayDragSummary.diffTotal < 0
                          ? 'var(--negative)'
                          : 'var(--accent-primary)'
                      }
                      strokeOpacity={0.35}
                    />
                  ) : null}
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area
                    type="monotone"
                    dataKey="tfsa"
                    name="TFSA"
                    stackId="1"
                    stroke="var(--chart-1)"
                    fill="var(--chart-1)"
                    fillOpacity={0.65}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="rrsp"
                    name="RRSP / RRIF"
                    stackId="1"
                    stroke="var(--chart-2)"
                    fill="var(--chart-2)"
                    fillOpacity={0.65}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="nonReg"
                    name="Non-Reg"
                    stackId="1"
                    stroke="var(--chart-3)"
                    fill="var(--chart-3)"
                    fillOpacity={0.65}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="cash"
                    name="Cash"
                    stackId="1"
                    stroke="var(--chart-4)"
                    fill="var(--chart-4)"
                    fillOpacity={0.65}
                    isAnimationActive={false}
                  />
                  <Brush
                    dataKey="age"
                    height={22}
                    travellerWidth={8}
                    stroke="var(--accent-primary)"
                    fill="var(--bg-subtle)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>

        {/* Annual Income Mix Bar Chart */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Annual Income Mix</h2>
              <p className="card-subtitle title-with-info">
                <span>
                  QPP (RRQ), OAS (PSV), Pensions &amp; gross portfolio withdrawals (
                  {isReal ? "today's CAD" : 'nominal CAD'})
                </span>
                <InfoTooltip
                  ariaLabel="About Annual Income Mix"
                  title="Annual Income Mix"
                  description="Shows every dollar coming in each year to fund both your after-tax spending and your Quebec + Federal taxes. Guaranteed pensions reduce how much your portfolio has to carry."
                  align="left"
                />
              </p>
            </div>
          </div>
          <div className="card-body">
            <div className="planner-chart-wrap" style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={incomeChartData} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
                  <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                  <XAxis
                    dataKey="age"
                    tickFormatter={(age) => `${age}`}
                    tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={(val: number) => formatCompactCurrency(val, 'CAD')}
                    tick={{ fontSize: 12, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  <Tooltip content={<IncomeMixTooltip valuationMode={valuationMode} />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="qpp" name="QPP (RRQ)" stackId="inc" fill="var(--chart-1)" isAnimationActive={false} />
                  <Bar dataKey="oas" name="OAS (PSV)" stackId="inc" fill="var(--chart-2)" isAnimationActive={false} />
                  <Bar dataKey="pension" name="Pension" stackId="inc" fill="var(--chart-3)" isAnimationActive={false} />
                  <Bar dataKey="draw" name="Portfolio Draw" stackId="inc" fill="var(--chart-4)" isAnimationActive={false} />
                  <Brush
                    dataKey="age"
                    height={22}
                    travellerWidth={8}
                    stroke="var(--accent-primary)"
                    fill="var(--bg-subtle)"
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>

        {/* Spending Schedule Table */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Annual Spending &amp; Tax Schedule</h2>
              <p className="card-subtitle title-with-info">
                <span>
                  Year-by-year cash flow breakdown ({isReal ? "today's CAD" : 'nominal CAD'})
                </span>
                <InfoTooltip
                  ariaLabel="About Annual Spending and Tax Schedule"
                  title="Spending & Tax Schedule"
                  description="Row-by-row summary of your retirement cash flow. Eff. % is the combined Quebec + Federal effective tax rate for that year."
                  align="left"
                />
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Age</th>
                  <th>Phase</th>
                  <th className="text-right">After-Tax Spend</th>
                  <th className="text-right">QPP+OAS+Pen</th>
                  <th className="text-right">Portfolio Draw</th>
                  <th className="text-right">QC+Fed Tax</th>
                  <th className="text-right">Eff. %</th>
                  <th className="text-right">Ending Balance</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(1).map((row) => {
                  const guaranteed = isReal
                    ? row.guaranteedIncomeReal
                    : row.qppNominal + row.oasNominal + row.pensionNominal;
                  return (
                    <tr key={row.age}>
                      <td className="tabular-nums">
                        {row.age}
                        <span className="text-muted" style={{ fontSize: '0.72rem', marginLeft: 4 }}>
                          {row.calendarYear}
                        </span>
                      </td>
                      <td>
                        <StatusBadge
                          tone={PHASE_META[row.phase].tone}
                          label={PHASE_META[row.phase].label}
                        />
                      </td>
                      <td className="text-right tabular-nums">
                        <MoneyText
                          amount={isReal ? row.targetAfterTaxSpendingReal : row.targetAfterTaxSpendingNominal}
                          currency="CAD"
                        />
                      </td>
                      <td className="text-right tabular-nums text-positive">
                        <MoneyText amount={guaranteed} currency="CAD" />
                      </td>
                      <td className="text-right tabular-nums">
                        <MoneyText
                          amount={isReal ? row.totalDrawReal : row.totalDrawNominal}
                          currency="CAD"
                        />
                      </td>
                      <td className="text-right tabular-nums text-negative">
                        <MoneyText
                          amount={isReal ? row.estimatedTaxReal : row.estimatedTaxNominal}
                          currency="CAD"
                        />
                      </td>
                      <td className="text-right tabular-nums text-secondary">
                        {formatPct(row.effectiveTaxRatePct, false, 1)}
                      </td>
                      <td className="text-right tabular-nums" style={{ fontWeight: 600 }}>
                        <MoneyText
                          amount={isReal ? row.endingTotalReal : row.endingTotalNominal}
                          currency="CAD"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
