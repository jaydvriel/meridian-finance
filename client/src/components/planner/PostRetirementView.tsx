import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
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
import { ArrowUpRight, BookmarkPlus, ChevronDown, ChevronRight, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react';
import {
  getPensionLabel,
  runPostRetirementSimulation,
  simulateHouseholdPostRetirement,
  type AdditionalPension,
  type PensionCategory,
  type PostRetirementBuckets,
  type PostRetirementInputs,
  type PostRetirementTaxMode,
  type PostRetirementYearRow,
  type SpendingPhase,
  type WithdrawalOrder,
} from '@shared/simulation/postRetirement';
import type {
  HouseholdPlannerMember,
  PlannerScope,
  PostRetirementScenario,
} from '@shared/types/api';
import { computeAgeFromDob } from '../../utils/dateOfBirth';
import type { PostRetirementConfig, ProvinceCode, Workspace } from '@shared/types/finance';
import { api } from '../../api/client';
import { RetirementRiskCard } from './RetirementRiskCard';
import { InfoTooltip, MoneyText, SegmentedControl, StatusBadge, type SegmentedOption } from '../ui';
import { formatCompactCurrency, formatCurrency, formatPct } from '../../utils/format';
import {
  buildBankingHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildSettingsHref,
} from '../../utils/navigation';

const PROVINCE_OPTIONS: ReadonlyArray<{ code: ProvinceCode; name: string }> = [
  { code: 'AB', name: 'Alberta' },
  { code: 'BC', name: 'British Columbia' },
  { code: 'MB', name: 'Manitoba' },
  { code: 'NB', name: 'New Brunswick' },
  { code: 'NL', name: 'Newfoundland & Labrador' },
  { code: 'NS', name: 'Nova Scotia' },
  { code: 'NT', name: 'Northwest Territories' },
  { code: 'NU', name: 'Nunavut' },
  { code: 'ON', name: 'Ontario' },
  { code: 'PE', name: 'Prince Edward Island' },
  { code: 'QC', name: 'Quebec' },
  { code: 'SK', name: 'Saskatchewan' },
  { code: 'YT', name: 'Yukon' },
];

const PROVINCE_NAME_BY_CODE: Record<ProvinceCode, string> = Object.fromEntries(
  PROVINCE_OPTIONS.map((p) => [p.code, p.name]),
) as Record<ProvinceCode, string>;

const PENSION_CATEGORY_OPTIONS: ReadonlyArray<{
  value: PensionCategory;
  label: string;
  defaultName: string;
}> = [
  { value: 'rregop', label: 'RREGOP / Gov.', defaultName: 'Government Pension' },
  { value: 'employer_db', label: 'Employer DB', defaultName: 'Employer DB Pension' },
  { value: 'employer_dc', label: 'Employer DC', defaultName: 'Employer DC Pension' },
  { value: 'cpp', label: 'CPP / QPP', defaultName: 'CPP / QPP Supplemental' },
  { value: 'annuity', label: 'Annuity', defaultName: 'Annuity' },
  { value: 'foreign', label: 'Foreign Pension', defaultName: 'Foreign Pension' },
  { value: 'other', label: 'Other', defaultName: 'Other Pension' },
];

export type PostRetirementValuationMode = 'real' | 'nominal';

const VALUATION_OPTIONS: ReadonlyArray<SegmentedOption<PostRetirementValuationMode>> = [
  { value: 'real', label: "Real (Today's CAD)" },
  { value: 'nominal', label: 'Nominal CAD' },
];

const WITHDRAWAL_OPTIONS: ReadonlyArray<SegmentedOption<WithdrawalOrder>> = [
  { value: 'rrsp_first', label: 'RRSP-first' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'non_reg_first', label: 'Non-Reg' },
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

type LockedFieldKey = 'startingBalances' | 'retirementAge' | 'monthlySpendingCad' | 'inflationPct';

export interface PostRetirementViewProps {
  workspace: Workspace;
  scope?: PlannerScope;
  householdMembers?: HouseholdPlannerMember[];
  householdName?: string;
  defaultProvince: ProvinceCode;
  defaultBuckets: PostRetirementBuckets;
  defaultRetirementAge: number;
  defaultMonthlySpendingCad: number;
  defaultInflationPct: number;
  valuationMode: PostRetirementValuationMode;
  onValuationModeChange: (mode: PostRetirementValuationMode) => void;
  hasExplicitModeParam?: boolean;
  volatilityPct: number;
  onVolatilityChange: (nextVol: number) => void;
  onReturnToRetirement: () => void;
  initialFocus?: string | null;
}

function buildDefaults(props: {
  defaultProvince: ProvinceCode;
  defaultBuckets: PostRetirementBuckets;
  defaultRetirementAge: number;
  defaultMonthlySpendingCad: number;
  defaultInflationPct: number;
}): PostRetirementInputs {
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
    qppMonthly: 0,
    qppStartAge: 65,
    oasMonthly: 0,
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
    province: props.defaultProvince,
  };
}

function normalizeLegacyInputs(raw: Partial<PostRetirementInputs>): PostRetirementInputs | null {
  if (!raw || !raw.startingBalances || typeof raw.monthlySpendingCad !== 'number') {
    return null;
  }
  const existingList = Array.isArray(raw.additionalPensions) ? raw.additionalPensions : [];
  const legacyMonthly = typeof raw.pensionMonthly === 'number' ? raw.pensionMonthly : 0;
  const legacyStartAge = typeof raw.pensionStartAge === 'number' ? raw.pensionStartAge : 65;
  if (legacyMonthly > 0) {
    return {
      ...(raw as PostRetirementInputs),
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
    ...(raw as PostRetirementInputs),
    additionalPensions: existingList,
  };
}

function loadLegacyLocalStorageInputs(key: string): PostRetirementInputs | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PostRetirementInputs>;
    return normalizeLegacyInputs(parsed);
  } catch {
    return null;
  }
}

interface DraftNumberInputProps {
  value: number | undefined;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  className?: string;
  allowEmpty?: boolean;
  onCommit: (next: number | undefined) => void;
}

/** Numeric input that allows free typing (including clearing or multi-digit entry) and clamps on blur. */
function DraftNumberInput({
  value,
  min,
  max,
  step,
  placeholder,
  className,
  allowEmpty = false,
  onCommit,
}: DraftNumberInputProps) {
  const [draft, setDraft] = useState<string>(() => (value === undefined ? '' : String(value)));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(value === undefined ? '' : String(value));
    }
  }, [value, focused]);

  const clampValue = (num: number): number => {
    let next = num;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    return next;
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      className={className}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (trimmed === '') {
          if (allowEmpty) onCommit(undefined);
          return;
        }
        const parsed = Number(trimmed);
        if (
          Number.isFinite(parsed) &&
          (min === undefined || parsed >= min) &&
          (max === undefined || parsed <= max)
        ) {
          onCommit(parsed);
        }
      }}
      onBlur={() => {
        setFocused(false);
        const trimmed = draft.trim();
        if (trimmed === '') {
          if (allowEmpty) {
            onCommit(undefined);
            setDraft('');
            return;
          }
          const fallback = value ?? min ?? 0;
          const clamped = clampValue(fallback);
          onCommit(clamped);
          setDraft(String(clamped));
          return;
        }
        const parsed = Number(trimmed);
        const clamped = Number.isFinite(parsed) ? clampValue(parsed) : clampValue(value ?? min ?? 0);
        onCommit(clamped);
        setDraft(String(clamped));
      }}
    />
  );
}

interface TooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: PostRetirementYearRow & { crashTotal?: number } }>;
  valuationMode: PostRetirementValuationMode;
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
        <div
          className="planner-tooltip-row"
          style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 4 }}
        >
          <span className="planner-tooltip-name" style={{ fontWeight: 600 }}>
            Total
          </span>
          <span className="planner-tooltip-val" style={{ fontWeight: 600 }}>
            <MoneyText
              amount={isReal ? row.endingTotalReal : row.endingTotalNominal}
              currency="CAD"
            />
          </span>
        </div>
        {row.crashTotal !== undefined ? (
          <div className="planner-tooltip-row">
            <span className="planner-tooltip-name text-negative">Early Crash Path</span>
            <span className="planner-tooltip-val text-negative">
              <MoneyText amount={row.crashTotal} currency="CAD" />
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface IncomeTooltipProps extends TooltipProps {
  pensionLabel: string;
  oasLabel: string;
}

function IncomeMixTooltip({
  active,
  payload,
  valuationMode,
  pensionLabel,
  oasLabel,
}: IncomeTooltipProps) {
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
            {pensionLabel}
          </span>
          <span className="planner-tooltip-val">
            <MoneyText amount={isReal ? row.qppReal : row.qppNominal} currency="CAD" />
          </span>
        </div>
        <div className="planner-tooltip-row">
          <span className="planner-tooltip-name">
            <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-2)' }} />
            {oasLabel}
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
        <div
          className="planner-tooltip-row"
          style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 4 }}
        >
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
  scope = 'personal',
  householdMembers = [],
  householdName = 'Household',
  defaultProvince,
  defaultBuckets,
  defaultRetirementAge,
  defaultMonthlySpendingCad,
  defaultInflationPct,
  valuationMode,
  onValuationModeChange,
  hasExplicitModeParam = false,
  volatilityPct,
  onVolatilityChange,
  onReturnToRetirement,
  initialFocus,
}: PostRetirementViewProps) {
  const storageKey =
    scope === 'household'
      ? `meridian-post-retirement:${workspace}:household`
      : `meridian-post-retirement:${workspace}`;

  const computedDefaults = useMemo(
    () =>
      buildDefaults({
        defaultProvince,
        defaultBuckets,
        defaultRetirementAge,
        defaultMonthlySpendingCad,
        defaultInflationPct,
      }),
    [
      defaultProvince,
      defaultBuckets,
      defaultRetirementAge,
      defaultMonthlySpendingCad,
      defaultInflationPct,
    ],
  );

  const [inputs, setInputs] = useState<PostRetirementInputs>(() => computedDefaults);
  const [lockedFields, setLockedFields] = useState<LockedFieldKey[]>([]);
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [resyncDismissed, setResyncDismissed] = useState<boolean>(false);
  const [showCrashOverlay, setShowCrashOverlay] = useState<boolean>(false);
  const [expandedAges, setExpandedAges] = useState<Set<number>>(() => new Set());
  const [syncPulseKey, setSyncPulseKey] = useState<number>(0);

  // Saved Post-Retirement projections (separate list per Me / Household scope)
  const [savedScenarios, setSavedScenarios] = useState<PostRetirementScenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [showSaveAs, setShowSaveAs] = useState<boolean>(false);
  const [scenarioNameInput, setScenarioNameInput] = useState<string>('');
  const [savingScenario, setSavingScenario] = useState<boolean>(false);
  const [scenarioFeedback, setScenarioFeedback] = useState<string | null>(null);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const saveTimerRef = useRef<number | null>(null);
  const hasUserEditedRef = useRef<boolean>(false);
  const lastSyncSigRef = useRef<string>('');

  const schedulePersistConfig = useCallback(
    (
      nextInputs: PostRetirementInputs,
      nextLockedFields: LockedFieldKey[],
      nextMode: PostRetirementValuationMode,
    ) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        const payload: PostRetirementConfig = {
          inputs: nextInputs,
          locked: nextLockedFields.length > 0,
          lockedFields: nextLockedFields,
          valuationMode: nextMode,
        };
        void api.planner.savePostRetirement(payload, scope).catch(() => {
          // Non-blocking fallback: cache locally too
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(nextInputs));
          } catch {
            // Ignore storage errors
          }
        });
      }, 450);
    },
    [storageKey, scope],
  );

  useEffect(
    () => () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    },
    [],
  );

  // Hydrate from SQLite (with one-time localStorage migration)
  const loadSeqRef = useRef(0);
  useEffect(() => {
    const seq = ++loadSeqRef.current;
    setHydrated(false);
    hasUserEditedRef.current = false;
    setResyncDismissed(false);

    void (async () => {
      try {
        const [res, scenariosRes] = await Promise.all([
          api.planner.getPostRetirement(scope),
          api.planner.listPostRetirementScenarios(scope).catch(() => ({ scenarios: [] })),
        ]);
        if (seq !== loadSeqRef.current) return;
        setSavedScenarios(scenariosRes.scenarios ?? []);
        setActiveScenarioId(null);
        setShowSaveAs(false);
        setScenarioNameInput('');
        setScenarioFeedback(null);

        if (res.config) {
          const normalized = normalizeLegacyInputs(res.config.inputs) ?? res.config.inputs;
          const serverLocked: LockedFieldKey[] = res.config.lockedFields
            ? [...res.config.lockedFields]
            : res.config.locked
              ? ['startingBalances', 'retirementAge', 'monthlySpendingCad', 'inflationPct']
              : [];
          const lockSet = new Set(serverLocked);
          const merged: PostRetirementInputs = {
            ...computedDefaults,
            ...normalized,
            startingBalances: lockSet.has('startingBalances')
              ? { ...computedDefaults.startingBalances, ...normalized.startingBalances }
              : { ...computedDefaults.startingBalances },
            retirementAge: lockSet.has('retirementAge')
              ? normalized.retirementAge
              : computedDefaults.retirementAge,
            monthlySpendingCad: lockSet.has('monthlySpendingCad')
              ? normalized.monthlySpendingCad
              : computedDefaults.monthlySpendingCad,
            inflationPct: lockSet.has('inflationPct')
              ? normalized.inflationPct
              : computedDefaults.inflationPct,
            province: normalized.province ?? defaultProvince,
          };
          setInputs(merged);
          setLockedFields(serverLocked);
          if (!hasExplicitModeParam && res.config.valuationMode) {
            onValuationModeChange(res.config.valuationMode);
          }
        } else {
          const legacyLocal = loadLegacyLocalStorageInputs(storageKey);
          if (legacyLocal) {
            const migrated: PostRetirementInputs = {
              ...computedDefaults,
              ...legacyLocal,
              startingBalances: {
                ...computedDefaults.startingBalances,
                ...legacyLocal.startingBalances,
              },
              province: legacyLocal.province ?? defaultProvince,
            };
            const allLocked: LockedFieldKey[] = [
              'startingBalances',
              'retirementAge',
              'monthlySpendingCad',
              'inflationPct',
            ];
            setInputs(migrated);
            setLockedFields(allLocked);
            void api.planner
              .savePostRetirement(
                {
                  inputs: migrated,
                  locked: true,
                  lockedFields: allLocked,
                  valuationMode,
                },
                scope,
              )
              .then(() => {
                try {
                  window.localStorage.removeItem(storageKey);
                } catch {
                  // Ignore storage errors
                }
              })
              .catch(() => {});
          } else {
            setInputs(computedDefaults);
            setLockedFields([]);
          }
        }
      } catch {
        if (seq !== loadSeqRef.current) return;
        const legacyLocal = loadLegacyLocalStorageInputs(storageKey);
        if (legacyLocal) {
          setInputs({
            ...computedDefaults,
            ...legacyLocal,
            startingBalances: {
              ...computedDefaults.startingBalances,
              ...legacyLocal.startingBalances,
            },
          });
          setLockedFields([
            'startingBalances',
            'retirementAge',
            'monthlySpendingCad',
            'inflationPct',
          ]);
        } else {
          setInputs(computedDefaults);
          setLockedFields([]);
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setHydrated(true);
        }
      }
    })();
    // Only re-hydrate when workspace or scope changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, scope]);

  // Auto-sync unlocked fields whenever Retirement projection defaults update
  useEffect(() => {
    if (!hydrated) return;
    const lockSet = new Set(lockedFields);
    setInputs((prev) => {
      let changed = false;
      const next: PostRetirementInputs = { ...prev };
      if (!lockSet.has('startingBalances')) {
        const b = computedDefaults.startingBalances;
        if (
          prev.startingBalances.tfsa !== b.tfsa ||
          prev.startingBalances.rrsp !== b.rrsp ||
          prev.startingBalances.nonReg !== b.nonReg ||
          prev.startingBalances.cash !== b.cash
        ) {
          next.startingBalances = { ...b };
          changed = true;
        }
      }
      if (!lockSet.has('retirementAge') && prev.retirementAge !== computedDefaults.retirementAge) {
        next.retirementAge = computedDefaults.retirementAge;
        next.planUntilAge = Math.max(computedDefaults.retirementAge + 25, prev.planUntilAge);
        changed = true;
      }
      if (
        !lockSet.has('monthlySpendingCad') &&
        prev.monthlySpendingCad !== computedDefaults.monthlySpendingCad
      ) {
        next.monthlySpendingCad = computedDefaults.monthlySpendingCad;
        changed = true;
      }
      if (!lockSet.has('inflationPct') && prev.inflationPct !== computedDefaults.inflationPct) {
        next.inflationPct = computedDefaults.inflationPct;
        changed = true;
      }
      return changed ? next : prev;
    });
    const sig = [
      lockSet.has('startingBalances')
        ? 'L'
        : `${computedDefaults.startingBalances.tfsa}:${computedDefaults.startingBalances.rrsp}:${computedDefaults.startingBalances.nonReg}:${computedDefaults.startingBalances.cash}`,
      lockSet.has('retirementAge') ? 'L' : computedDefaults.retirementAge,
      lockSet.has('monthlySpendingCad') ? 'L' : computedDefaults.monthlySpendingCad,
      lockSet.has('inflationPct') ? 'L' : computedDefaults.inflationPct,
    ].join('|');
    if (lastSyncSigRef.current && lastSyncSigRef.current !== sig && lockSet.size < 4) {
      setSyncPulseKey((k) => k + 1);
    }
    lastSyncSigRef.current = sig;
  }, [hydrated, computedDefaults, lockedFields]);

  // Persist valuationMode changes once hydrated
  useEffect(() => {
    if (!hydrated || !hasUserEditedRef.current) return;
    schedulePersistConfig(inputs, lockedFields, valuationMode);
  }, [valuationMode, hydrated, inputs, lockedFields, schedulePersistConfig]);

  const applyInputsUpdate = (
    updater: (prev: PostRetirementInputs) => PostRetirementInputs,
    lockToAdd?: LockedFieldKey,
  ) => {
    hasUserEditedRef.current = true;
    const nextLocked =
      lockToAdd && !lockedFields.includes(lockToAdd)
        ? [...lockedFields, lockToAdd]
        : lockedFields;
    if (lockToAdd && !lockedFields.includes(lockToAdd)) {
      setLockedFields(nextLocked);
    }
    setInputs((prev) => {
      const next = updater(prev);
      if (hydrated) {
        schedulePersistConfig(next, nextLocked, valuationMode);
      }
      return next;
    });
  };

  const updateField = <K extends keyof PostRetirementInputs>(
    key: K,
    value: PostRetirementInputs[K],
  ) => {
    const lockKey: LockedFieldKey | undefined =
      key === 'retirementAge' || key === 'monthlySpendingCad' || key === 'inflationPct'
        ? key
        : undefined;
    applyInputsUpdate((prev) => ({ ...prev, [key]: value }), lockKey);
  };

  const updateBucket = (bucket: keyof PostRetirementBuckets, value: number) => {
    applyInputsUpdate(
      (prev) => ({
        ...prev,
        startingBalances: {
          ...prev.startingBalances,
          [bucket]: Math.max(0, Math.round(value)),
        },
      }),
      'startingBalances',
    );
  };

  // Detect Retirement projection drift vs locked fields
  const hasProjectionDrift = useMemo(() => {
    if (!hydrated || lockedFields.length === 0) return false;
    const lockSet = new Set(lockedFields);
    if (lockSet.has('startingBalances')) {
      const a = inputs.startingBalances;
      const b = computedDefaults.startingBalances;
      if (
        Math.abs(a.tfsa - b.tfsa) > 10 ||
        Math.abs(a.rrsp - b.rrsp) > 10 ||
        Math.abs(a.nonReg - b.nonReg) > 10 ||
        Math.abs(a.cash - b.cash) > 10
      ) {
        return true;
      }
    }
    if (
      lockSet.has('retirementAge') &&
      inputs.retirementAge !== computedDefaults.retirementAge
    ) {
      return true;
    }
    if (
      lockSet.has('monthlySpendingCad') &&
      Math.abs(inputs.monthlySpendingCad - computedDefaults.monthlySpendingCad) > 10
    ) {
      return true;
    }
    if (
      lockSet.has('inflationPct') &&
      Math.abs(inputs.inflationPct - computedDefaults.inflationPct) > 0.05
    ) {
      return true;
    }
    return false;
  }, [hydrated, lockedFields, inputs, computedDefaults]);

  const handleResyncFromRetirement = () => {
    hasUserEditedRef.current = true;
    const next: PostRetirementInputs = {
      ...inputs,
      startingBalances: { ...computedDefaults.startingBalances },
      retirementAge: computedDefaults.retirementAge,
      planUntilAge: Math.max(computedDefaults.retirementAge + 25, inputs.planUntilAge),
      monthlySpendingCad: computedDefaults.monthlySpendingCad,
      inflationPct: computedDefaults.inflationPct,
    };
    setInputs(next);
    setLockedFields([]);
    setResyncDismissed(false);
    setSyncPulseKey((k) => k + 1);
    void api.planner
      .savePostRetirement({
        inputs: next,
        locked: false,
        lockedFields: [],
        valuationMode,
      })
      .catch(() => {});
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
    applyInputsUpdate((prev) => ({
      ...prev,
      pensionMonthly: 0,
      additionalPensions: [...(prev.additionalPensions ?? []), newItem],
    }));
  };

  const updatePension = (id: string, patch: Partial<AdditionalPension>) => {
    applyInputsUpdate((prev) => ({
      ...prev,
      additionalPensions: (prev.additionalPensions ?? []).map((p) =>
        p.id === id ? { ...p, ...patch } : p,
      ),
    }));
  };

  const removePension = (id: string) => {
    applyInputsUpdate((prev) => ({
      ...prev,
      additionalPensions: (prev.additionalPensions ?? []).filter((p) => p.id !== id),
    }));
  };

  const buildCurrentConfig = (): PostRetirementConfig => ({
    inputs,
    locked: lockedFields.length > 0,
    lockedFields,
    valuationMode,
  });

  const showTempScenarioFeedback = (msg: string) => {
    setScenarioFeedback(msg);
    window.setTimeout(() => {
      setScenarioFeedback((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const handleLoadSavedScenario = (scenario: PostRetirementScenario) => {
    const normalized = normalizeLegacyInputs(scenario.config.inputs) ?? scenario.config.inputs;
    const nextLocked: LockedFieldKey[] = scenario.config.lockedFields
      ? [...scenario.config.lockedFields]
      : scenario.config.locked
        ? ['startingBalances', 'retirementAge', 'monthlySpendingCad', 'inflationPct']
        : [];
    const nextMode = scenario.config.valuationMode ?? valuationMode;
    hasUserEditedRef.current = true;
    setActiveScenarioId(scenario.id);
    setInputs(normalized);
    setLockedFields(nextLocked);
    if (scenario.config.valuationMode) {
      onValuationModeChange(nextMode);
    }
    setResyncDismissed(false);
    setSyncPulseKey((k) => k + 1);
    schedulePersistConfig(normalized, nextLocked, nextMode);
    showTempScenarioFeedback(`Loaded "${scenario.name}"`);
  };

  const handleUpdateActiveScenario = async () => {
    if (!activeScenarioId) {
      setShowSaveAs(true);
      return;
    }
    const current = savedScenarios.find((s) => s.id === activeScenarioId);
    if (!current) {
      setShowSaveAs(true);
      return;
    }
    setSavingScenario(true);
    try {
      const res = await api.planner.updatePostRetirementScenario(
        activeScenarioId,
        { config: buildCurrentConfig() },
        scope,
      );
      setSavedScenarios((prev) =>
        prev.map((s) => (s.id === res.scenario.id ? res.scenario : s)),
      );
      showTempScenarioFeedback(`Saved "${res.scenario.name}"`);
    } catch {
      showTempScenarioFeedback('Could not save projection');
    } finally {
      setSavingScenario(false);
    }
  };

  const handleCreateScenario = async () => {
    const trimmed = scenarioNameInput.trim();
    if (!trimmed) return;
    setSavingScenario(true);
    try {
      const res = await api.planner.createPostRetirementScenario(
        { name: trimmed, config: buildCurrentConfig() },
        scope,
      );
      setSavedScenarios((prev) => [...prev, res.scenario]);
      setActiveScenarioId(res.scenario.id);
      setScenarioNameInput('');
      setShowSaveAs(false);
      showTempScenarioFeedback(`Saved "${res.scenario.name}"`);
    } catch {
      showTempScenarioFeedback('Could not save projection');
    } finally {
      setSavingScenario(false);
    }
  };

  const handleDeleteSavedScenario = async (id: string) => {
    const target = savedScenarios.find((s) => s.id === id);
    try {
      await api.planner.deletePostRetirementScenario(id, scope);
      setSavedScenarios((prev) => prev.filter((s) => s.id !== id));
      if (activeScenarioId === id) {
        setActiveScenarioId(null);
      }
      if (target) {
        showTempScenarioFeedback(`Deleted "${target.name}"`);
      }
    } catch {
      showTempScenarioFeedback('Could not delete projection');
    }
  };

  const handleReset = () => {
    hasUserEditedRef.current = true;
    setActiveScenarioId(null);
    setInputs(computedDefaults);
    setLockedFields([]);
    setResyncDismissed(false);
    setSyncPulseKey((k) => k + 1);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
    void api.planner
      .savePostRetirement({
        inputs: computedDefaults,
        locked: false,
        lockedFields: [],
        valuationMode,
      })
      .catch(() => {});
  };

  const activeProvince: ProvinceCode = inputs.province ?? defaultProvince;
  const activeProvinceName = PROVINCE_NAME_BY_CODE[activeProvince] ?? activeProvince;
  const pensionLabel = getPensionLabel(activeProvince);
  const pensionShort = activeProvince === 'QC' ? 'QPP' : 'CPP';
  const oasLabel = activeProvince === 'QC' ? 'OAS (PSV)' : 'OAS';

  const taxModeOptions: ReadonlyArray<SegmentedOption<PostRetirementTaxMode>> = useMemo(
    () => [
      { value: 'quebec_auto', label: `${activeProvinceName} 2026` },
      { value: 'custom_flat', label: 'Custom %' },
    ],
    [activeProvinceName],
  );

  const simInputs = useMemo<PostRetirementInputs>(
    () => ({ ...inputs, province: activeProvince }),
    [inputs, activeProvince],
  );

  const result = useMemo(() => runPostRetirementSimulation(simInputs), [simInputs]);

  const [partnerAgeOverrides, setPartnerAgeOverrides] = useState<
    Record<string, { retirementAge?: number }>
  >({});

  const householdDualResult = useMemo(() => {
    if (scope !== 'household' || householdMembers.length < 2) {
      return null;
    }
    const shareCount = householdMembers.length;
    const partnerInputs = householdMembers.map((member) => {
      const saved = member.postRetirementConfig?.inputs;
      const memberAge = computeAgeFromDob(member.dateOfBirth) ?? member.currentAge;
      const memberRetireAge =
        partnerAgeOverrides[member.id]?.retirementAge ??
        saved?.retirementAge ??
        member.retirementAge ??
        (memberAge !== null ? Math.min(80, Math.max(30, memberAge)) : simInputs.retirementAge);

      const memberBuckets: PostRetirementBuckets = saved?.startingBalances ?? {
        tfsa: Math.round(member.balancesByAccountType.tfsa + member.balancesByAccountType.fhsa),
        rrsp: Math.round(member.balancesByAccountType.rrsp),
        nonReg: Math.round(member.balancesByAccountType.nonReg),
        cash: Math.round(member.balancesByAccountType.cash),
      };

      const memberInputs: PostRetirementInputs = {
        ...simInputs,
        ...(saved ?? {}),
        startingBalances: memberBuckets,
        retirementAge: memberRetireAge,
        monthlySpendingCad:
          saved && saved.monthlySpendingCad > 0
            ? saved.monthlySpendingCad
            : Math.round(simInputs.monthlySpendingCad / shareCount),
        province: saved?.province ?? simInputs.province ?? defaultProvince,
      };

      return {
        id: member.id,
        name: member.displayName,
        inputs: memberInputs,
      };
    });

    return simulateHouseholdPostRetirement(partnerInputs);
  }, [scope, householdMembers, simInputs, defaultProvince, partnerAgeOverrides]);

  const crashResult = useMemo(() => {
    if (!showCrashOverlay) return null;
    const years = Math.max(1, Math.round(simInputs.planUntilAge) - Math.round(simInputs.retirementAge)) + 1;
    const rates = Array.from({ length: years }, (_, idx) =>
      idx >= 1 && idx <= 3 ? -0.3 : simInputs.expectedReturnPct / 100,
    );
    return runPostRetirementSimulation(simInputs, { investReturnByYear: rates });
  }, [showCrashOverlay, simInputs]);

  const isReal = valuationMode === 'real';
  const lastsFullPlan = result.depletedAge === null;
  const shortfallStats = useMemo(() => {
    let totalShortfallReal = 0;
    let shortfallYears = 0;
    let firstShortfallAge: number | null = null;
    for (const row of result.rows) {
      if (row.shortfallReal > 1) {
        totalShortfallReal += row.shortfallReal;
        shortfallYears += 1;
        if (firstShortfallAge === null) firstShortfallAge = row.age;
      }
    }
    return {
      totalShortfallReal: Math.round(totalShortfallReal),
      shortfallYears,
      firstShortfallAge,
      avgAnnualShortfallReal:
        shortfallYears > 0 ? Math.round(totalShortfallReal / shortfallYears) : 0,
    };
  }, [result.rows]);
  const resultWithTaxSplit = result as typeof result & {
    portfolioTaxesPaidReal?: number;
    guaranteedIncomeTaxesPaidReal?: number;
  };
  const portfolioTaxesPaidReal = resultWithTaxSplit?.portfolioTaxesPaidReal;
  const guaranteedIncomeTaxesPaidReal = resultWithTaxSplit?.guaranteedIncomeTaxesPaidReal;
  const hasTaxSplit =
    typeof portfolioTaxesPaidReal === 'number' &&
    typeof guaranteedIncomeTaxesPaidReal === 'number';
  const [openSections, setOpenSections] = useState<{
    buckets: boolean;
    spending: boolean;
    income: boolean;
    tax: boolean;
  }>({
    buckets: true,
    spending: true,
    income: true,
    tax: true,
  });
  const toggleSection = useCallback((key: 'buckets' | 'spending' | 'income' | 'tax') => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);
  const totalStarting =
    inputs.startingBalances.tfsa +
    inputs.startingBalances.rrsp +
    inputs.startingBalances.nonReg +
    inputs.startingBalances.cash;

  const bucketChartData = useMemo(
    () =>
      result.rows.map((row, idx) => {
        const crashRow = crashResult?.rows[idx];
        return {
          ...row,
          tfsa: isReal ? row.endingTfsaReal : row.endingTfsaNominal,
          rrsp: isReal ? row.endingRrspReal : row.endingRrspNominal,
          nonReg: isReal ? row.endingNonRegReal : row.endingNonRegNominal,
          cash: isReal ? row.endingCashReal : row.endingCashNominal,
          ...(crashRow
            ? {
                crashTotal: isReal ? crashRow.endingTotalReal : crashRow.endingTotalNominal,
              }
            : {}),
        };
      }),
    [result.rows, crashResult, isReal],
  );

  const runwayChartWrapRef = useRef<HTMLDivElement | null>(null);
  const lastRunwayMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const runwayBrushDragRef = useRef(false);
  const incomeBrushDragRef = useRef(false);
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

  const flashAndScroll = useCallback((elementId: string, block: ScrollLogicalPosition = 'center') => {
    if (typeof document === 'undefined') return;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(elementId);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block });
      el.classList.remove('highlight-flash');
      void el.offsetWidth;
      el.classList.add('highlight-flash');
      window.setTimeout(() => {
        el.classList.remove('highlight-flash');
      }, 2100);
    });
  }, []);

  const scrollToScheduleAge = useCallback(
    (age: number) => {
      setExpandedAges((prev) => {
        const next = new Set(prev);
        next.add(age);
        return next;
      });
      flashAndScroll(`pr-schedule-age-${age}`, 'center');
    },
    [flashAndScroll],
  );

  const toggleScheduleAge = (age: number) => {
    setExpandedAges((prev) => {
      const next = new Set(prev);
      if (next.has(age)) {
        next.delete(age);
      } else {
        next.add(age);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!hydrated || !initialFocus) return;
    if (initialFocus === 'risk') {
      flashAndScroll('pr-risk-card', 'start');
    } else if (initialFocus === 'schedule') {
      flashAndScroll('pr-schedule-card', 'start');
    }
  }, [hydrated, initialFocus, flashAndScroll]);

  const lastScheduleAge =
    result.rows.length > 1 ? result.rows[result.rows.length - 1]!.age : inputs.planUntilAge;

  return (
    <div className="stack-md">
      {/* Scenario Toolbar */}
      <section className="card scenario-toolbar" aria-label="Post-retirement saved scenarios">
        <div className="scenario-toolbar-top">
          <div className="row-sm row-wrap">
            <span className="micro-label">Saved Scenarios</span>
            {activeScenarioId ? (
              <StatusBadge
                dot
                tone="positive"
                label={`Loaded: ${savedScenarios.find((s) => s.id === activeScenarioId)?.name ?? 'Scenario'}`}
              />
            ) : lockedFields.length > 0 ? (
              <StatusBadge dot tone="warning" label="Custom post-retirement tweaks" />
            ) : (
              <StatusBadge dot tone="benchmark" label="Synced to Retirement" />
            )}
          </div>

          <div className="scenario-toolbar-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleReset}
              title="Re-sync starting balances and defaults from Retirement tab"
            >
              <RotateCcw size={14} />
              <span>Reset to Retirement Defaults</span>
            </button>

            {activeScenarioId ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={savingScenario}
                onClick={() => void handleUpdateActiveScenario()}
                title="Overwrite the active saved scenario with current values"
              >
                <Save size={14} />
                <span>{savingScenario ? 'Saving…' : 'Save Scenario'}</span>
              </button>
            ) : null}

            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={savingScenario}
              onClick={() => setShowSaveAs((v) => !v)}
              title="Save current settings as a named post-retirement scenario"
            >
              <BookmarkPlus size={14} />
              <span>{activeScenarioId ? 'Save As New' : 'Save Scenario'}</span>
            </button>

            {activeScenarioId ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void handleDeleteSavedScenario(activeScenarioId)}
              >
                <Trash2 size={14} />
                <span>Delete</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="scenario-chips-row">
          {savedScenarios.length === 0 ? (
            <span className="text-muted" style={{ fontSize: '0.8125rem' }}>
              No saved scenarios yet. Adjust the controls below and click Save Scenario to save or reload plans.
            </span>
          ) : (
            savedScenarios.map((sc) => {
              const isActive = sc.id === activeScenarioId;
              return (
                <div key={sc.id} className={`scenario-chip${isActive ? ' is-active' : ''}`}>
                  <button
                    type="button"
                    className="scenario-chip-btn"
                    onClick={() => handleLoadSavedScenario(sc)}
                    title={`Load "${sc.name}"`}
                  >
                    <span>{sc.name}</span>
                  </button>
                  <button
                    type="button"
                    className="scenario-chip-delete"
                    onClick={() => void handleDeleteSavedScenario(sc.id)}
                    aria-label={`Delete projection ${sc.name}`}
                    title={`Delete "${sc.name}"`}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {showSaveAs ? (
          <div className="row-sm" style={{ gap: 6, marginTop: 8, maxWidth: 420 }}>
            <input
              type="text"
              className="input input-sm"
              placeholder="Scenario name (e.g. Base Plan, Early Retire)"
              value={scenarioNameInput}
              onChange={(e) => setScenarioNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateScenario();
                if (e.key === 'Escape') {
                  setShowSaveAs(false);
                  setScenarioNameInput('');
                }
              }}
              disabled={savingScenario}
              aria-label="Post-retirement scenario name"
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={savingScenario || !scenarioNameInput.trim()}
              onClick={() => void handleCreateScenario()}
            >
              Save
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              onClick={() => {
                setShowSaveAs(false);
                setScenarioNameInput('');
              }}
              aria-label="Cancel save scenario"
            >
              <X size={13} />
            </button>
          </div>
        ) : null}

        {scenarioFeedback ? (
          <p className="field-hint" style={{ margin: '6px 0 0', color: 'var(--accent-primary)' }}>
            {scenarioFeedback}
          </p>
        ) : null}
      </section>

      <div className="planner-workspace-grid">
        {/* Left Controls */}
        <aside className="card planner-controls-card" aria-label="Post-retirement spending controls">
          <div className="card-header">
            <div>
              <h2 className="card-title">{activeProvinceName} Spending Plan</h2>
              <p className="card-subtitle title-with-info">
                <span>
                  {pensionLabel}, {oasLabel}, bucket order &amp; 2026 {activeProvince}+Fed tax
                </span>
                <InfoTooltip
                  ariaLabel={`About ${activeProvinceName} Spending Plan`}
                  title="How this plan works"
                  description={`Simulates each year of retirement by subtracting ${pensionShort}, OAS, and any pensions from your after-tax spending target, then drawing the shortfall from your portfolio buckets in order.`}
                  items={[
                    {
                      label: 'Spending Phases',
                      description:
                        'Go-Go (active early retirement), Slow-Go (lower % at your chosen age), and No-Go (late retirement plus optional healthcare add-on).',
                    },
                    {
                      label: 'Taxes',
                      description:
                        activeProvince === 'QC'
                          ? 'Uses 2026 combined Quebec + Federal progressive brackets (including the 16.5% Quebec federal abatement) so withdrawals are grossed up to cover taxes owed.'
                          : `Uses 2026 combined ${activeProvinceName} + Federal progressive brackets so withdrawals are grossed up to cover taxes owed.`,
                    },
                  ]}
                  align="left"
                />
              </p>
            </div>
          </div>

          <div className="card-body planner-controls-body">
            {/* 1. Starting Buckets & Horizon */}
            <div className="control-block pr-collapsible-section">
              <button
                type="button"
                className="pr-section-toggle"
                aria-expanded={openSections.buckets}
                onClick={() => toggleSection('buckets')}
              >
                <span className="pr-section-toggle-left">
                  {openSections.buckets ? (
                    <ChevronDown size={15} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={15} aria-hidden="true" />
                  )}
                  <span className="pr-section-title">1. Starting Buckets &amp; Horizon</span>
                </span>
                <span
                  className="text-secondary tabular-nums"
                  style={{ fontSize: '0.8125rem', fontWeight: 600 }}
                >
                  <MoneyText amount={totalStarting} currency="CAD" />
                </span>
              </button>

              {openSections.buckets ? (
                <div className="pr-section-content">
                  <div className="control-header">
                    <span className="control-label title-with-info">
                      <span>Starting Portfolio Buckets</span>
                      <InfoTooltip
                        ariaLabel="About starting portfolio buckets"
                        title="Starting Portfolio Buckets"
                        description="Your investable balances at retirement split by tax treatment. Each bucket is drawn down according to your selected withdrawal order."
                        items={[
                          {
                            label: 'TFSA',
                            description:
                              'Withdrawals are completely tax-free and do not trigger OAS clawback.',
                          },
                          {
                            label: 'RRSP / RRIF',
                            description:
                              'Withdrawals are 100% taxable as income. Mandatory minimum RRIF withdrawals begin after age 71.',
                          },
                          {
                            label: 'Non-Reg & Cash',
                            description:
                              'Taxable accounts drawn with lower taxable inclusion than RRSP/RRIF withdrawals.',
                          },
                        ]}
                        align="left"
                      />
                    </span>
                  </div>
                  <div className="pr-buckets-grid">
                    <div className="pr-field">
                      <div className="pr-bucket-header">
                        <label htmlFor="pr-bucket-tfsa">TFSA (tax-free)</label>
                        <Link
                          to={buildInvestmentsHref({ tab: 'contribution', accountType: 'tfsa' })}
                          className="inline-jump-link"
                          title="Open TFSA in Investments"
                          aria-label="Open TFSA in Investments"
                        >
                          <ArrowUpRight size={11} aria-hidden="true" />
                        </Link>
                      </div>
                      <div className="input-group">
                        <span className="input-group-addon">$</span>
                        <input
                          id="pr-bucket-tfsa"
                          type="number"
                          min={0}
                          step={5000}
                          className="input input-sm tabular-nums"
                          value={inputs.startingBalances.tfsa}
                          onChange={(e) => updateBucket('tfsa', Number(e.target.value) || 0)}
                        />
                      </div>
                    </div>

                    <div className="pr-field">
                      <div className="pr-bucket-header">
                        <label htmlFor="pr-bucket-rrsp">RRSP / RRIF</label>
                        <Link
                          to={buildInvestmentsHref({ tab: 'contribution', accountType: 'rrsp' })}
                          className="inline-jump-link"
                          title="Open RRSP in Investments"
                          aria-label="Open RRSP in Investments"
                        >
                          <ArrowUpRight size={11} aria-hidden="true" />
                        </Link>
                      </div>
                      <div className="input-group">
                        <span className="input-group-addon">$</span>
                        <input
                          id="pr-bucket-rrsp"
                          type="number"
                          min={0}
                          step={5000}
                          className="input input-sm tabular-nums"
                          value={inputs.startingBalances.rrsp}
                          onChange={(e) => updateBucket('rrsp', Number(e.target.value) || 0)}
                        />
                      </div>
                    </div>

                    <div className="pr-field">
                      <div className="pr-bucket-header">
                        <label htmlFor="pr-bucket-nonreg">Non-Reg</label>
                        <Link
                          to={buildInvestmentsHref()}
                          className="inline-jump-link"
                          title="Open Non-Registered holdings in Investments"
                          aria-label="Open Non-Registered holdings in Investments"
                        >
                          <ArrowUpRight size={11} aria-hidden="true" />
                        </Link>
                      </div>
                      <div className="input-group">
                        <span className="input-group-addon">$</span>
                        <input
                          id="pr-bucket-nonreg"
                          type="number"
                          min={0}
                          step={5000}
                          className="input input-sm tabular-nums"
                          value={inputs.startingBalances.nonReg}
                          onChange={(e) => updateBucket('nonReg', Number(e.target.value) || 0)}
                        />
                      </div>
                    </div>

                    <div className="pr-field">
                      <div className="pr-bucket-header">
                        <label htmlFor="pr-bucket-cash">Cash</label>
                        <Link
                          to={buildBankingHref()}
                          className="inline-jump-link"
                          title="Open Banking cash accounts"
                          aria-label="Open Banking cash accounts"
                        >
                          <ArrowUpRight size={11} aria-hidden="true" />
                        </Link>
                      </div>
                      <div className="input-group">
                        <span className="input-group-addon">$</span>
                        <input
                          id="pr-bucket-cash"
                          type="number"
                          min={0}
                          step={1000}
                          className="input input-sm tabular-nums"
                          value={inputs.startingBalances.cash}
                          onChange={(e) => updateBucket('cash', Number(e.target.value) || 0)}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="pr-horizon-grid">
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
                          applyInputsUpdate(
                            (prev) => ({
                              ...prev,
                              retirementAge: val,
                              planUntilAge: prev.planUntilAge <= val ? val + 25 : prev.planUntilAge,
                            }),
                            'retirementAge',
                          );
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
                            Math.min(
                              105,
                              Math.max(inputs.retirementAge + 5, Number(e.target.value) || 90),
                            ),
                          )
                        }
                      />
                    </label>
                  </div>
                </div>
              ) : null}
            </div>

            {/* 2. Spending & Phases */}
            <div className="control-block pr-collapsible-section">
              <button
                type="button"
                className="pr-section-toggle"
                aria-expanded={openSections.spending}
                onClick={() => toggleSection('spending')}
              >
                <span className="pr-section-toggle-left">
                  {openSections.spending ? (
                    <ChevronDown size={15} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={15} aria-hidden="true" />
                  )}
                  <span className="pr-section-title">2. Spending &amp; Phases</span>
                </span>
                <span className="text-secondary tabular-nums" style={{ fontSize: '0.8125rem' }}>
                  ${Math.round(inputs.monthlySpendingCad).toLocaleString('en-CA')}/mo
                </span>
              </button>

              {openSections.spending ? (
                <div className="pr-section-content">
                  <div className="control-header pr-spending-header">
                    <label htmlFor="pr-spending" className="control-label pr-spending-label">
                      Go-Go Monthly Spending
                    </label>
                    <div className="input-group control-inline-input control-inline-input--compact">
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
                  <div className="control-meta-row">
                    <span>After-tax baseline expenses</span>
                    <Link to={buildBudgetHref()} className="planner-provenance-link">
                      Check Budget ↗
                    </Link>
                  </div>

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
              ) : null}
            </div>

            {/* 3. Income & Pensions */}
            <div className="control-block pr-collapsible-section">
              <button
                type="button"
                className="pr-section-toggle"
                aria-expanded={openSections.income}
                onClick={() => toggleSection('income')}
              >
                <span className="pr-section-toggle-left">
                  {openSections.income ? (
                    <ChevronDown size={15} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={15} aria-hidden="true" />
                  )}
                  <span className="pr-section-title">3. Income &amp; Pensions</span>
                </span>
                <span className="text-secondary tabular-nums" style={{ fontSize: '0.8125rem' }}>
                  $
                  {Math.round(
                    inputs.qppMonthly + inputs.oasMonthly + totalAdditionalPensionMonthly,
                  ).toLocaleString('en-CA')}
                  /mo
                </span>
              </button>

              {openSections.income ? (
                <div className="pr-section-content">
                  <span className="control-label title-with-info">
                    <span>{activeProvinceName} &amp; Federal Retirement Income</span>
                    <InfoTooltip
                      ariaLabel="About provincial and Federal retirement income"
                      title="Government Pensions"
                      description="Inflation-indexed monthly benefits entered in today's dollars. Starting earlier reduces the payout; delaying past 65 increases it."
                      items={[
                        {
                          label: pensionLabel,
                          description:
                            activeProvince === 'QC'
                              ? 'Quebec Pension Plan. Can start between 60 and 72.'
                              : 'Canada Pension Plan. Can start between 60 and 70.',
                        },
                        {
                          label: oasLabel,
                          description:
                            'Old Age Security. Starts between 65 and 70; higher taxable income can trigger partial clawback.',
                        },
                      ]}
                      align="left"
                    />
                  </span>
                  <div className="pr-income-block">
                    <div className="pr-income-row">
                      <label className="pr-field">
                        <span>{pensionLabel} ($/mo)</span>
                        <input
                          type="number"
                          min={0}
                          step={50}
                          className="input input-sm tabular-nums"
                          value={inputs.qppMonthly}
                          onChange={(e) =>
                            updateField('qppMonthly', Math.max(0, Number(e.target.value) || 0))
                          }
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
                            updateField(
                              'qppStartAge',
                              Math.min(70, Math.max(60, Number(e.target.value) || 65)),
                            )
                          }
                        />
                      </label>
                    </div>
                    <div className="control-presets-row">
                      <button
                        type="button"
                        className={`preset-pill-btn${inputs.qppMonthly === 900 ? ' is-active' : ''}`}
                        onClick={() => updateField('qppMonthly', 900)}
                        title="Fill estimated Quebec average QPP/CPP monthly benefit"
                      >
                        Est. QC Avg ($900)
                      </button>
                    </div>
                  </div>
                  <div className="pr-income-block">
                    <div className="pr-income-row">
                      <label className="pr-field">
                        <span>{oasLabel} ($/mo)</span>
                        <input
                          type="number"
                          min={0}
                          step={50}
                          className="input input-sm tabular-nums"
                          value={inputs.oasMonthly}
                          onChange={(e) =>
                            updateField('oasMonthly', Math.max(0, Number(e.target.value) || 0))
                          }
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
                            updateField(
                              'oasStartAge',
                              Math.min(70, Math.max(65, Number(e.target.value) || 65)),
                            )
                          }
                        />
                      </label>
                    </div>
                    <div className="control-presets-row">
                      <button
                        type="button"
                        className={`preset-pill-btn${inputs.oasMonthly === 720 ? ' is-active' : ''}`}
                        onClick={() => updateField('oasMonthly', 720)}
                        title="Fill maximum OAS monthly benefit at age 65"
                      >
                        Max OAS ($720)
                      </button>
                    </div>
                  </div>
                  <div className="pr-pensions-header">
                    <span className="control-label" style={{ marginBottom: 0 }}>
                      Pensions
                    </span>
                    {totalAdditionalPensionMonthly > 0 ? (
                      <span className="pr-pension-total tabular-nums">
                        $
                        {totalAdditionalPensionMonthly.toLocaleString('en-CA', {
                          maximumFractionDigits: 0,
                        })}
                        /mo total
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
                      No extra pensions added. Click <strong>Add Pension</strong> for RREGOP,
                      employer DB/DC, bridge benefits, annuities, or supplemental CPP/QPP.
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
                              <DraftNumberInput
                                min={0}
                                step={50}
                                className="input input-sm tabular-nums"
                                value={pension.monthlyAmount}
                                onCommit={(next) =>
                                  updatePension(pension.id, {
                                    monthlyAmount: Math.max(0, next ?? 0),
                                  })
                                }
                              />
                            </label>
                            <label className="pr-field">
                              <span>Start Age</span>
                              <DraftNumberInput
                                min={45}
                                max={85}
                                className="input input-sm tabular-nums"
                                value={pension.startAge}
                                onCommit={(next) =>
                                  updatePension(pension.id, {
                                    startAge: next ?? 65,
                                  })
                                }
                              />
                            </label>
                            <label className="pr-field">
                              <span>End Age</span>
                              <DraftNumberInput
                                min={pension.startAge}
                                max={105}
                                placeholder="Lifetime"
                                allowEmpty
                                className="input input-sm tabular-nums"
                                value={pension.endAge}
                                onCommit={(next) =>
                                  updatePension(pension.id, {
                                    endAge: next,
                                  })
                                }
                              />
                            </label>
                          </div>
                          <div className="pr-pension-meta">
                            <label className="pr-pension-indexed">
                              <input
                                type="checkbox"
                                checked={(pension.indexingPct ?? (pension.indexed === false ? 0 : 100)) > 0}
                                onChange={(e) =>
                                  updatePension(pension.id, {
                                    indexed: e.target.checked,
                                    indexingPct: e.target.checked
                                      ? (pension.indexingPct && pension.indexingPct > 0
                                          ? pension.indexingPct
                                          : 100)
                                      : 0,
                                  })
                                }
                              />
                              <span>Indexed</span>
                            </label>
                            <div className="row-sm" style={{ gap: 4, alignItems: 'center' }}>
                              <input
                                type="number"
                                min={0}
                                max={200}
                                step={5}
                                aria-label="Inflation indexing percentage"
                                className="input input-sm tabular-nums"
                                style={{ width: 64, padding: '2px 6px', height: 26 }}
                                value={pension.indexingPct ?? (pension.indexed === false ? 0 : 100)}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  const pct = Number.isFinite(raw) ? Math.min(200, Math.max(0, raw)) : 0;
                                  updatePension(pension.id, {
                                    indexed: pct > 0,
                                    indexingPct: pct,
                                  });
                                }}
                              />
                              <span className="text-secondary" style={{ fontSize: '0.75rem' }}>
                                % of inflation
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            {/* 4. Tax & Return Assumptions */}
            <div className="control-block pr-collapsible-section">
              <button
                type="button"
                className="pr-section-toggle"
                aria-expanded={openSections.tax}
                onClick={() => toggleSection('tax')}
              >
                <span className="pr-section-toggle-left">
                  {openSections.tax ? (
                    <ChevronDown size={15} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={15} aria-hidden="true" />
                  )}
                  <span className="pr-section-title">4. Tax &amp; Return Assumptions</span>
                </span>
                <span className="text-secondary tabular-nums" style={{ fontSize: '0.8125rem' }}>
                  {activeProvince} · {inputs.expectedReturnPct.toFixed(1)}%
                </span>
              </button>

              {openSections.tax ? (
                <div className="pr-section-content">
                  <span className="control-label title-with-info">
                    <span>Withdrawal Order (TFSA Always Last)</span>
                    <InfoTooltip
                      ariaLabel="About withdrawal order"
                      title="Bucket Withdrawal Order"
                      description="Decides which account is tapped first after Cash (0% tax) to cover spending shortfalls:"
                      items={[
                        {
                          label: 'RRSP-first',
                          description:
                            'Draws RRSP/RRIF first (100% taxable), then Non-Reg. Good for low-income early-retirement years before QPP/OAS start.',
                        },
                        {
                          label: 'Balanced',
                          description:
                            'Splits draws 50/50 between RRSP/RRIF and Non-Reg to smooth out tax brackets and avoid OAS clawback.',
                        },
                        {
                          label: 'Non-Reg',
                          description:
                            'Draws Non-Reg first (50% capital-gains inclusion), then RRSP/RRIF. Keeps early taxes lower.',
                        },
                        {
                          label: 'TFSA (Last)',
                          description:
                            'Included automatically once Cash, RRSP, and Non-Reg run out — 0% tax and 0% OAS clawback impact.',
                        },
                      ]}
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

                  <div id="pr-tax-model-block" className="pr-tax-subblock">
                    <label className="pr-field">
                      <span>Province / Territory (Tax &amp; Pension)</span>
                      <select
                        className="select select-sm pr-province-select"
                        aria-label="Province or territory for post-retirement tax"
                        value={activeProvince}
                        onChange={(e) => updateField('province', e.target.value as ProvinceCode)}
                      >
                        {PROVINCE_OPTIONS.map((prov) => (
                          <option key={prov.code} value={prov.code}>
                            {prov.name} ({prov.code})
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="control-header">
                      <span className="control-label title-with-info">
                        <span>Tax Rate Model</span>
                        <InfoTooltip
                          ariaLabel="About tax rate model"
                          title="Tax Rate Model"
                          description={
                            activeProvince === 'QC'
                              ? "Auto uses 2026 progressive Quebec + Federal income tax brackets (with Quebec's 16.5% federal abatement). Custom applies a single flat effective tax rate you choose."
                              : `Auto uses 2026 progressive ${activeProvinceName} + Federal income tax brackets. Custom applies a single flat effective tax rate you choose.`
                          }
                          align="left"
                        />
                      </span>
                      <SegmentedControl
                        size="sm"
                        ariaLabel="Tax calculation mode"
                        options={taxModeOptions}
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
                            updateField(
                              'customTaxRatePct',
                              Math.min(55, Math.max(0, Number(e.target.value) || 0)),
                            )
                          }
                        />
                      </label>
                    ) : (
                      <p className="text-muted" style={{ fontSize: '0.75rem', lineHeight: 1.4 }}>
                        Uses 2026 Federal + {activeProvinceName} brackets
                        {activeProvince === 'QC' ? ' (with 16.5% QC abatement)' : ''}. Non-Reg draws
                        assume {inputs.nonRegInclusionPct}% taxable portion; TFSA &amp; Cash are 0%
                        tax.
                      </p>
                    )}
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
                        updateField(
                          'expectedReturnPct',
                          Math.min(12, Math.max(0, Number(e.target.value) || 0)),
                        )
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
                        updateField(
                          'inflationPct',
                          Math.min(10, Math.max(0, Number(e.target.value) || 0)),
                        )
                      }
                    />
                  </label>
                </div>
              ) : null}
            </div>
          </div>
        </aside>

        {/* Right Live Canvas */}
        <div className="planner-results-column">
          {householdDualResult ? (
            <section
              className="card"
              aria-label="Household dual-tax and individual partner breakdown"
            >
              <div className="card-header">
                <div>
                  <h2 className="card-title">
                    {householdName} — Individual Tax &amp; Partner Breakdown
                  </h2>
                  <p className="card-subtitle">
                    Models each partner under separate 2026 {activeProvince}+Federal tax brackets
                    and individual OAS clawback thresholds, using each person&apos;s own pensions
                    and balances
                  </p>
                </div>
                {result.totalTaxesPaidReal > householdDualResult.combinedTaxesPaidReal ? (
                  <StatusBadge
                    tone="positive"
                    dot
                    label={`Saves $${Math.round(result.totalTaxesPaidReal - householdDualResult.combinedTaxesPaidReal).toLocaleString()} lifetime tax vs single-person`}
                  />
                ) : null}
              </div>
              <div className="card-body">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                    gap: 12,
                  }}
                >
                  {householdDualResult.partners.map((p) => (
                    <div
                      key={p.id}
                      style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-md)',
                        border: '1px solid var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div className="row-between" style={{ gap: 8 }}>
                        <strong style={{ fontSize: '0.92rem' }}>{p.name}</strong>
                        <label
                          className="row-sm"
                          style={{ gap: 4, fontSize: '0.75rem', color: 'var(--text-secondary)' }}
                        >
                          <span>Retire Age</span>
                          <input
                            type="number"
                            min={30}
                            max={90}
                            className="input input-sm tabular-nums"
                            style={{ width: 58, height: 26, padding: '2px 6px' }}
                            value={p.retirementAge}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (!Number.isFinite(v)) return;
                              setPartnerAgeOverrides((prev) => ({
                                ...prev,
                                [p.id]: {
                                  ...prev[p.id],
                                  retirementAge: Math.min(90, Math.max(30, Math.round(v))),
                                },
                              }));
                            }}
                          />
                        </label>
                      </div>
                      <div className="row-between" style={{ fontSize: '0.82rem' }}>
                        <span className="text-secondary">Starting Buckets</span>
                        <span className="tabular-nums">
                          <MoneyText amount={p.startingTotal} currency="CAD" />
                        </span>
                      </div>
                      <div className="row-between" style={{ fontSize: '0.82rem' }}>
                        <span className="text-secondary">Yr 1 Pensions/QPP/OAS</span>
                        <span className="tabular-nums">
                          <MoneyText amount={p.yearOneGuaranteedReal} currency="CAD" />
                        </span>
                      </div>
                      <div className="row-between" style={{ fontSize: '0.82rem' }}>
                        <span className="text-secondary">Yr 1 QC+Fed Tax</span>
                        <span className="tabular-nums" style={{ color: 'var(--text-warning)' }}>
                          <MoneyText amount={p.yearOneTaxReal} currency="CAD" />
                        </span>
                      </div>
                      <div className="row-between" style={{ fontSize: '0.82rem' }}>
                        <span className="text-secondary">Lifetime Tax (Avg %)</span>
                        <span className="tabular-nums">
                          <MoneyText amount={p.totalTaxesPaidReal} currency="CAD" /> (
                          {p.avgEffectiveTaxRatePct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="row-between" style={{ fontSize: '0.82rem' }}>
                        <span className="text-secondary">Ending Portfolio</span>
                        <strong className="tabular-nums">
                          <MoneyText
                            amount={isReal ? p.endingTotalReal : p.endingTotalNominal}
                            currency="CAD"
                          />
                        </strong>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          {/* KPI Strip */}
          <section className="kpi-grid pr-kpi-grid" aria-label="Post-retirement summary">
            <div
              className="kpi-card is-clickable"
              role="button"
              tabIndex={0}
              onClick={() => {
                if (result.depletedAge !== null) {
                  scrollToScheduleAge(result.depletedAge);
                } else {
                  flashAndScroll('pr-runway-card', 'start');
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (result.depletedAge !== null) {
                    scrollToScheduleAge(result.depletedAge);
                  } else {
                    flashAndScroll('pr-runway-card', 'start');
                  }
                }
              }}
              title={
                result.depletedAge !== null
                  ? `Jump to Age ${result.depletedAge} in schedule`
                  : 'View Portfolio Bucket Runway'
              }
            >
              <div className="kpi-card-top">
                <span className="kpi-card-label title-with-info">
                  <span>Portfolio Runway</span>
                  <InfoTooltip
                    ariaLabel="About Portfolio Runway"
                    title="Portfolio Runway"
                    description={`The age your combined buckets reach $0 under your steady expected return. "Age ${inputs.planUntilAge}+" means money lasts through the entire plan horizon.`}
                    items={[
                      {
                        label: 'Formula',
                        description:
                          'Ending Balance(y) = Starting Balance(y) × (1 + Return) − Gross Withdrawal(y), where Gross Withdrawal covers After-Tax Spending − Guaranteed Income + Income Taxes.',
                      },
                      {
                        label: 'Spending Shortfall',
                        description:
                          'If buckets reach $0 before Plan Until age, any unmet after-tax spending target is tracked as a Spending Shortfall.',
                      },
                    ]}
                    align="left"
                  />
                </span>
                {!lastsFullPlan ? (
                  <StatusBadge tone="negative" label="Spending Shortfall" />
                ) : null}
              </div>
              <div
                className={`kpi-card-value tabular-nums ${lastsFullPlan ? 'text-positive' : 'text-negative'}`}
              >
                {lastsFullPlan ? `Age ${inputs.planUntilAge}+` : `Age ${result.depletedAge}`}
              </div>
              <div className="kpi-card-meta text-muted">
                {lastsFullPlan ? (
                  `Covers all ${result.horizonYears} years of retirement`
                ) : (
                  <>
                    Depletes {inputs.planUntilAge - (result.depletedAge ?? inputs.planUntilAge)} yrs
                    early
                    {shortfallStats.totalShortfallReal > 0 ? (
                      <>
                        {' '}
                        ·{' '}
                        <span className="text-negative" style={{ fontWeight: 600 }}>
                          <MoneyText amount={shortfallStats.totalShortfallReal} currency="CAD" compact />{' '}
                          shortfall ({shortfallStats.shortfallYears} yrs)
                        </span>
                      </>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            <div
              className="kpi-card is-clickable"
              role="button"
              tabIndex={0}
              onClick={() => onValuationModeChange(isReal ? 'nominal' : 'real')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onValuationModeChange(isReal ? 'nominal' : 'real');
                }
              }}
              title={`Click to toggle to ${isReal ? 'Nominal CAD' : "Real (Today's CAD)"}`}
            >
              <div className="kpi-card-top">
                <span className="kpi-card-label title-with-info">
                  <span>Balance at Age {inputs.planUntilAge}</span>
                  <InfoTooltip
                    ariaLabel="About ending balance KPI"
                    title={`Balance at Age ${inputs.planUntilAge}`}
                    description="Projected total left across TFSA, RRSP/RRIF, Non-Reg, and Cash at the end of the plan. Click to switch Real vs Nominal CAD."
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
                {isReal ? "Today's CAD (click for Nominal)" : 'Nominal CAD (click for Real)'}
              </div>
            </div>

            <div
              className="kpi-card is-clickable"
              role="button"
              tabIndex={0}
              onClick={() => flashAndScroll('pr-income-mix-card', 'start')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  flashAndScroll('pr-income-mix-card', 'start');
                }
              }}
              title="Jump to Annual Income Mix chart"
            >
              <div className="kpi-card-top">
                <span className="kpi-card-label title-with-info">
                  <span>Year-1 Monthly Draw</span>
                  <InfoTooltip
                    ariaLabel="About Year-1 Monthly Draw"
                    title="Year-1 Monthly Draw"
                    description="Average monthly gross amount withdrawn from your portfolio in the first year of retirement (includes extra pulled to cover income taxes)."
                    items={[
                      {
                        label: 'Monthly Draw Formula',
                        description:
                          'Year-1 Monthly Draw = Year-1 Gross Portfolio Withdrawal ÷ 12.',
                      },
                      {
                        label: 'Initial Draw Rate Formula',
                        description:
                          'Initial Draw Rate = (Year-1 Gross Portfolio Withdrawal ÷ Starting Total Buckets) × 100.',
                      },
                    ]}
                    align="left"
                  />
                </span>
                {(result.rows[0]?.shortfallReal ?? 0) > 1 ? (
                  <StatusBadge tone="negative" label="Yr-1 Shortfall" />
                ) : null}
              </div>
              <div className="kpi-card-value tabular-nums">
                <MoneyText amount={result.yearOneNetMonthlyDraw} currency="CAD" />
              </div>
              <div className="kpi-card-meta text-muted">
                {formatPct(result.initialDrawRatePct, false, 1)} initial draw rate
                {(result.rows[0]?.shortfallReal ?? 0) > 1 ? (
                  <>
                    {' '}
                    ·{' '}
                    <span className="text-negative" style={{ fontWeight: 600 }}>
                      <MoneyText amount={result.rows[0].shortfallReal} currency="CAD" compact />/yr
                      shortfall
                    </span>
                  </>
                ) : !lastsFullPlan ? (
                  ' · Unsustainable horizon'
                ) : null}
              </div>
            </div>

            <div
              className="kpi-card is-clickable"
              role="button"
              tabIndex={0}
              onClick={() => {
                setOpenSections((prev) => ({ ...prev, tax: true }));
                window.setTimeout(() => flashAndScroll('pr-tax-model-block', 'center'), 30);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setOpenSections((prev) => ({ ...prev, tax: true }));
                  window.setTimeout(() => flashAndScroll('pr-tax-model-block', 'center'), 30);
                }
              }}
              title="Focus Tax Rate & Province selector"
            >
              <div className="kpi-card-top">
                <span className="kpi-card-label title-with-info">
                  <span>
                    {inputs.taxMode === 'quebec_auto'
                      ? `Avg Tax Rate (${activeProvince}+Fed)`
                      : 'Custom Tax Rate'}
                  </span>
                  <InfoTooltip
                    ariaLabel="About average tax rate"
                    title="Average Effective Tax Rate"
                    description={`Total estimated ${activeProvinceName} + Federal income taxes paid over retirement divided by total taxable income. Lifetime tax is shown in today's dollars.`}
                    items={[
                      {
                        label: 'Formula',
                        description:
                          'Avg Tax Rate = (Total Lifetime Taxes ÷ Total Taxable Income) × 100, where Taxable Income = QPP/CPP + OAS + Taxable Pensions + 100% RRSP/RRIF + Non-Reg Taxable Gain.',
                      },
                      {
                        label: 'Tax Split',
                        description: `Separates Portfolio Tax (from RRSP/RRIF & Non-Reg withdrawals) vs ${pensionShort}/OAS/Pension Tax (from guaranteed income).`,
                      },
                    ]}
                    align="right"
                  />
                </span>
                <Link
                  to={buildSettingsHref({ section: 'preferences' })}
                  className="inline-jump-link kpi-card-action"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                  title="Update workspace default province in Settings"
                >
                  {activeProvince} ↗
                </Link>
              </div>
              <div className="kpi-card-value tabular-nums">
                {formatPct(result.avgEffectiveTaxRatePct, false, 1)}
              </div>
              <div className="kpi-card-meta text-muted">
                <span>
                  <MoneyText amount={result.totalTaxesPaidReal} currency="CAD" compact /> est.
                  lifetime tax
                </span>
                {hasTaxSplit ? (
                  <span className="pr-tax-split">
                    Portfolio: <MoneyText amount={portfolioTaxesPaidReal} currency="CAD" compact />{' '}
                    · {pensionShort}/OAS/Pension:{' '}
                    <MoneyText amount={guaranteedIncomeTaxesPaidReal} currency="CAD" compact />
                  </span>
                ) : null}
              </div>
            </div>
          </section>

          <RetirementRiskCard
            id="pr-risk-card"
            inputs={simInputs}
            volatilityPct={volatilityPct}
            onVolatilityChange={onVolatilityChange}
            showCrashOverlay={showCrashOverlay}
            onToggleCrashOverlay={() => setShowCrashOverlay((prev) => !prev)}
            onScrollToDepletionAge={scrollToScheduleAge}
            onScrollToRunway={() => flashAndScroll('pr-runway-card', 'start')}
            onScrollToEndOfSchedule={() => scrollToScheduleAge(lastScheduleAge)}
            onAdjustSpending={() => {
              setOpenSections((prev) => ({ ...prev, spending: true }));
              window.setTimeout(() => {
                const el = document.getElementById('pr-spending');
                if (el) {
                  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  el.focus();
                }
              }, 30);
            }}
            onReturnToRetirement={onReturnToRetirement}
          />

          {/* Stacked Bucket Runway Chart */}
          <section id="pr-runway-card" className="card">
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
                    description="Shows how each account type grows and drains over time under your steady expected return. Drag across ages to compare deltas."
                    align="left"
                  />
                </p>
              </div>
              <div className="row-sm row-wrap">
                {!hasProjectionDrift ? (
                  <span
                    key={syncPulseKey}
                    className={`pr-sync-pill${syncPulseKey > 0 ? ' pr-sync-pill--pulsing' : ''}`}
                    title={
                      lockedFields.length === 0
                        ? 'Starting balances, retirement age, spending, and inflation auto-sync from Retirement'
                        : 'Unlocked assumptions auto-sync from Retirement'
                    }
                  >
                    <span className="pr-sync-pill-dot" aria-hidden="true" />
                    <span>Synced from Retirement</span>
                  </span>
                ) : null}
                {showCrashOverlay ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm text-negative"
                    onClick={() => setShowCrashOverlay(false)}
                  >
                    Hide Crash Curve ×
                  </button>
                ) : null}
                <StatusBadge
                  tone={lastsFullPlan ? 'positive' : 'negative'}
                  dot
                  label={lastsFullPlan ? 'On Track' : 'Shortfall Risk'}
                  onClick={() => {
                    if (result.depletedAge !== null) {
                      scrollToScheduleAge(result.depletedAge);
                    } else {
                      flashAndScroll('pr-schedule-card', 'start');
                    }
                  }}
                  title="Jump to Annual Spending & Tax Schedule"
                />
                <SegmentedControl
                  size="sm"
                  ariaLabel="Valuation mode"
                  options={VALUATION_OPTIONS}
                  value={valuationMode}
                  onChange={(mode) => {
                    hasUserEditedRef.current = true;
                    onValuationModeChange(mode);
                  }}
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
                      if (
                        !runwayDrag?.active ||
                        state?.activeLabel === undefined ||
                        state?.activeLabel === null
                      ) {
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
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                    />
                    <Area
                      type="monotone"
                      dataKey="rrsp"
                      name="RRSP / RRIF"
                      stackId="1"
                      stroke="var(--chart-2)"
                      fill="var(--chart-2)"
                      fillOpacity={0.65}
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                    />
                    <Area
                      type="monotone"
                      dataKey="nonReg"
                      name="Non-Reg"
                      stackId="1"
                      stroke="var(--chart-3)"
                      fill="var(--chart-3)"
                      fillOpacity={0.65}
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                    />
                    <Area
                      type="monotone"
                      dataKey="cash"
                      name="Cash"
                      stackId="1"
                      stroke="var(--chart-4)"
                      fill="var(--chart-4)"
                      fillOpacity={0.65}
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                    />
                    {showCrashOverlay ? (
                      <Area
                        type="monotone"
                        dataKey="crashTotal"
                        name="Early Crash (−30%×3y)"
                        stroke="var(--negative)"
                        strokeWidth={2}
                        strokeDasharray="5 4"
                        fill="none"
                        isAnimationActive={!prefersReducedMotion}
                        animationDuration={320}
                        animationEasing="ease-out"
                      />
                    ) : null}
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
          <section id="pr-income-mix-card" className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Annual Income Mix</h2>
                <p className="card-subtitle title-with-info">
                  <span>
                    {pensionLabel}, {oasLabel}, Pensions &amp; gross portfolio withdrawals (
                    {isReal ? "today's CAD" : 'nominal CAD'}) · Click any bar to inspect year
                  </span>
                  <InfoTooltip
                    ariaLabel="About Annual Income Mix"
                    title="Annual Income Mix"
                    description={`Shows every dollar coming in each year to fund both your after-tax spending and your ${activeProvinceName} + Federal taxes. Guaranteed pensions reduce how much your portfolio has to carry.`}
                    align="left"
                  />
                </p>
              </div>
            </div>
            <div className="card-body">
              <div
                className="planner-chart-wrap"
                style={{ height: 260, cursor: 'pointer' }}
                onMouseDownCapture={(e) => {
                  incomeBrushDragRef.current = Boolean(
                    (e.target as Element | null)?.closest?.('.recharts-brush'),
                  );
                }}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={incomeChartData}
                    margin={{ top: 10, right: 12, left: 4, bottom: 4 }}
                    onClick={(state) => {
                      if (incomeBrushDragRef.current) return;
                      if (state?.activeLabel === undefined || state?.activeLabel === null) return;
                      const age = Number(state.activeLabel);
                      if (Number.isFinite(age)) {
                        scrollToScheduleAge(age);
                      }
                    }}
                  >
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
                    <Tooltip
                      content={
                        <IncomeMixTooltip
                          valuationMode={valuationMode}
                          pensionLabel={pensionLabel}
                          oasLabel={oasLabel}
                        />
                      }
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar
                      dataKey="qpp"
                      name={pensionLabel}
                      stackId="inc"
                      fill="var(--chart-1)"
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                      cursor="pointer"
                    />
                    <Bar
                      dataKey="oas"
                      name={oasLabel}
                      stackId="inc"
                      fill="var(--chart-2)"
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                      cursor="pointer"
                    />
                    <Bar
                      dataKey="pension"
                      name="Pension"
                      stackId="inc"
                      fill="var(--chart-3)"
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                      cursor="pointer"
                    />
                    <Bar
                      dataKey="draw"
                      name="Portfolio Draw"
                      stackId="inc"
                      fill="var(--chart-4)"
                      isAnimationActive={!prefersReducedMotion}
                      animationDuration={320}
                      animationEasing="ease-out"
                      cursor="pointer"
                    />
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
          <section id="pr-schedule-card" className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Annual Spending &amp; Tax Schedule</h2>
                <p className="card-subtitle title-with-info">
                  <span>
                    Year-by-year cash flow breakdown ({isReal ? "today's CAD" : 'nominal CAD'}) ·
                    Click any row for bucket draws &amp; marginal rate
                  </span>
                  <InfoTooltip
                    ariaLabel="About Annual Spending and Tax Schedule"
                    title="Spending & Tax Schedule"
                    description={`Row-by-row summary of your retirement cash flow. Eff. % is the combined ${activeProvinceName} + Federal effective tax rate for that year.`}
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
                    <th className="text-right">{pensionShort}+OAS+Pen</th>
                    <th className="text-right">Portfolio Draw</th>
                    <th className="text-right">{activeProvince}+Fed Tax</th>
                    <th className="text-right">Eff. %</th>
                    <th className="text-right">Ending Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.slice(1).map((row) => {
                    const guaranteed = isReal
                      ? row.guaranteedIncomeReal
                      : row.qppNominal + row.oasNominal + row.pensionNominal;
                    const isExpanded = expandedAges.has(row.age);
                    const hasShortfall = row.shortfallReal > 0.5;
                    const inflationFactor =
                      row.targetAfterTaxSpendingReal > 0
                        ? row.targetAfterTaxSpendingNominal / row.targetAfterTaxSpendingReal
                        : Math.pow(1 + inputs.inflationPct / 100, row.yearIndex);
                    const scale = isReal ? 1 : inflationFactor;

                    return (
                      <ScheduleRowGroup
                        key={row.age}
                        row={row}
                        guaranteed={guaranteed}
                        isReal={isReal}
                        isExpanded={isExpanded}
                        hasShortfall={hasShortfall}
                        scale={scale}
                        onToggle={() => toggleScheduleAge(row.age)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function ScheduleRowGroup({
  row,
  guaranteed,
  isReal,
  isExpanded,
  hasShortfall,
  scale,
  onToggle,
}: {
  row: PostRetirementYearRow;
  guaranteed: number;
  isReal: boolean;
  isExpanded: boolean;
  hasShortfall: boolean;
  scale: number;
  onToggle: () => void;
}) {
  return (
    <>
      <tr
        id={`pr-schedule-age-${row.age}`}
        className="is-clickable"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <td className="tabular-nums">
          <span className="pr-schedule-age-cell">
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{row.age}</span>
            <span className="text-muted" style={{ fontSize: '0.72rem' }}>
              {row.calendarYear}
            </span>
          </span>
        </td>
        <td>
          <div className="row-sm">
            <StatusBadge tone={PHASE_META[row.phase].tone} label={PHASE_META[row.phase].label} />
            {hasShortfall ? <StatusBadge tone="negative" label="Shortfall" /> : null}
          </div>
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
      {isExpanded ? (
        <tr className="pr-schedule-detail-row">
          <td colSpan={8}>
            <div className="pr-schedule-detail-grid tabular-nums">
              <div className="pr-schedule-buckets">
                <span className="pr-schedule-bucket-chip">
                  <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-1)' }} />
                  TFSA Draw: <strong><MoneyText amount={row.drawTfsaReal * scale} currency="CAD" /></strong>
                </span>
                <span className="pr-schedule-bucket-chip">
                  <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-2)' }} />
                  RRSP/RRIF Draw: <strong><MoneyText amount={row.drawRrspReal * scale} currency="CAD" /></strong>
                </span>
                <span className="pr-schedule-bucket-chip">
                  <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-3)' }} />
                  Non-Reg Draw: <strong><MoneyText amount={row.drawNonRegReal * scale} currency="CAD" /></strong>
                </span>
                <span className="pr-schedule-bucket-chip">
                  <span className="planner-legend-swatch" style={{ backgroundColor: 'var(--chart-4)' }} />
                  Cash Draw: <strong><MoneyText amount={row.drawCashReal * scale} currency="CAD" /></strong>
                </span>
              </div>
              <div className="row-sm">
                <span className="text-secondary">
                  Marginal rate: <strong>{formatPct(row.marginalTaxRatePct, false, 1)}</strong>
                </span>
                {hasShortfall ? (
                  <StatusBadge
                    tone="negative"
                    label={`Unfunded shortfall: ${formatCurrency(row.shortfallReal * scale, 'CAD')}`}
                  />
                ) : null}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

