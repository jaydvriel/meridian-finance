import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Brush,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowUpRight,
  BookmarkPlus,
  Compass,
  RotateCcw,
  Save,
  Trash2,
  Users,
} from 'lucide-react';
import {
  compareDebtVsInvest,
  runSimulation,
  scenarioToSimulationInputs,
  type SimulationInputs,
  type SimulationResult,
} from '@shared/simulation/engine';
import { MonteCarloStrategy } from '@shared/simulation/monteCarlo';
import { VOLATILITY_PRESETS } from '@shared/simulation/random';
import {
  splitTotalByProportions,
  type PostRetirementBuckets,
} from '@shared/simulation/postRetirement';
import type {
  CreatePlanningScenarioRequest,
  HouseholdSummaryResponse,
  InvestmentsOverviewResponse,
  InvestmentsScope,
  PlannerDefaultsResponse,
} from '@shared/types/api';
import type { PlanningScenario, ProvinceCode } from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import {
  EmptyState,
  InfoTooltip,
  Modal,
  MoneyText,
  RecommendationsBox,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
  PageBackButton,
} from '../components/ui';
import { useApp } from '../context/AppContext';
import { computeAgeFromDob, computeDateAtAge } from '../utils/dateOfBirth';
import {
  PostRetirementView,
  type PostRetirementValuationMode,
} from '../components/planner/PostRetirementView';
import { formatCompactCurrency, formatDate, formatPct } from '../utils/format';
import {
  buildAccountsHref,
  buildBankingHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildOverviewHref,
  buildTransactionsHref,
} from '../utils/navigation';
import './PlannerPage.css';

type ValuationMode = PostRetirementValuationMode;

const VALUATION_OPTIONS: ReadonlyArray<SegmentedOption<ValuationMode>> = [
  { value: 'real', label: "Real (Today's CAD)" },
  { value: 'nominal', label: 'Nominal CAD' },
];

const SCOPE_OPTIONS: ReadonlyArray<SegmentedOption<InvestmentsScope>> = [
  { value: 'personal', label: 'Me' },
  { value: 'household', label: 'Household' },
];

const RETURN_PRESETS = [
  { label: 'Conservative 5%', value: 5.0 },
  { label: 'Balanced 7%', value: 7.0 },
  { label: 'Growth 10%', value: 10.0 },
];

const COMPARE_COLORS = ['var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)'];
const MAX_OVERLAY_SCENARIOS = 3;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLatestEligibleRooms(d: PlannerDefaultsResponse, fhsaEligible: boolean) {
  const eligible = d.registeredRooms.filter((r) => fhsaEligible || r.accountType !== 'fhsa');
  if (eligible.length === 0) return [];
  const maxYear = Math.max(...eligible.map((r) => r.taxYear));
  return eligible.filter((r) => r.taxYear === maxYear);
}

function defaultsToSimulationInputs(
  d: PlannerDefaultsResponse,
  workspace: 'demo' | 'live',
  fhsaEligible: boolean,
  dobAge: number | null = null,
): SimulationInputs {
  const currentCashCad = round2(d.currentNetWorth - d.currentInvested + d.currentDebt);
  const firstScenario = d.scenarios[0];
  const latestRooms = getLatestEligibleRooms(d, fhsaEligible);
  const employerMatch = Math.max(0, d.employerMatchMonthlyCad ?? 0);
  return {
    currentCashCad,
    currentInvestedCad: d.currentInvested,
    currentDebtCad: d.currentDebt,
    debtAprPct: d.weightedDebtApr,
    monthlyDebtPayment: d.monthlyDebtPayment,
    extraDebtPayment: 0,
    monthlyIncome: d.monthlyIncome,
    monthlyExpenses: d.monthlyExpenses,
    monthlyContribution: round2(d.monthlyContribution + employerMatch),
    extraMonthlySavings: 0,
    expectedReturnPct: 7.0,
    inflationPct: 2.1,
    horizonYears: 20,
    safeWithdrawalRatePct: 4.0,
    startDate: workspace === 'demo' ? '2026-12-11' : getLocalTodayIso(),
    tfsaAnnualContribution:
      latestRooms.find((r) => r.accountType === 'tfsa')?.ytdContributions ?? 0,
    rrspAnnualContribution:
      latestRooms.find((r) => r.accountType === 'rrsp')?.ytdContributions ?? 0,
    fhsaAnnualContribution: fhsaEligible
      ? (latestRooms.find((r) => r.accountType === 'fhsa')?.ytdContributions ?? 0)
      : 0,
    currentAge: dobAge ?? firstScenario?.currentAge ?? 31,
    retirementAge: firstScenario?.retirementAge ?? 60,
  };
}

function formatMonthOffset(startDate: string, months: number): string {
  const [yStr, mStr] = startDate.split('-');
  const startYear = Number(yStr) || new Date().getFullYear();
  const startMonthZero = (Number(mStr) || 12) - 1;
  const totalMonths = startYear * 12 + startMonthZero + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  return formatDate(`${targetYear}-${String(targetMonth).padStart(2, '0')}`, 'short');
}

interface OverlaySeriesMeta {
  key: string;
  id: string;
  label: string;
  color: string;
  scenario: PlanningScenario;
  result: SimulationResult;
}

interface PlannerTooltipProps {
  active?: boolean;
  payload?: Array<{
    dataKey?: string | number;
    name?: string;
    value?: number;
    color?: string;
    payload?: Record<string, unknown>;
  }>;
  currentAge?: number | null;
}

function PlannerChartTooltip({ active, payload, currentAge }: PlannerTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const row = payload[0]?.payload;
  const year = Number(row?.year ?? 0);
  const calendarYear = String(row?.calendarYear ?? '');
  const ageAtYear =
    currentAge !== null && currentAge !== undefined ? Math.round(currentAge + year) : null;

  return (
    <div className="planner-tooltip">
      <div className="planner-tooltip-header">
        <span>
          Year {year} ({calendarYear})
        </span>
        {ageAtYear !== null ? <span>Age {ageAtYear}</span> : null}
      </div>
      <div className="planner-tooltip-list">
        {payload.map((entry) => {
          const val = Number(entry.value ?? 0);
          if (!Number.isFinite(val)) return null;
          return (
            <div key={String(entry.dataKey)} className="planner-tooltip-row">
              <span className="planner-tooltip-name">
                <span
                  className="planner-legend-swatch"
                  style={{ backgroundColor: entry.color }}
                />
                {entry.name}
              </span>
              <span className="planner-tooltip-val">
                <MoneyText amount={val} currency="CAD" />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PlannerPage() {
  const {
    workspace,
    province: appProvince,
    fhsaEligible,
    currentUser,
    refreshKey,
    bumpRefresh,
    notify,
  } = useApp();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const patchSearchParams = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mutate(next);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const rawPhaseParam = searchParams.get('phase');
  const rawScopeParam = searchParams.get('scope');
  const urlFocusParam = searchParams.get('focus');
  const urlScenarioParam = searchParams.get('scenario');
  const urlCompareParam = searchParams.get('compare');
  const rawModeParam = searchParams.get('mode');
  const urlHorizonParam = searchParams.get('horizon');
  const urlRangeParam = searchParams.get('range');
  const urlVolParam = searchParams.get('vol');
  const urlExtraDebtParam = searchParams.get('extraDebt');
  const urlExtraSavingsParam = searchParams.get('extraSavings');

  const hasHousehold = Boolean(currentUser?.householdId && workspace === 'live');
  const dobAge = useMemo(
    () => computeAgeFromDob(currentUser?.dateOfBirth),
    [currentUser?.dateOfBirth],
  );
  const [memberAgeOverrides, setMemberAgeOverrides] = useState<
    Record<string, { currentAge?: number; retirementAge?: number }>
  >({});
  const activeScope: InvestmentsScope =
    hasHousehold && rawScopeParam === 'household' ? 'household' : 'personal';

  const setActiveScope = useCallback(
    (nextScope: InvestmentsScope) => {
      patchSearchParams((next) => {
        if (nextScope === 'household') {
          next.set('scope', 'household');
          next.delete('scenario');
        } else {
          next.delete('scope');
        }
      });
    },
    [patchSearchParams],
  );

  const plannerPhase: 'retirement' | 'post-retirement' = useMemo(() => {
    if (rawPhaseParam === 'post-retirement') return 'post-retirement';
    if (rawPhaseParam === 'retirement') return 'retirement';
    if (urlFocusParam === 'risk' || urlFocusParam === 'schedule') return 'post-retirement';
    return 'retirement';
  }, [rawPhaseParam, urlFocusParam]);

  const setPlannerPhase = useCallback(
    (phase: 'retirement' | 'post-retirement') => {
      patchSearchParams((next) => {
        if (phase === 'retirement') {
          next.delete('phase');
        } else {
          next.set('phase', 'post-retirement');
        }
        next.delete('focus');
      });
    },
    [patchSearchParams],
  );

  const valuationMode: ValuationMode = rawModeParam === 'nominal' ? 'nominal' : 'real';
  const setValuationMode = useCallback(
    (mode: ValuationMode) => {
      patchSearchParams((next) => {
        if (mode === 'real') {
          next.delete('mode');
        } else {
          next.set('mode', 'nominal');
        }
      });
    },
    [patchSearchParams],
  );

  const showRange = urlRangeParam === '1';
  const setShowRange = useCallback(
    (nextRange: boolean) => {
      patchSearchParams((next) => {
        if (nextRange) {
          next.set('range', '1');
        } else {
          next.delete('range');
        }
      });
    },
    [patchSearchParams],
  );

  const volatilityPct = useMemo(() => {
    if (!urlVolParam) return VOLATILITY_PRESETS.balanced;
    const parsed = Number(urlVolParam);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 50) return parsed;
    return VOLATILITY_PRESETS.balanced;
  }, [urlVolParam]);

  const setVolatilityPct = useCallback(
    (nextVol: number) => {
      patchSearchParams((next) => {
        if (nextVol === VOLATILITY_PRESETS.balanced) {
          next.delete('vol');
        } else {
          next.set('vol', String(nextVol));
        }
      });
    },
    [patchSearchParams],
  );

  const [defaults, setDefaults] = useState<PlannerDefaultsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [householdSummary, setHouseholdSummary] = useState<HouseholdSummaryResponse | null>(null);
  const [householdInvestments, setHouseholdInvestments] =
    useState<InvestmentsOverviewResponse | null>(null);
  const [householdLoading, setHouseholdLoading] = useState<boolean>(false);
  const [householdError, setHouseholdError] = useState<string | null>(null);

  const [inputs, setInputs] = useState<SimulationInputs | null>(null);
  const [returnDraft, setReturnDraft] = useState<string | null>(null);
  const [showContributionsLine, setShowContributionsLine] = useState<boolean>(true);
  const [annualRetirementSpending, setAnnualRetirementSpending] = useState<number>(41400);
  const [retirementSpendingSynced, setRetirementSpendingSynced] = useState<boolean>(true);
  const [useSnapshotBalances, setUseSnapshotBalances] = useState<boolean>(false);
  const [showExtraSavingsField, setShowExtraSavingsField] = useState<boolean>(false);
  const [highlightedMilestone, setHighlightedMilestone] = useState<{
    calendarYear: string;
    label: string;
  } | null>(null);

  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [comparedIds, setComparedIds] = useState<string[]>([]);
  const [isDirty, setIsDirty] = useState<boolean>(false);

  // Scenario Modals
  const [saveModalOpen, setSaveModalOpen] = useState<boolean>(false);
  const [saveName, setSaveName] = useState<string>('');
  const [saveDescription, setSaveDescription] = useState<string>('');
  const [savingScenario, setSavingScenario] = useState<boolean>(false);
  const [deleteTarget, setDeleteTarget] = useState<PlanningScenario | null>(null);
  const [deletingScenario, setDeletingScenario] = useState<boolean>(false);

  const flashAndScrollElement = useCallback(
    (elementId: string, block: ScrollLogicalPosition = 'center') => {
      if (typeof document === 'undefined') return undefined;
      let rafId = 0;
      let timerId = 0;
      let attempts = 0;
      const tryLocate = () => {
        const el = document.getElementById(elementId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block });
          el.classList.remove('highlight-flash');
          void el.offsetWidth;
          el.classList.add('highlight-flash');
          timerId = window.setTimeout(() => {
            el.classList.remove('highlight-flash');
          }, 2100);
          return;
        }
        attempts += 1;
        if (attempts < 8) {
          rafId = window.requestAnimationFrame(tryLocate);
        }
      };
      rafId = window.requestAnimationFrame(tryLocate);
      return () => {
        window.cancelAnimationFrame(rafId);
        if (timerId) window.clearTimeout(timerId);
      };
    },
    [],
  );

  const buildScenarioInputsWithBalanceMode = useCallback(
    (
      scenario: PlanningScenario,
      d: PlannerDefaultsResponse,
      snapshotMode: boolean,
    ): SimulationInputs => {
      const startDate = workspace === 'demo' ? '2026-12-11' : getLocalTodayIso();
      const liveCashCad = round2(d.currentNetWorth - d.currentInvested + d.currentDebt);
      const overrides: Partial<SimulationInputs> = {
        startDate,
        safeWithdrawalRatePct: scenario.safeWithdrawalRatePct ?? 4.0,
      };
      if (!snapshotMode) {
        overrides.currentCashCad = liveCashCad;
        overrides.currentInvestedCad = d.currentInvested;
        overrides.currentDebtCad = d.currentDebt;
        overrides.debtAprPct = d.currentDebt > 0 ? d.weightedDebtApr : scenario.debtApr;
        overrides.monthlyDebtPayment =
          d.currentDebt > 0 ? d.monthlyDebtPayment : scenario.monthlyDebtPayment;
      }
      return scenarioToSimulationInputs(scenario, overrides);
    },
    [workspace],
  );

  const loadSeqRef = useRef(0);
  const urlScenarioRef = useRef(urlScenarioParam);
  urlScenarioRef.current = urlScenarioParam;
  const urlCompareRef = useRef(urlCompareParam);
  urlCompareRef.current = urlCompareParam;
  const urlHorizonRef = useRef(urlHorizonParam);
  urlHorizonRef.current = urlHorizonParam;
  const urlExtraDebtRef = useRef(urlExtraDebtParam);
  urlExtraDebtRef.current = urlExtraDebtParam;
  const urlExtraSavingsRef = useRef(urlExtraSavingsParam);
  urlExtraSavingsRef.current = urlExtraSavingsParam;

  const loadDefaults = useCallback(
    async (preserveEdits = false) => {
      const seq = ++loadSeqRef.current;
      setLoading((prev) => (preserveEdits ? prev : true));
      setError(null);
      try {
        const res = await api.planner.defaults(activeScope);
        if (seq !== loadSeqRef.current) return;
        setDefaults(res);

        if (!preserveEdits) {
          const matchedScenario = urlScenarioRef.current
            ? res.scenarios.find((s) => s.id === urlScenarioRef.current)
            : undefined;

          let nextInputs = matchedScenario
            ? buildScenarioInputsWithBalanceMode(matchedScenario, res, false)
            : defaultsToSimulationInputs(res, workspace, fhsaEligible, dobAge);

          const horizonVal = Number(urlHorizonRef.current);
          if (urlHorizonRef.current && Number.isFinite(horizonVal)) {
            nextInputs = {
              ...nextInputs,
              horizonYears: Math.min(40, Math.max(0, Math.round(horizonVal))),
            };
          }
          const extraDebtVal = Number(urlExtraDebtRef.current);
          if (urlExtraDebtRef.current && Number.isFinite(extraDebtVal) && extraDebtVal >= 0) {
            nextInputs = {
              ...nextInputs,
              extraDebtPayment: round2(extraDebtVal),
            };
          }
          const extraSavingsVal = Number(urlExtraSavingsRef.current);
          if (
            urlExtraSavingsRef.current &&
            Number.isFinite(extraSavingsVal) &&
            extraSavingsVal >= 0
          ) {
            nextInputs = {
              ...nextInputs,
              extraMonthlySavings: round2(extraSavingsVal),
            };
            if (extraSavingsVal > 0) setShowExtraSavingsField(true);
          }

          setInputs(nextInputs);
          if (
            matchedScenario &&
            matchedScenario.annualRetirementSpending !== undefined &&
            matchedScenario.annualRetirementSpending !== null
          ) {
            setAnnualRetirementSpending(matchedScenario.annualRetirementSpending);
            setRetirementSpendingSynced(false);
          } else {
            setAnnualRetirementSpending(Math.round(nextInputs.monthlyExpenses * 12));
            setRetirementSpendingSynced(true);
          }
          setActiveScenarioId(matchedScenario ? matchedScenario.id : null);
          setUseSnapshotBalances(false);
          setIsDirty(
            Boolean(
              (urlExtraDebtRef.current && Number.isFinite(extraDebtVal) && extraDebtVal > 0) ||
                (urlExtraSavingsRef.current &&
                  Number.isFinite(extraSavingsVal) &&
                  extraSavingsVal > 0),
            ),
          );

          if (urlCompareRef.current !== null) {
            const parsedIds = urlCompareRef.current
              .split(',')
              .map((s) => s.trim())
              .filter((id) => res.scenarios.some((s) => s.id === id))
              .slice(0, MAX_OVERLAY_SCENARIOS);
            setComparedIds(parsedIds);
          } else {
            // Pre-select up to 2 saved scenarios for immediate side-by-side visual context
            const defaultCompared = res.scenarios.slice(1, 3).map((s) => s.id);
            if (defaultCompared.length === 0 && res.scenarios.length > 0) {
              defaultCompared.push(res.scenarios[0].id);
            }
            setComparedIds(defaultCompared);
          }
        } else {
          setComparedIds((prev) =>
            prev.filter((id) => res.scenarios.some((s) => s.id === id)),
          );
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load planning defaults.');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [workspace, fhsaEligible, activeScope, buildScenarioInputsWithBalanceMode],
  );

  useEffect(() => {
    void loadDefaults(false);
  }, [refreshKey, loadDefaults]);

  // Fetch combined household investments + net worth when Household scope is active
  const householdLoadSeqRef = useRef(0);
  useEffect(() => {
    if (!hasHousehold || activeScope !== 'household') {
      householdLoadSeqRef.current += 1;
      setHouseholdLoading(false);
      setHouseholdError(null);
      return;
    }

    const seq = ++householdLoadSeqRef.current;
    setHouseholdLoading(true);
    setHouseholdError(null);

    void Promise.allSettled([
      api.investments.overview('1Y', { scope: 'household' }),
      api.system.household(),
    ]).then(([invRes, hhRes]) => {
      if (seq !== householdLoadSeqRef.current) return;

      const invData = invRes.status === 'fulfilled' ? invRes.value : null;
      const hhData = hhRes.status === 'fulfilled' ? hhRes.value : null;

      setHouseholdInvestments(invData);
      setHouseholdSummary(hhData);

      if (!invData && !hhData) {
        const firstErr =
          invRes.status === 'rejected'
            ? invRes.reason
            : hhRes.status === 'rejected'
              ? hhRes.reason
              : null;
        setHouseholdError(
          firstErr instanceof ApiError
            ? firstErr.message
            : 'Unable to load combined household balances.',
        );
      } else {
        setHouseholdError(null);
      }
      setHouseholdLoading(false);
    });
  }, [hasHousehold, activeScope, refreshKey]);

  const householdName =
    householdInvestments?.household?.name ??
    householdSummary?.household?.name ??
    currentUser?.householdName ??
    'Household';

  const householdMemberBreakdown = useMemo(() => {
    const invMembers = householdInvestments?.household?.members ?? [];
    const hhMembers = householdSummary?.members ?? [];
    const map = new Map<
      string,
      {
        id: string;
        displayName: string;
        portfolioCad: number | null;
        marketValueCad: number | null;
        cashCad: number | null;
        netWorthCad: number | null;
      }
    >();

    for (const m of invMembers) {
      map.set(m.id, {
        id: m.id,
        displayName: m.displayName || m.username,
        portfolioCad: round2(m.totalPortfolioCad),
        marketValueCad: round2(m.totalMarketValueCad),
        cashCad: round2(m.totalCashCad),
        netWorthCad: null,
      });
    }

    for (const m of hhMembers) {
      const existing = map.get(m.id);
      if (existing) {
        existing.netWorthCad = round2(m.netWorthCad);
      } else {
        map.set(m.id, {
          id: m.id,
          displayName: m.displayName || m.username,
          portfolioCad: null,
          marketValueCad: null,
          cashCad: null,
          netWorthCad: round2(m.netWorthCad),
        });
      }
    }

    return Array.from(map.values());
  }, [householdInvestments, householdSummary]);

  // React to incoming URL query updates (e.g., extraSavings, extraDebt, horizon, scenario, compare) after initial load
  const lastQuerySyncKeyRef = useRef<string>('');
  useEffect(() => {
    if (!defaults || !inputs) return;
    const key = `${location.key}|${urlScenarioParam ?? ''}|${urlCompareParam ?? ''}|${urlHorizonParam ?? ''}|${urlExtraDebtParam ?? ''}|${urlExtraSavingsParam ?? ''}`;
    if (lastQuerySyncKeyRef.current === '') {
      lastQuerySyncKeyRef.current = key;
      return;
    }
    if (lastQuerySyncKeyRef.current === key) return;
    lastQuerySyncKeyRef.current = key;

    if (urlScenarioParam && urlScenarioParam !== activeScenarioId) {
      const target = defaults.scenarios.find((s) => s.id === urlScenarioParam);
      if (target) {
        const nextInputs = buildScenarioInputsWithBalanceMode(target, defaults, useSnapshotBalances);
        setInputs(nextInputs);
        setActiveScenarioId(target.id);
        setIsDirty(false);
      }
    }
    if (urlCompareParam !== null) {
      const nextCompared = urlCompareParam
        .split(',')
        .map((s) => s.trim())
        .filter((id) => defaults.scenarios.some((s) => s.id === id))
        .slice(0, MAX_OVERLAY_SCENARIOS);
      setComparedIds(nextCompared);
    }
    if (urlHorizonParam) {
      const h = Number(urlHorizonParam);
      if (Number.isFinite(h)) {
        const clamped = Math.min(40, Math.max(0, Math.round(h)));
        if (clamped !== inputs.horizonYears) {
          setInputs((prev) => (prev ? { ...prev, horizonYears: clamped } : prev));
        }
      }
    }
    if (urlExtraDebtParam) {
      const d = Number(urlExtraDebtParam);
      if (Number.isFinite(d) && d >= 0 && round2(d) !== inputs.extraDebtPayment) {
        setInputs((prev) => (prev ? { ...prev, extraDebtPayment: round2(d) } : prev));
        setIsDirty(true);
      }
    }
    if (urlExtraSavingsParam) {
      const es = Number(urlExtraSavingsParam);
      if (Number.isFinite(es) && es >= 0 && round2(es) !== inputs.extraMonthlySavings) {
        setInputs((prev) => (prev ? { ...prev, extraMonthlySavings: round2(es) } : prev));
        if (es > 0) setShowExtraSavingsField(true);
        setIsDirty(true);
      }
    }
  }, [
    location.key,
    defaults,
    inputs,
    activeScenarioId,
    useSnapshotBalances,
    urlScenarioParam,
    urlCompareParam,
    urlHorizonParam,
    urlExtraDebtParam,
    urlExtraSavingsParam,
    buildScenarioInputsWithBalanceMode,
  ]);

  // Focus deep-link handler for Retirement phase
  const handledFocusKeyRef = useRef<string>('');
  useEffect(() => {
    if (!defaults || !inputs || plannerPhase !== 'retirement' || !urlFocusParam) {
      if (!urlFocusParam) handledFocusKeyRef.current = '';
      return;
    }
    const focusMap: Record<string, string> = {
      debt: 'planner-section-debt',
      fire: 'ctrl-fire-block',
      contributions: 'ctrl-contrib-block',
      milestones: 'planner-section-milestones',
    };
    const elementId = focusMap[urlFocusParam];
    if (!elementId) return;
    const key = `${location.key}|${plannerPhase}|${urlFocusParam}`;
    if (handledFocusKeyRef.current === key) return;
    handledFocusKeyRef.current = key;
    return flashAndScrollElement(elementId, 'center');
  }, [defaults, inputs, plannerPhase, urlFocusParam, location.key, flashAndScrollElement]);

  const updateInput = useCallback(
    <K extends keyof SimulationInputs>(key: K, value: SimulationInputs[K]) => {
      setInputs((prev) => {
        if (!prev) return prev;
        return { ...prev, [key]: value };
      });
      if (key === 'monthlyExpenses' && retirementSpendingSynced && typeof value === 'number') {
        setAnnualRetirementSpending(Math.round(value * 12));
      }
      if (key === 'horizonYears' && typeof value === 'number') {
        patchSearchParams((next) => {
          next.set('horizon', String(value));
        });
      } else if (key === 'extraDebtPayment' && typeof value === 'number') {
        patchSearchParams((next) => {
          if (value > 0) {
            next.set('extraDebt', String(Math.round(value)));
          } else {
            next.delete('extraDebt');
          }
        });
      } else if (key === 'extraMonthlySavings' && typeof value === 'number') {
        patchSearchParams((next) => {
          if (value > 0) {
            next.set('extraSavings', String(Math.round(value)));
          } else {
            next.delete('extraSavings');
          }
        });
      }
      setIsDirty(true);
    },
    [retirementSpendingSynced, patchSearchParams],
  );

  const swrPct = inputs?.safeWithdrawalRatePct ?? 4.0;
  const effectiveFireTargetCad = useMemo(() => {
    if (!inputs) return 0;
    const annual = retirementSpendingSynced
      ? inputs.monthlyExpenses * 12
      : annualRetirementSpending;
    return swrPct > 0 ? round2(annual / (swrPct / 100)) : 0;
  }, [inputs, retirementSpendingSynced, annualRetirementSpending, swrPct]);

  // Primary simulation runs instantaneously on client
  const primaryResult = useMemo<SimulationResult | null>(() => {
    if (!inputs) return null;
    return runSimulation(inputs);
  }, [inputs]);

  // Monte Carlo percentile bands (computed lazily, only when the range toggle is on)
  const mcResult = useMemo<SimulationResult | null>(() => {
    if (!inputs || !showRange) return null;
    return new MonteCarloStrategy({ volatilityPct, runs: 1000 }).run(inputs);
  }, [inputs, showRange, volatilityPct]);

  // Overlaid comparison simulations (up to 3 saved scenarios alongside Working Model = 4 total)
  const overlayScenarios = useMemo<OverlaySeriesMeta[]>(() => {
    if (!defaults || !inputs) return [];
    const selected = comparedIds
      .map((id) => defaults.scenarios.find((s) => s.id === id))
      .filter((s): s is PlanningScenario => Boolean(s))
      .slice(0, MAX_OVERLAY_SCENARIOS);

    return selected.map((scen, idx) => {
      const baseScenInputs = buildScenarioInputsWithBalanceMode(
        scen,
        defaults,
        useSnapshotBalances,
      );
      const scenInputs: SimulationInputs = {
        ...baseScenInputs,
        horizonYears: inputs.horizonYears,
        startDate: inputs.startDate,
      };
      return {
        key: `scen_${idx}`,
        id: scen.id,
        label: scen.name,
        color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
        scenario: scen,
        result: runSimulation(scenInputs),
      };
    });
  }, [defaults, comparedIds, inputs, useSnapshotBalances, buildScenarioInputsWithBalanceMode]);

  // Chart data sampled at annual intervals (month % 12 === 0) for crisp 60fps interaction
  const chartData = useMemo(() => {
    if (!primaryResult) return [];
    const primaryYearly = primaryResult.points.filter((p) => p.month % 12 === 0);

    return primaryYearly.map((pt, idx) => {
      const primaryVal = valuationMode === 'real' ? pt.realNetWorthCad : pt.netWorthCad;
      const inflationFactor = Math.pow(1 + (inputs?.inflationPct ?? 0) / 100, pt.year);
      const contribVal =
        valuationMode === 'real' && inflationFactor > 0
          ? round2(pt.cumulativeContributionsCad / inflationFactor)
          : pt.cumulativeContributionsCad;

      const row: Record<string, number | string> = {
        year: pt.year,
        calendarYear: pt.date.slice(0, 4),
        primary: primaryVal,
        contributions: contribVal,
      };

      const mcPt = mcResult?.points[pt.month];
      if (mcPt && mcPt.p10NetWorthCad !== undefined && mcPt.p90NetWorthCad !== undefined) {
        const f = valuationMode === 'real' && inflationFactor > 0 ? inflationFactor : 1;
        row.band = [round2(mcPt.p10NetWorthCad / f), round2(mcPt.p90NetWorthCad / f)] as never;
        row.p50 = round2((mcPt.p50NetWorthCad ?? 0) / f);
      }

      for (const overlay of overlayScenarios) {
        const overlayPt =
          overlay.result.points.find((p) => p.month === pt.month) ??
          overlay.result.points[idx * 12];
        if (overlayPt) {
          row[overlay.key] =
            valuationMode === 'real' ? overlayPt.realNetWorthCad : overlayPt.netWorthCad;
        }
      }

      return row;
    });
  }, [primaryResult, overlayScenarios, valuationMode, inputs?.inflationPct, mcResult]);

  // Debt vs Invest comparison
  const debtVsInvest = useMemo(() => {
    if (!inputs) return null;
    const comparisonExtra = inputs.extraDebtPayment > 0 ? inputs.extraDebtPayment : 300;
    return compareDebtVsInvest(inputs, comparisonExtra);
  }, [inputs]);

  const handleLoadScenario = (scenario: PlanningScenario, snapshotOverride?: boolean) => {
    if (!defaults) return;
    const snap = snapshotOverride ?? useSnapshotBalances;
    const nextInputs = buildScenarioInputsWithBalanceMode(scenario, defaults, snap);
    setInputs(nextInputs);
    if (
      scenario.annualRetirementSpending !== undefined &&
      scenario.annualRetirementSpending !== null
    ) {
      setAnnualRetirementSpending(scenario.annualRetirementSpending);
      setRetirementSpendingSynced(false);
    } else {
      setAnnualRetirementSpending(Math.round(nextInputs.monthlyExpenses * 12));
      setRetirementSpendingSynced(true);
    }
    setShowExtraSavingsField(nextInputs.extraMonthlySavings > 0);
    setActiveScenarioId(scenario.id);
    setIsDirty(false);
    patchSearchParams((next) => {
      next.set('scenario', scenario.id);
      next.set('horizon', String(nextInputs.horizonYears));
      if (nextInputs.extraDebtPayment > 0) {
        next.set('extraDebt', String(Math.round(nextInputs.extraDebtPayment)));
      } else {
        next.delete('extraDebt');
      }
      if (nextInputs.extraMonthlySavings > 0) {
        next.set('extraSavings', String(Math.round(nextInputs.extraMonthlySavings)));
      } else {
        next.delete('extraSavings');
      }
    });
  };

  const handleToggleSnapshotBalances = (checked: boolean) => {
    setUseSnapshotBalances(checked);
    if (!defaults || !inputs || !activeScenarioId) return;
    const activeScen = defaults.scenarios.find((s) => s.id === activeScenarioId);
    if (!activeScen) return;
    const liveCashCad = round2(defaults.currentNetWorth - defaults.currentInvested + defaults.currentDebt);
    const snapCashCad = round2(
      activeScen.currentNetWorth - activeScen.currentInvested + activeScen.currentDebt,
    );
    setInputs((prev) => {
      if (!prev) return prev;
      if (checked) {
        return {
          ...prev,
          currentCashCad: snapCashCad,
          currentInvestedCad: activeScen.currentInvested,
          currentDebtCad: activeScen.currentDebt,
          debtAprPct: activeScen.debtApr,
          monthlyDebtPayment: activeScen.monthlyDebtPayment,
        };
      }
      return {
        ...prev,
        currentCashCad: liveCashCad,
        currentInvestedCad: defaults.currentInvested,
        currentDebtCad: defaults.currentDebt,
        debtAprPct: defaults.currentDebt > 0 ? defaults.weightedDebtApr : activeScen.debtApr,
        monthlyDebtPayment:
          defaults.currentDebt > 0 ? defaults.monthlyDebtPayment : activeScen.monthlyDebtPayment,
      };
    });
  };

  const handleResetToDefaults = () => {
    if (!defaults) return;
    const baseInputs = defaultsToSimulationInputs(defaults, workspace, fhsaEligible, dobAge);
    setInputs(baseInputs);
    setAnnualRetirementSpending(Math.round(baseInputs.monthlyExpenses * 12));
    setRetirementSpendingSynced(true);
    setUseSnapshotBalances(false);
    setShowExtraSavingsField(false);
    setHighlightedMilestone(null);
    setActiveScenarioId(null);
    setIsDirty(false);
    patchSearchParams((next) => {
      next.delete('scenario');
      next.delete('horizon');
      next.delete('extraDebt');
      next.delete('extraSavings');
    });
    notify(
      activeScope === 'household'
        ? `Reset sliders to ${householdName} combined balances`
        : 'Reset sliders to your live workspace cash flow & balances',
      'info',
    );
  };

  const handleToggleOverlay = (scenarioId: string) => {
    const exists = comparedIds.includes(scenarioId);
    if (!exists && comparedIds.length >= MAX_OVERLAY_SCENARIOS) {
      notify(
        `Up to ${MAX_OVERLAY_SCENARIOS} saved scenarios can be overlaid alongside your Working Model (4 total).`,
        'warning',
      );
      return;
    }
    const nextIds = exists
      ? comparedIds.filter((id) => id !== scenarioId)
      : [...comparedIds, scenarioId];
    setComparedIds(nextIds);
    patchSearchParams((next) => {
      if (nextIds.length === 0) {
        next.delete('compare');
      } else {
        next.set('compare', nextIds.join(','));
      }
    });
  };

  const buildScenarioRequest = (
    name: string,
    description: string,
  ): CreatePlanningScenarioRequest => {
    const inp = inputs!;
    return {
      name,
      description,
      monthlyIncome: inp.monthlyIncome,
      monthlyExpenses: inp.monthlyExpenses,
      monthlyContribution: inp.monthlyContribution,
      currentNetWorth: round2(inp.currentCashCad + inp.currentInvestedCad - inp.currentDebtCad),
      currentInvested: inp.currentInvestedCad,
      currentDebt: inp.currentDebtCad,
      debtApr: inp.debtAprPct,
      monthlyDebtPayment: inp.monthlyDebtPayment,
      expectedReturnPct: inp.expectedReturnPct,
      inflationPct: inp.inflationPct,
      horizonYears: inp.horizonYears,
      extraMonthlySavings: inp.extraMonthlySavings,
      extraDebtPayment: inp.extraDebtPayment,
      tfsaAnnualContribution: inp.tfsaAnnualContribution ?? 0,
      rrspAnnualContribution: inp.rrspAnnualContribution ?? 0,
      fhsaAnnualContribution: inp.fhsaAnnualContribution ?? 0,
      retirementAge: inp.retirementAge ?? null,
      currentAge: inp.currentAge ?? null,
      safeWithdrawalRatePct: inp.safeWithdrawalRatePct ?? 4.0,
      annualRetirementSpending: retirementSpendingSynced
        ? null
        : round2(annualRetirementSpending),
    };
  };

  const handleSaveActiveScenario = async () => {
    if (!inputs || !defaults) return;
    const existing = activeScenarioId
      ? defaults.scenarios.find((s) => s.id === activeScenarioId)
      : null;

    if (!existing) {
      setSaveName('');
      setSaveDescription('');
      setSaveModalOpen(true);
      return;
    }

    setSavingScenario(true);
    try {
      const payload = buildScenarioRequest(existing.name, existing.description);
      const res = await api.planner.updateScenario(existing.id, payload, activeScope);
      setDefaults((prev) =>
        prev
          ? {
              ...prev,
              scenarios: prev.scenarios.map((s) => (s.id === res.scenario.id ? res.scenario : s)),
            }
          : prev,
      );
      setIsDirty(false);
      bumpRefresh();
      notify(`Updated "${res.scenario.name}"`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save scenario', 'error');
    } finally {
      setSavingScenario(false);
    }
  };

  const openSaveAsNewModal = () => {
    const active = activeScenarioId
      ? defaults?.scenarios.find((s) => s.id === activeScenarioId)
      : null;
    setSaveName(active ? `${active.name} (Copy)` : 'Custom Projection');
    setSaveDescription(active?.description ?? '');
    setSaveModalOpen(true);
  };

  const handleCreateScenarioSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!inputs) return;
    const trimmedName = saveName.trim();
    if (!trimmedName) {
      notify('Please enter a scenario name', 'warning');
      return;
    }

    setSavingScenario(true);
    try {
      const res = await api.planner.createScenario(
        buildScenarioRequest(trimmedName, saveDescription.trim()),
        activeScope,
      );
      setDefaults((prev) =>
        prev
          ? { ...prev, scenarios: [...prev.scenarios, res.scenario] }
          : prev,
      );
      setActiveScenarioId(res.scenario.id);
      setIsDirty(false);
      setSaveModalOpen(false);
      patchSearchParams((next) => {
        next.set('scenario', res.scenario.id);
      });
      bumpRefresh();
      notify(`Saved scenario "${res.scenario.name}"`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create scenario', 'error');
    } finally {
      setSavingScenario(false);
    }
  };

  const handleConfirmDeleteScenario = async () => {
    if (!deleteTarget) return;
    setDeletingScenario(true);
    try {
      await api.planner.deleteScenario(deleteTarget.id, activeScope);
      const deletedId = deleteTarget.id;
      setDefaults((prev) =>
        prev
          ? {
              ...prev,
              scenarios: prev.scenarios.filter((s) => s.id !== deletedId),
            }
          : prev,
      );
      const nextCompared = comparedIds.filter((id) => id !== deletedId);
      setComparedIds(nextCompared);
      if (activeScenarioId === deletedId) {
        setActiveScenarioId(null);
      }
      patchSearchParams((next) => {
        if (activeScenarioId === deletedId) next.delete('scenario');
        if (nextCompared.length === 0) {
          next.delete('compare');
        } else {
          next.set('compare', nextCompared.join(','));
        }
      });
      setDeleteTarget(null);
      bumpRefresh();
      notify(`Deleted scenario "${deleteTarget.name}"`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete scenario', 'error');
    } finally {
      setDeletingScenario(false);
    }
  };

  // Derived left-column metrics
  const monthlySurplus = useMemo(() => {
    if (!inputs) return 0;
    const debtOut = inputs.currentDebtCad > 0 ? inputs.monthlyDebtPayment + inputs.extraDebtPayment : 0;
    return inputs.monthlyIncome - inputs.monthlyExpenses - debtOut;
  }, [inputs]);

  const totalMonthlyInvested = useMemo(() => {
    if (!inputs) return 0;
    return inputs.monthlyContribution + inputs.extraMonthlySavings;
  }, [inputs]);

  const savingsRatePct = useMemo(() => {
    if (!inputs || inputs.monthlyIncome <= 0) return 0;
    return (totalMonthlyInvested / inputs.monthlyIncome) * 100;
  }, [inputs, totalMonthlyInvested]);

  const handleSavingsRateChange = useCallback(
    (rawPct: number) => {
      if (!inputs || inputs.monthlyIncome <= 0) return;
      const clampedPct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 0;
      const targetTotalInvested = Math.round((inputs.monthlyIncome * clampedPct) / 100);
      const nextContribution = Math.max(0, targetTotalInvested - inputs.extraMonthlySavings);
      updateInput('monthlyContribution', nextContribution);
    },
    [inputs, updateInput],
  );

  const expensesDeltaPct = useMemo(() => {
    if (!defaults || !inputs || defaults.monthlyExpenses <= 0) return null;
    return ((inputs.monthlyExpenses - defaults.monthlyExpenses) / defaults.monthlyExpenses) * 100;
  }, [defaults, inputs]);

  // Compound summary metrics
  const compoundSummary = useMemo(() => {
    if (!primaryResult || !inputs) return null;
    const inflationFactor = Math.pow(1 + inputs.inflationPct / 100, inputs.horizonYears);

    const displayNetWorth =
      valuationMode === 'real'
        ? primaryResult.finalRealNetWorthCad
        : primaryResult.finalNetWorthCad;
    const alternateNetWorth =
      valuationMode === 'real'
        ? primaryResult.finalNetWorthCad
        : primaryResult.finalRealNetWorthCad;

    const displayContributions =
      valuationMode === 'real' && inflationFactor > 0
        ? round2(primaryResult.totalContributionsCad / inflationFactor)
        : primaryResult.totalContributionsCad;

    const displayInvested =
      valuationMode === 'real' && inflationFactor > 0
        ? round2(primaryResult.finalInvestedCad / inflationFactor)
        : primaryResult.finalInvestedCad;

    const displayGrowth = round2(displayInvested - displayContributions);

    const contribSharePct =
      displayInvested > 0
        ? Math.min(100, Math.max(0, (displayContributions / displayInvested) * 100))
        : 100;
    const growthSharePct = Math.max(0, 100 - contribSharePct);

    const monthlyPassiveIncome = round2((displayInvested * (swrPct / 100)) / 12);

    return {
      displayNetWorth,
      alternateNetWorth,
      displayContributions,
      displayGrowth,
      displayInvested,
      contribSharePct,
      growthSharePct,
      monthlyPassiveIncome,
    };
  }, [primaryResult, inputs, valuationMode, swrPct]);

  // Milestones enriched with custom FIRE target support
  const displayMilestones = useMemo(() => {
    if (!primaryResult || !inputs) return [];
    const baseMilestones = primaryResult.milestones.filter((m) => m.id !== 'fire');

    const firePoint =
      effectiveFireTargetCad > 0
        ? primaryResult.points.find((p) => p.investedCad >= effectiveFireTargetCad)
        : undefined;

    const fireMilestone = {
      id: 'fire',
      label: 'FIRE Target',
      targetValueCad: effectiveFireTargetCad,
      reached: Boolean(firePoint),
      month: firePoint ? firePoint.month : null,
      year: firePoint ? firePoint.year : null,
      date: firePoint ? firePoint.date : null,
    };

    const debtFree = baseMilestones.find((m) => m.id === 'debt-free');
    const netWorthOnes = baseMilestones.filter((m) => m.id !== 'debt-free');
    return [...(debtFree ? [debtFree] : []), ...netWorthOnes, fireMilestone];
  }, [primaryResult, inputs, effectiveFireTargetCad]);

  const activeScenario = useMemo(() => {
    if (!defaults || !activeScenarioId) return null;
    return defaults.scenarios.find((s) => s.id === activeScenarioId) ?? null;
  }, [defaults, activeScenarioId]);

  const { latestRoomYear, totalRegisteredRoomRemaining } = useMemo(() => {
    if (!defaults || defaults.registeredRooms.length === 0) {
      return { latestRoomYear: new Date().getFullYear(), totalRegisteredRoomRemaining: 0 };
    }
    const latest = getLatestEligibleRooms(defaults, fhsaEligible);
    const year = latest[0]?.taxYear ?? new Date().getFullYear();
    const sum = latest.reduce((acc, r) => acc + Math.max(0, r.remainingRoom), 0);
    return { latestRoomYear: year, totalRegisteredRoomRemaining: sum };
  }, [defaults, fhsaEligible]);

  // Live investable + liquid cash bucket proportions (excludes non-investable property/asset accounts)
  const { liveBucketProportions, postRetirementDefaultTotal } = useMemo(() => {
    if (!defaults || !primaryResult || !inputs) {
      return {
        liveBucketProportions: { tfsa: 0, rrsp: 0, nonReg: 0, cash: 0 } as PostRetirementBuckets,
        postRetirementDefaultTotal: primaryResult?.finalRealNetWorthCad ?? 0,
      };
    }
    const b = defaults.balancesByAccountType;
    if (!b) {
      return {
        liveBucketProportions: { tfsa: 0, rrsp: 0, nonReg: 0, cash: 0 } as PostRetirementBuckets,
        postRetirementDefaultTotal: primaryResult.finalRealNetWorthCad,
      };
    }
    const proportions: PostRetirementBuckets = {
      tfsa: Math.max(0, b.tfsa + (fhsaEligible ? b.fhsa : 0)),
      rrsp: Math.max(0, b.rrsp + (!fhsaEligible ? b.fhsa : 0)),
      nonReg: Math.max(0, b.nonReg),
      cash: Math.max(0, b.cash),
    };
    const liveInvestableAndCash = b.tfsa + b.rrsp + b.fhsa + b.nonReg + b.cash;
    const livePureNetWorth = liveInvestableAndCash - defaults.currentDebt;
    const nonInvestableAssetCad = Math.max(
      0,
      round2(defaults.currentNetWorth - livePureNetWorth),
    );
    const lastPt = primaryResult.points[primaryResult.points.length - 1];
    const inflationFactor = Math.pow(1 + inputs.inflationPct / 100, inputs.horizonYears);
    const investableAtEnd = lastPt
      ? Math.max(
          0,
          round2(
            (lastPt.investedCad +
              Math.max(0, lastPt.cashCad - nonInvestableAssetCad) -
              lastPt.debtCad) /
              (inflationFactor > 0 ? inflationFactor : 1),
          ),
        )
      : primaryResult.finalRealNetWorthCad;
    return {
      liveBucketProportions: proportions,
      postRetirementDefaultTotal: investableAtEnd,
    };
  }, [defaults, primaryResult, inputs, fhsaEligible]);

  const startCalendarYear = useMemo(() => {
    const parsed = Number((inputs?.startDate ?? '').slice(0, 4));
    return Number.isFinite(parsed) && parsed > 1900 ? parsed : new Date().getFullYear();
  }, [inputs?.startDate]);

  const baselineDefaults = defaults;

  const effectiveProvince: ProvinceCode = (defaults?.province ?? appProvince) as ProvinceCode;

  return (
    <div className="planner-page">
      <div className="page-header">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Planning Lab</h1>
          </div>
          <p className="page-subtitle">
            {plannerPhase === 'retirement'
              ? activeScope === 'household'
                ? `Combined wealth trajectories and FIRE modeling for ${householdName}. Personal saved scenarios stay untouched.`
                : 'Interactive wealth trajectories, FIRE target modeling, and debt-vs-invest tradeoffs powered by your live ledger.'
              : activeScope === 'household'
                ? `Model combined post-retirement drawdown and income for ${householdName} from your shared household balance.`
                : 'Once you have retired, plan your monthly spending, CPP/QPP, OAS & pension income, and how long your portfolio lasts.'}
          </p>
        </div>
      </div>

      <div className="planner-phase-toggle-wrap">
        <div
          className={`planner-phase-toggle${plannerPhase === 'post-retirement' ? ' is-post' : ''}`}
          role="tablist"
          aria-label="Planning phase"
        >
          <span className="planner-phase-thumb" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            aria-selected={plannerPhase === 'retirement'}
            className={`planner-phase-btn${plannerPhase === 'retirement' ? ' is-active' : ''}`}
            onClick={() => setPlannerPhase('retirement')}
          >
            Retirement
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={plannerPhase === 'post-retirement'}
            className={`planner-phase-btn${plannerPhase === 'post-retirement' ? ' is-active' : ''}`}
            onClick={() => setPlannerPhase('post-retirement')}
          >
            Post-Retirement
          </button>
        </div>

        {hasHousehold ? (
          <div className="planner-scope-toggle-wrap">
            <SegmentedControl
              size="sm"
              ariaLabel="Planning scope"
              options={SCOPE_OPTIONS}
              value={activeScope}
              onChange={setActiveScope}
            />
          </div>
        ) : null}
      </div>

      {activeScope === 'household' ? (
        <section
          className="card planner-household-banner"
          aria-label={`${householdName} combined household summary`}
        >
          <div className="planner-household-banner-top">
            <div className="planner-household-title">
              <span className="planner-household-icon" aria-hidden="true">
                <Users size={15} />
              </span>
              <strong>{householdName}</strong>
              <StatusBadge tone="benchmark" label="Unified shared plan" />
            </div>
            {baselineDefaults && !householdLoading && !householdError ? (
              <div className="planner-household-totals">
                <span className="planner-household-total-item">
                  <span className="micro-label">Combined Net Worth</span>
                  <strong className="tabular-nums">
                    <MoneyText
                      amount={baselineDefaults.currentNetWorth}
                      currency="CAD"
                      decimals={0}
                    />
                  </strong>
                </span>
                <span className="planner-household-total-item">
                  <span className="micro-label">Combined Portfolio</span>
                  <strong className="tabular-nums">
                    <MoneyText
                      amount={
                        householdInvestments
                          ? householdInvestments.totalPortfolioCad
                          : baselineDefaults.currentInvested
                      }
                      currency="CAD"
                      decimals={0}
                    />
                  </strong>
                </span>
              </div>
            ) : null}
          </div>

          {householdLoading ? (
            <p className="planner-household-note">Loading combined household balances…</p>
          ) : householdError ? (
            <p className="planner-household-note text-warning">{householdError}</p>
          ) : householdMemberBreakdown.length > 0 ? (
            <div className="planner-household-members">
              {householdMemberBreakdown.map((member) => (
                <div key={member.id} className="planner-household-member-chip">
                  <span className="planner-household-member-name">{member.displayName}</span>
                  <span className="planner-household-member-value tabular-nums">
                    {member.portfolioCad !== null ? (
                      <MoneyText amount={member.portfolioCad} currency="CAD" decimals={0} />
                    ) : member.netWorthCad !== null ? (
                      <MoneyText amount={member.netWorthCad} currency="CAD" decimals={0} />
                    ) : null}
                  </span>
                  {member.netWorthCad !== null && member.portfolioCad !== null ? (
                    <span className="planner-household-member-sub tabular-nums">
                      NW <MoneyText amount={member.netWorthCad} currency="CAD" compact />
                    </span>
                  ) : member.marketValueCad !== null && member.cashCad !== null ? (
                    <span className="planner-household-member-sub tabular-nums">
                      <MoneyText amount={member.cashCad} currency="CAD" compact /> cash
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {loading && !inputs ? (
        <div className="card card-body">
          <div className="skeleton-block" style={{ height: 320 }} />
        </div>
      ) : error && !inputs ? (
        <div className="card">
          <EmptyState
            icon={<Compass size={20} />}
            title="Could not load Planning Lab"
            description={error}
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void loadDefaults(false);
                }}
              >
                Retry
              </button>
            }
          />
        </div>
      ) : defaults && inputs && primaryResult ? (
        plannerPhase === 'post-retirement' ? (
          <div key="post-retirement" className="planner-phase-panel">
            <PostRetirementView
              workspace={workspace}
              scope={activeScope}
              householdMembers={defaults.householdMembers ?? []}
              householdName={householdName}
              defaultProvince={effectiveProvince}
              defaultBuckets={splitTotalByProportions(
                postRetirementDefaultTotal,
                liveBucketProportions,
              )}
              defaultRetirementAge={inputs.retirementAge ?? 60}
              defaultMonthlySpendingCad={
                retirementSpendingSynced
                  ? inputs.monthlyExpenses > 0
                    ? inputs.monthlyExpenses
                    : defaults.monthlyExpenses
                  : Math.round(annualRetirementSpending / 12)
              }
              defaultInflationPct={inputs.inflationPct}
              valuationMode={valuationMode}
              onValuationModeChange={setValuationMode}
              hasExplicitModeParam={rawModeParam === 'real' || rawModeParam === 'nominal'}
              volatilityPct={volatilityPct}
              onVolatilityChange={setVolatilityPct}
              onReturnToRetirement={() => setPlannerPhase('retirement')}
              initialFocus={urlFocusParam}
            />
          </div>
        ) : (
          <div key="retirement" className="planner-phase-panel">
            {/* Scenario Toolbar */}
            <section className="card scenario-toolbar" aria-label="Planning scenarios">
            <div className="scenario-toolbar-top">
              <div className="row-sm row-wrap">
                <span className="micro-label">Saved Scenarios &amp; Overlay Comparison</span>
                <StatusBadge
                  tone="neutral"
                  label={`${comparedIds.length + 1}/4 on chart`}
                />
                {isDirty ? (
                  <StatusBadge dot tone="warning" label="Unsaved slider tweaks" />
                ) : activeScenario ? (
                  <StatusBadge dot tone="positive" label={`Loaded: ${activeScenario.name}`} />
                ) : activeScope === 'household' ? (
                  <StatusBadge dot tone="benchmark" label={`${householdName} Baseline`} />
                ) : (
                  <StatusBadge dot tone="benchmark" label="Live Workspace Baseline" />
                )}
                {activeScenario ? (
                  <label
                    className="planner-snapshot-toggle"
                    title="When unchecked, saved scenario assumptions project onto today's live account balances."
                  >
                    <input
                      type="checkbox"
                      checked={useSnapshotBalances}
                      onChange={(e) => handleToggleSnapshotBalances(e.target.checked)}
                    />
                    <span>Use saved snapshot balances</span>
                  </label>
                ) : null}
              </div>

              <div className="scenario-toolbar-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleResetToDefaults}
                >
                  <RotateCcw size={14} />
                  <span>
                    {activeScope === 'household'
                      ? 'Reset to Household Numbers'
                      : 'Reset to My Real Numbers'}
                  </span>
                </button>

                {activeScenario ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={savingScenario}
                    onClick={() => {
                      void handleSaveActiveScenario();
                    }}
                  >
                    <Save size={14} />
                    <span>{savingScenario ? 'Saving…' : 'Save Scenario'}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={openSaveAsNewModal}
                >
                  <BookmarkPlus size={14} />
                  <span>{activeScenario ? 'Save As New' : 'Save Scenario'}</span>
                </button>

                {activeScenario ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setDeleteTarget(activeScenario)}
                  >
                    <Trash2 size={14} />
                    <span>Delete</span>
                  </button>
                ) : null}
              </div>
            </div>

            <div className="scenario-chips-row">
              {defaults.scenarios.length === 0 ? (
                <span className="text-muted" style={{ fontSize: '0.8125rem' }}>
                  No saved scenarios yet. Adjust the sliders below and click Save Scenario to compare projections.
                </span>
              ) : (
                defaults.scenarios.map((scen) => {
                  const isLoaded = activeScenarioId === scen.id;
                  const overlayIdx = comparedIds.indexOf(scen.id);
                  const isOverlaid = overlayIdx !== -1;
                  const swatchColor = isOverlaid
                    ? COMPARE_COLORS[overlayIdx % COMPARE_COLORS.length]
                    : undefined;

                  return (
                    <div
                      key={scen.id}
                      className={`scenario-chip ${isLoaded ? 'is-active' : ''}`}
                      title={scen.description || scen.name}
                    >
                      <label
                        className="scenario-chip-check"
                        title="Toggle overlay comparison on chart"
                      >
                        <input
                          type="checkbox"
                          checked={isOverlaid}
                          onChange={() => handleToggleOverlay(scen.id)}
                          aria-label={`Overlay ${scen.name} on comparison chart`}
                        />
                        {isOverlaid && swatchColor ? (
                          <span
                            className="scenario-chip-swatch"
                            style={{ backgroundColor: swatchColor }}
                          />
                        ) : null}
                      </label>

                      <button
                        type="button"
                        className="scenario-chip-btn"
                        onClick={() => handleLoadScenario(scen)}
                      >
                        {scen.name}
                      </button>

                      <button
                        type="button"
                        className="scenario-chip-delete"
                        onClick={() => setDeleteTarget(scen)}
                        aria-label={`Delete ${scen.name}`}
                        title={`Delete ${scen.name}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Main Left Controls / Right Live Canvas */}
          <div className="planner-workspace-grid">
            {/* Left Controls Column */}
            <aside className="card planner-controls-card" aria-label="Simulation parameters">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Model Controls</h2>
                  <p className="card-subtitle">
                    Zero-latency sandbox: real balances are never mutated
                  </p>
                </div>
              </div>

              <div
                className="card-body planner-controls-body"
                onFocusCapture={(e) => {
                  const target = e.target;
                  if (!(target instanceof HTMLInputElement) || target.type !== 'number') {
                    return;
                  }
                  target.select();
                  const handleMouseUp = () => {
                    requestAnimationFrame(() => target.select());
                  };
                  target.addEventListener('mouseup', handleMouseUp, { once: true });
                  window.setTimeout(() => {
                    target.removeEventListener('mouseup', handleMouseUp);
                  }, 300);
                }}
              >
                {/* 1. Monthly Net Salary */}
                <div className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-income" className="control-label">
                      Monthly Net Salary
                    </label>
                    <div className="input-group control-inline-input">
                      <span className="input-group-addon">$</span>
                      <input
                        id="ctrl-income"
                        type="number"
                        min={0}
                        max={25000}
                        step={100}
                        className="input input-sm"
                        value={Math.round(inputs.monthlyIncome)}
                        onChange={(e) =>
                          updateInput('monthlyIncome', Math.max(0, Number(e.target.value) || 0))
                        }
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Monthly Net Salary slider"
                    className="planner-range"
                    min={0}
                    max={25000}
                    step={100}
                    value={Math.min(25000, inputs.monthlyIncome)}
                    onChange={(e) => updateInput('monthlyIncome', Number(e.target.value))}
                  />
                  <div className="control-meta-row">
                    <span>$0</span>
                    <Link
                      to={buildBudgetHref({ tab: 'salary' })}
                      className="planner-provenance-link"
                      title="Open Salary Studio in Budget"
                    >
                      {activeScope === 'household' ? 'Household baseline: ' : 'Real baseline: '}
                      <MoneyText
                        amount={(baselineDefaults ?? defaults).monthlyIncome}
                        currency="CAD"
                        decimals={0}
                      />
                    </Link>
                    <span>$25,000</span>
                  </div>
                </div>

                {/* 2. Monthly Living Expenses & Budget Adjustment */}
                <div className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-expenses" className="control-label">
                      Monthly Living Expenses
                    </label>
                    <div className="input-group control-inline-input">
                      <span className="input-group-addon">$</span>
                      <input
                        id="ctrl-expenses"
                        type="number"
                        min={0}
                        max={20000}
                        step={50}
                        className="input input-sm"
                        value={Math.round(inputs.monthlyExpenses)}
                        onChange={(e) =>
                          updateInput('monthlyExpenses', Math.max(0, Number(e.target.value) || 0))
                        }
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Monthly Living Expenses slider"
                    className="planner-range"
                    min={0}
                    max={Math.max(12000, Math.ceil((defaults.monthlyExpenses * 2) / 500) * 500)}
                    step={50}
                    value={inputs.monthlyExpenses}
                    onChange={(e) => updateInput('monthlyExpenses', Number(e.target.value))}
                  />
                  <div className="control-presets-row">
                    {defaults.monthlyExpenses > 0 ? (
                      <>
                        {[-50, -25, -10, 0, 10].map((pct) => {
                          const targetVal = Math.round(defaults.monthlyExpenses * (1 + pct / 100));
                          const active = Math.abs(inputs.monthlyExpenses - targetVal) < 5;
                          return (
                            <button
                              key={pct}
                              type="button"
                              className={`preset-pill-btn ${active ? 'is-active' : ''}`}
                              onClick={() => updateInput('monthlyExpenses', targetVal)}
                            >
                              {pct === 0 ? 'Real Base' : `${pct > 0 ? '+' : ''}${pct}%`}
                            </button>
                          );
                        })}
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="preset-pill-btn"
                      onClick={() =>
                        updateInput('monthlyExpenses', Math.max(0, Math.round(inputs.monthlyExpenses - 250)))
                      }
                    >
                      -$250
                    </button>
                    <button
                      type="button"
                      className="preset-pill-btn"
                      onClick={() =>
                        updateInput('monthlyExpenses', Math.round(inputs.monthlyExpenses + 250))
                      }
                    >
                      +$250
                    </button>
                  </div>

                  <div className="surplus-readout-strip">
                    <div className="surplus-readout-item">
                      <Link
                        to={buildBudgetHref()}
                        className="micro-label planner-provenance-link"
                        title="Open Budget overview"
                      >
                        Monthly Surplus
                      </Link>
                      <span className="surplus-readout-val">
                        <MoneyText amount={monthlySurplus} currency="CAD" signed colorize />
                      </span>
                    </div>
                    <div className="surplus-readout-item">
                      <label htmlFor="ctrl-savings-rate" className="micro-label">
                        Savings Rate
                      </label>
                      <div className="surplus-rate-edit-row">
                        <div className="input-group surplus-rate-input">
                          <input
                            id="ctrl-savings-rate"
                            type="number"
                            min={0}
                            max={100}
                            step={1}
                            className={`input input-sm tabular-nums ${
                              savingsRatePct >= 20
                                ? 'text-positive'
                                : savingsRatePct > 0
                                  ? 'text-primary'
                                  : 'text-negative'
                            }`}
                            value={Math.round(savingsRatePct * 10) / 10}
                            disabled={inputs.monthlyIncome <= 0}
                            title="Change to auto-adjust your monthly investment contribution"
                            onChange={(e) => handleSavingsRateChange(Number(e.target.value))}
                          />
                          <span className="input-group-addon">%</span>
                        </div>
                        {expensesDeltaPct !== null && Math.abs(expensesDeltaPct) >= 1 ? (
                          <Link
                            to={buildBudgetHref()}
                            className="text-muted surplus-rate-delta planner-provenance-link"
                            title="Inspect expense baseline in Budget"
                          >
                            ({formatPct(expensesDeltaPct, true, 0)} exp)
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3. Monthly Investment Contribution */}
                <div id="ctrl-contrib-block" className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-contrib" className="control-label">
                      Monthly Investment Contribution
                    </label>
                    <div className="input-group control-inline-input">
                      <span className="input-group-addon">$</span>
                      <input
                        id="ctrl-contrib"
                        type="number"
                        min={0}
                        max={15000}
                        step={50}
                        className="input input-sm"
                        value={Math.round(inputs.monthlyContribution)}
                        onChange={(e) =>
                          updateInput('monthlyContribution', Math.max(0, Number(e.target.value) || 0))
                        }
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Monthly Investment Contribution slider"
                    className="planner-range"
                    min={0}
                    max={Math.max(8000, Math.ceil((inputs.monthlyIncome || 5000) / 500) * 500)}
                    step={50}
                    value={inputs.monthlyContribution}
                    onChange={(e) => updateInput('monthlyContribution', Number(e.target.value))}
                  />
                  {(showExtraSavingsField || inputs.extraMonthlySavings > 0) ? (
                    <div className="planner-extra-savings-strip">
                      <label htmlFor="ctrl-extra-savings" style={{ fontWeight: 500 }}>
                        Extra monthly savings
                      </label>
                      <div className="row-sm">
                        <div className="input-group planner-extra-savings-input">
                          <span className="input-group-addon">$</span>
                          <input
                            id="ctrl-extra-savings"
                            type="number"
                            min={0}
                            step={25}
                            className="input input-sm tabular-nums"
                            value={Math.round(inputs.extraMonthlySavings)}
                            onChange={(e) =>
                              updateInput(
                                'extraMonthlySavings',
                                Math.max(0, Number(e.target.value) || 0),
                              )
                            }
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 26, padding: '0 6px', fontSize: '0.72rem' }}
                          onClick={() => {
                            updateInput('extraMonthlySavings', 0);
                            setShowExtraSavingsField(false);
                          }}
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="control-meta-row">
                    <span>
                      <Link
                        to={buildTransactionsHref({ bucket: 'savings' })}
                        className="planner-provenance-link"
                        title="View savings transactions"
                      >
                        Pace:{' '}
                        <MoneyText amount={defaults.monthlyContribution} currency="CAD" decimals={0} />
                      </Link>
                      {(defaults.employerMatchMonthlyCad ?? 0) > 0 ? (
                        <>
                          {' + '}
                          <Link
                            to={buildBudgetHref({ tab: 'salary' })}
                            className="planner-provenance-link"
                            title="Employer RRSP match from Salary Studio"
                          >
                            +<MoneyText
                              amount={defaults.employerMatchMonthlyCad ?? 0}
                              currency="CAD"
                              decimals={0}
                            />{' '}
                            match
                          </Link>
                        </>
                      ) : null}
                      {inputs.extraMonthlySavings === 0 && !showExtraSavingsField ? (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="planner-provenance-link"
                            onClick={() => setShowExtraSavingsField(true)}
                          >
                            +Extra
                          </button>
                        </>
                      ) : null}
                    </span>
                    {totalRegisteredRoomRemaining > 0 ? (
                      <Link
                        to={buildAccountsHref({ section: 'rooms', hash: 'registered-rooms' })}
                        className="planner-provenance-link"
                        title="View CRA registered contribution room in Accounts"
                      >
                        {latestRoomYear} reg. room:{' '}
                        <MoneyText amount={totalRegisteredRoomRemaining} currency="CAD" compact />
                      </Link>
                    ) : null}
                  </div>
                  {totalMonthlyInvested > monthlySurplus + (defaults.employerMatchMonthlyCad ?? 0) &&
                  inputs.monthlyIncome > 0 ? (
                    <span className="field-hint text-warning">
                      Out-of-pocket contributions exceed monthly surplus by{' '}
                      <MoneyText
                        amount={
                          totalMonthlyInvested -
                          monthlySurplus -
                          (defaults.employerMatchMonthlyCad ?? 0)
                        }
                        currency="CAD"
                        decimals={0}
                      />{' '}
                      (draws from cash reserve).
                    </span>
                  ) : null}
                </div>

                {/* 4. Expected Annual Return */}
                {(() => {
                  const sliderMax = Math.max(15, Math.ceil(inputs.expectedReturnPct));
                  const sliderMid = Math.round(((1 + sliderMax) / 2) * 10) / 10;
                  return (
                    <div className="control-block">
                      <div className="control-header">
                        <label htmlFor="ctrl-return" className="control-label">
                          Expected Annual Return
                        </label>
                        <div className="input-group control-inline-input control-inline-input--narrow">
                          <input
                            id="ctrl-return"
                            type="number"
                            min={0}
                            max={50}
                            step={0.1}
                            className="input input-sm"
                            value={returnDraft ?? inputs.expectedReturnPct}
                            onFocus={(e) => {
                              setReturnDraft(String(inputs.expectedReturnPct));
                              e.target.select();
                            }}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setReturnDraft(raw);
                              if (raw.trim() === '') return;
                              const parsed = Number(raw);
                              if (Number.isFinite(parsed)) {
                                updateInput(
                                  'expectedReturnPct',
                                  Math.min(50, Math.max(0, parsed)),
                                );
                              }
                            }}
                            onBlur={() => {
                              if (returnDraft !== null) {
                                const parsed = Number(returnDraft);
                                if (returnDraft.trim() !== '' && Number.isFinite(parsed)) {
                                  updateInput(
                                    'expectedReturnPct',
                                    Math.min(50, Math.max(0, Math.round(parsed * 100) / 100)),
                                  );
                                }
                                setReturnDraft(null);
                              }
                            }}
                          />
                          <span className="input-group-addon">%</span>
                        </div>
                      </div>
                      <div className="control-presets-row">
                        {RETURN_PRESETS.map((preset) => {
                          const active = Math.abs(inputs.expectedReturnPct - preset.value) < 0.05;
                          return (
                            <button
                              key={preset.value}
                              type="button"
                              className={`preset-pill-btn ${active ? 'is-active' : ''}`}
                              onClick={() => {
                                setReturnDraft(null);
                                updateInput('expectedReturnPct', preset.value);
                              }}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        type="range"
                        aria-label="Expected Annual Return slider"
                        className="planner-range"
                        min={1}
                        max={sliderMax}
                        step={0.1}
                        value={Math.min(sliderMax, Math.max(1, inputs.expectedReturnPct))}
                        onChange={(e) => {
                          setReturnDraft(null);
                          updateInput('expectedReturnPct', Number(e.target.value));
                        }}
                      />
                      <div className="control-meta-row">
                        <span>1%</span>
                        <span>{sliderMid}%</span>
                        <span>{sliderMax}%</span>
                      </div>
                    </div>
                  );
                })()}

                {/* 5. Inflation Rate & Real vs Nominal Toggle */}
                <div className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-inflation" className="control-label">
                      Inflation Rate
                    </label>
                    <div className="input-group control-inline-input control-inline-input--narrow">
                      <input
                        id="ctrl-inflation"
                        type="number"
                        min={0}
                        max={6}
                        step={0.1}
                        className="input input-sm"
                        value={inputs.inflationPct}
                        onChange={(e) =>
                          updateInput(
                            'inflationPct',
                            Math.min(6, Math.max(0, Number(e.target.value) || 0)),
                          )
                        }
                      />
                      <span className="input-group-addon">%</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Inflation Rate slider"
                    className="planner-range"
                    min={0}
                    max={6}
                    step={0.1}
                    value={inputs.inflationPct}
                    onChange={(e) => updateInput('inflationPct', Number(e.target.value))}
                  />
                  <div style={{ marginTop: 4 }}>
                    <SegmentedControl
                      size="sm"
                      ariaLabel="Real vs Nominal CAD projection mode"
                      options={VALUATION_OPTIONS}
                      value={valuationMode}
                      onChange={setValuationMode}
                    />
                  </div>
                </div>

                {/* 6. Time Horizon */}
                <div className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-horizon" className="control-label">
                      Time Horizon
                    </label>
                    <div className="input-group control-inline-input control-inline-input--narrow">
                      <input
                        id="ctrl-horizon"
                        type="number"
                        min={0}
                        max={40}
                        step={1}
                        className="input input-sm"
                        value={inputs.horizonYears}
                        onChange={(e) =>
                          updateInput(
                            'horizonYears',
                            Math.min(40, Math.max(0, Math.round(Number(e.target.value) || 0))),
                          )
                        }
                      />
                      <span className="input-group-addon">yrs</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Time Horizon slider"
                    className="planner-range"
                    min={0}
                    max={40}
                    step={1}
                    value={inputs.horizonYears}
                    onChange={(e) => updateInput('horizonYears', Number(e.target.value))}
                  />
                  <div className="control-meta-row">
                    <span>0 yrs</span>
                    <span>
                      Target year: {startCalendarYear + inputs.horizonYears}
                      {inputs.currentAge ? ` (Age ${inputs.currentAge + inputs.horizonYears})` : ''}
                    </span>
                    <span>40 yrs</span>
                  </div>
                </div>

                {/* 7. Extra Debt Payment & Debt APR */}
                <div className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-extra-debt" className="control-label">
                      Extra Monthly Debt Payment
                    </label>
                    <div className="input-group control-inline-input">
                      <span className="input-group-addon">$</span>
                      <input
                        id="ctrl-extra-debt"
                        type="number"
                        min={0}
                        max={2000}
                        step={25}
                        className="input input-sm"
                        value={Math.round(inputs.extraDebtPayment)}
                        onChange={(e) =>
                          updateInput('extraDebtPayment', Math.max(0, Number(e.target.value) || 0))
                        }
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Extra Monthly Debt Payment slider"
                    className="planner-range"
                    min={0}
                    max={2000}
                    step={25}
                    value={Math.min(2000, inputs.extraDebtPayment)}
                    onChange={(e) => updateInput('extraDebtPayment', Number(e.target.value))}
                  />
                  <div className="control-header" style={{ marginTop: 4 }}>
                    <label htmlFor="ctrl-debt-apr" className="field-label">
                      Weighted Debt APR
                    </label>
                    <div className="input-group control-inline-input control-inline-input--narrow">
                      <input
                        id="ctrl-debt-apr"
                        type="number"
                        min={0}
                        max={30}
                        step={0.1}
                        className="input input-sm"
                        value={inputs.debtAprPct}
                        onChange={(e) =>
                          updateInput(
                            'debtAprPct',
                            Math.min(30, Math.max(0, Number(e.target.value) || 0)),
                          )
                        }
                      />
                      <span className="input-group-addon">%</span>
                    </div>
                  </div>
                  <div className="control-meta-row">
                    <Link
                      to={buildAccountsHref({ group: 'liabilities' })}
                      className="planner-provenance-link"
                      title="Inspect liabilities in Accounts"
                    >
                      Debt: <MoneyText amount={inputs.currentDebtCad} currency="CAD" decimals={0} />
                    </Link>
                    <Link
                      to={buildBankingHref({ section: 'credit' })}
                      className="planner-provenance-link"
                      title="Inspect credit & debt accounts in Banking"
                    >
                      Base min:{' '}
                      <MoneyText amount={inputs.monthlyDebtPayment} currency="CAD" decimals={0} />/mo
                    </Link>
                  </div>
                </div>

                {/* 8. Annual Retirement Spending / FIRE Target & Ages */}
                <div id="ctrl-fire-block" className="control-block">
                  <div className="control-header">
                    <label htmlFor="ctrl-retire-spend" className="control-label">
                      Annual Retirement Spending
                    </label>
                    <div className="input-group control-inline-input">
                      <span className="input-group-addon">$</span>
                      <input
                        id="ctrl-retire-spend"
                        type="number"
                        min={0}
                        step={1000}
                        className="input input-sm"
                        value={Math.round(annualRetirementSpending)}
                        onChange={(e) => {
                          setRetirementSpendingSynced(false);
                          setAnnualRetirementSpending(Math.max(0, Number(e.target.value) || 0));
                          setIsDirty(true);
                        }}
                      />
                    </div>
                  </div>

                  <div className="control-header">
                    <label htmlFor="ctrl-swr" className="field-label">
                      Safe Withdrawal Rate (SWR)
                    </label>
                    <div className="input-group control-inline-input control-inline-input--narrow">
                      <input
                        id="ctrl-swr"
                        type="number"
                        min={2.5}
                        max={6}
                        step={0.25}
                        className="input input-sm"
                        value={swrPct}
                        onChange={(e) =>
                          updateInput(
                            'safeWithdrawalRatePct',
                            Math.min(6, Math.max(2.5, Number(e.target.value) || 4)),
                          )
                        }
                      />
                      <span className="input-group-addon">%</span>
                    </div>
                  </div>

                  <div className="control-meta-row">
                    <button
                      type="button"
                      className="planner-provenance-link"
                      onClick={() => setPlannerPhase('post-retirement')}
                      title="Model this retirement target in Post-Retirement"
                    >
                      FIRE Target:{' '}
                      <strong className="text-primary">
                        <MoneyText amount={effectiveFireTargetCad} currency="CAD" compact />
                      </strong>
                    </button>
                    {!retirementSpendingSynced ? (
                      <button
                        type="button"
                        className="preset-pill-btn"
                        onClick={() => {
                          setRetirementSpendingSynced(true);
                          setAnnualRetirementSpending(Math.round(inputs.monthlyExpenses * 12));
                          setIsDirty(true);
                        }}
                      >
                        Sync to Expenses
                      </button>
                    ) : null}
                  </div>

                  <div className="age-inputs-grid" style={{ marginTop: 4 }}>
                    <div className="field">
                      <label htmlFor="ctrl-current-age" className="field-label">
                        Current Age
                      </label>
                      <input
                        id="ctrl-current-age"
                        type="number"
                        min={18}
                        max={95}
                        className="input input-sm tabular-nums"
                        value={inputs.currentAge ?? ''}
                        placeholder="31"
                        onChange={(e) => {
                          const v = e.target.value.trim();
                          updateInput('currentAge', v === '' ? null : Number(v));
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="ctrl-retire-age" className="field-label">
                        Target Retire Age
                      </label>
                      <input
                        id="ctrl-retire-age"
                        type="number"
                        min={25}
                        max={100}
                        className="input input-sm tabular-nums"
                        value={inputs.retirementAge ?? ''}
                        placeholder="60"
                        onChange={(e) => {
                          const v = e.target.value.trim();
                          updateInput('retirementAge', v === '' ? null : Number(v));
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* 9. Time to Retirement */}
                {(() => {
                  const baseAge = inputs.currentAge ?? dobAge ?? 31;
                  const targetAge = inputs.retirementAge ?? 60;
                  const yearsToRetire = Math.min(40, Math.max(0, Math.round(targetAge - baseAge)));
                  const retirementDateFromDob = computeDateAtAge(
                    currentUser?.dateOfBirth,
                    baseAge + yearsToRetire,
                  );
                  const applyYearsToRetire = (rawYears: number) => {
                    const clamped = Math.min(40, Math.max(0, Math.round(Number.isFinite(rawYears) ? rawYears : 0)));
                    updateInput('retirementAge', Math.min(100, baseAge + clamped));
                    updateInput('horizonYears', clamped);
                  };
                  return (
                    <div className="control-block">
                      <div className="control-header">
                        <label htmlFor="ctrl-time-to-retire" className="control-label title-with-info">
                          <span>Time to Retirement</span>
                          <InfoTooltip
                            ariaLabel="About Time to Retirement"
                            title="Time to Retirement"
                            description="Years remaining until retirement (0 = retiring now). Adjusting this updates Target Retire Age and sets the projection horizon so Post-Retirement uses this exact timeline."
                          />
                        </label>
                        <div className="input-group control-inline-input control-inline-input--narrow">
                          <input
                            id="ctrl-time-to-retire"
                            type="number"
                            min={0}
                            max={40}
                            step={1}
                            className="input input-sm tabular-nums"
                            value={yearsToRetire}
                            onChange={(e) => applyYearsToRetire(Number(e.target.value))}
                          />
                          <span className="input-group-addon">yrs</span>
                        </div>
                      </div>
                      <input
                        type="range"
                        aria-label="Time to Retirement slider"
                        className="planner-range"
                        min={0}
                        max={40}
                        step={1}
                        value={yearsToRetire}
                        onChange={(e) => applyYearsToRetire(Number(e.target.value))}
                      />
                      <div className="control-meta-row">
                        <span>0 yrs</span>
                        <span>
                          Retires{' '}
                          {retirementDateFromDob
                            ? `${retirementDateFromDob} (Age ${baseAge + yearsToRetire})`
                            : `${startCalendarYear + yearsToRetire} (Age ${baseAge + yearsToRetire})`}
                        </span>
                        <span>40 yrs</span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </aside>

            {/* Right Live Canvas */}
            <div className="planner-canvas">
              {/* Side-by-Side Scenario Comparison Chart */}
              <section id="planner-section-trajectory" className="card">
                <div className="card-header planner-chart-header">
                  <div>
                    <h2 className="card-title title-with-info">
                      <span>Side-by-Side Wealth Trajectory</span>
                      <InfoTooltip
                        ariaLabel="About Side-by-Side Wealth Trajectory chart"
                        title="Wealth Trajectory"
                        description="Projects your Working Model net worth alongside saved scenarios, cumulative contributions, and your FIRE target."
                      />
                    </h2>
                    <p className="card-subtitle">
                      {valuationMode === 'real'
                        ? `Inflation-adjusted purchasing power in ${startCalendarYear} CAD (${inputs.inflationPct.toFixed(1)}% CPI)`
                        : 'Nominal future CAD balances across selected planning horizon'}
                    </p>
                  </div>

                  {(() => {
                    const retireYears =
                      inputs.currentAge != null &&
                      inputs.retirementAge != null &&
                      inputs.retirementAge > inputs.currentAge
                        ? Math.min(40, Math.max(1, Math.round(inputs.retirementAge - inputs.currentAge)))
                        : null;
                    const presetValues = [1, 5, 10, 15, 20, 30, 40];
                    const options: Array<SegmentedOption<string>> = presetValues.map((y) => ({
                      value: String(y),
                      label: `${y}Y`,
                    }));
                    if (retireYears !== null) {
                      options.push({
                        value: `retire:${retireYears}`,
                        label: `Retire (${inputs.retirementAge})`,
                      });
                    }
                    const selectedHorizon = presetValues.includes(inputs.horizonYears)
                      ? String(inputs.horizonYears)
                      : retireYears !== null && inputs.horizonYears === retireYears
                        ? `retire:${retireYears}`
                        : String(inputs.horizonYears);

                    return (
                      <div className="planner-timeline-scroll">
                        <SegmentedControl
                          size="sm"
                          ariaLabel="Planning horizon time range"
                          options={options}
                          value={selectedHorizon}
                          onChange={(next) => {
                            const years = next.startsWith('retire:')
                              ? Number(next.slice('retire:'.length))
                              : Number(next);
                            if (Number.isFinite(years)) {
                              updateInput('horizonYears', Math.min(40, Math.max(0, years)));
                            }
                          }}
                        />
                      </div>
                    );
                  })()}
                </div>

                <div className="card-body">
                  <div className="planner-chart-legend">
                    <div className="planner-legend-items">
                      <span className="planner-legend-item">
                        <span
                          className="planner-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-1)' }}
                        />
                        <strong style={{ color: 'var(--text-primary)' }}>
                          {activeScenario ? `${activeScenario.name}${isDirty ? ' *' : ''}` : 'Working Model'}
                        </strong>
                      </span>

                      {overlayScenarios.map((ov) => (
                        <button
                          key={ov.id}
                          type="button"
                          className="planner-legend-btn"
                          onClick={() => handleLoadScenario(ov.scenario)}
                          title={`Load "${ov.label}" into Working Model`}
                        >
                          <span
                            className="planner-legend-swatch"
                            style={{ backgroundColor: ov.color }}
                          />
                          <span>{ov.label}</span>
                        </button>
                      ))}

                      {effectiveFireTargetCad > 0 ? (
                        <button
                          type="button"
                          className="planner-legend-btn"
                          onClick={() => flashAndScrollElement('ctrl-fire-block', 'center')}
                          title="Focus FIRE target settings"
                        >
                          <span
                            className="planner-legend-swatch"
                            style={{ backgroundColor: 'var(--chart-6)' }}
                          />
                          <span>
                            FIRE Target (<MoneyText amount={effectiveFireTargetCad} currency="CAD" compact />)
                          </span>
                        </button>
                      ) : null}

                      {highlightedMilestone ? (
                        <button
                          type="button"
                          className="preset-pill-btn is-active"
                          onClick={() => setHighlightedMilestone(null)}
                          title="Clear milestone marker"
                        >
                          {highlightedMilestone.label} ({highlightedMilestone.calendarYear}) ×
                        </button>
                      ) : null}
                    </div>

                    <label className="checkbox-row" style={{ fontSize: '0.78125rem' }}>
                      <input
                        type="checkbox"
                        checked={showContributionsLine}
                        onChange={(e) => setShowContributionsLine(e.target.checked)}
                      />
                      <span>Show Cumulative Contributions</span>
                    </label>
                    <label className="checkbox-row" style={{ fontSize: '0.78125rem' }}>
                      <input
                        type="checkbox"
                        checked={showRange}
                        onChange={(e) => setShowRange(e.target.checked)}
                      />
                      <span>Show likely range (P10–P90)</span>
                    </label>
                    {showRange ? (
                      <select
                        className="input input-sm"
                        aria-label="Return volatility"
                        value={volatilityPct}
                        onChange={(e) => setVolatilityPct(Number(e.target.value))}
                      >
                        <option value={VOLATILITY_PRESETS.conservative}>Conservative (8%)</option>
                        <option value={VOLATILITY_PRESETS.balanced}>Balanced (12%)</option>
                        <option value={VOLATILITY_PRESETS.aggressive}>Aggressive (16%)</option>
                      </select>
                    ) : null}
                  </div>

                  <div className="planner-chart-wrap">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={chartData}
                        margin={{ top: 10, right: 12, left: 6, bottom: 2 }}
                      >
                        <defs>
                          <linearGradient id="meridianPlannerPrimary" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.2} />
                            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="var(--chart-grid)" vertical={true} syncWithTicks={true} strokeDasharray="3 4" />
                        <XAxis
                          dataKey="calendarYear"
                          stroke="var(--text-muted)"
                          tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                          tickLine={false}
                          axisLine={{ stroke: 'var(--border-hairline)' }}
                          minTickGap={24}
                        />
                        <YAxis
                          tickFormatter={(val: number) => formatCompactCurrency(val, 'CAD')}
                          stroke="var(--text-muted)"
                          tick={{
                            className: 'money-value tabular-nums',
                            fill: 'var(--text-muted)',
                            fontSize: 11,
                          }}
                          tickLine={false}
                          axisLine={false}
                          width={74}
                          domain={['auto', 'auto']}
                        />
                        <Tooltip
                          content={<PlannerChartTooltip currentAge={inputs.currentAge} />}
                        />
                        {effectiveFireTargetCad > 0 ? (
                          <ReferenceLine
                            y={effectiveFireTargetCad}
                            stroke="var(--chart-6)"
                            strokeDasharray="5 4"
                            strokeWidth={1.5}
                          />
                        ) : null}

                        {highlightedMilestone ? (
                          <ReferenceLine
                            x={highlightedMilestone.calendarYear}
                            stroke="var(--accent-primary)"
                            strokeDasharray="4 4"
                            strokeWidth={1.75}
                            label={{
                              value: highlightedMilestone.label,
                              position: 'insideTopRight',
                              fill: 'var(--accent-primary)',
                              fontSize: 11,
                            }}
                          />
                        ) : null}

                        {showRange ? (
                          <Area
                            type="monotone"
                            dataKey="band"
                            name="Likely range (P10–P90)"
                            stroke="none"
                            fill="var(--chart-1)"
                            fillOpacity={0.12}
                            isAnimationActive={!prefersReducedMotion}
                            animationDuration={320}
                            animationEasing="ease-out"
                            activeDot={false}
                          />
                        ) : null}

                        {showContributionsLine ? (
                          <Area
                            type="monotone"
                            dataKey="contributions"
                            name="Cumulative Contributions"
                            stroke="var(--text-muted)"
                            strokeWidth={1.5}
                            strokeDasharray="3 3"
                            fill="none"
                            isAnimationActive={!prefersReducedMotion}
                            animationDuration={320}
                            animationEasing="ease-out"
                          />
                        ) : null}

                        {overlayScenarios.map((ov, idx) => (
                          <Area
                            key={ov.id}
                            type="monotone"
                            dataKey={ov.key}
                            name={ov.label}
                            stroke={ov.color}
                            strokeWidth={1.9}
                            strokeDasharray={idx === 1 ? '6 3' : undefined}
                            fill="none"
                            isAnimationActive={!prefersReducedMotion}
                            animationDuration={320}
                            animationEasing="ease-out"
                            activeDot={{ r: 3.5, fill: ov.color }}
                          />
                        ))}

                        <Area
                          type="monotone"
                          dataKey="primary"
                          name={activeScenario ? activeScenario.name : 'Working Model'}
                          stroke="var(--chart-1)"
                          strokeWidth={2.5}
                          fill="url(#meridianPlannerPrimary)"
                          isAnimationActive={!prefersReducedMotion}
                          animationDuration={320}
                          animationEasing="ease-out"
                          activeDot={{
                            r: 4.5,
                            fill: 'var(--chart-1)',
                            stroke: 'var(--bg-surface)',
                            strokeWidth: 2,
                          }}
                        />
                        <Brush
                          dataKey="calendarYear"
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

              {/* Compound Breakdown Summary */}
              {compoundSummary ? (
                <section className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">
                        Compound Breakdown at Year {inputs.horizonYears}
                      </h2>
                      <p className="card-subtitle">
                        Starting from{' '}
                        <Link
                          to={buildOverviewHref()}
                          className="planner-provenance-link"
                          title="Inspect starting net worth on Overview"
                        >
                          <MoneyText
                            amount={
                              inputs.currentCashCad + inputs.currentInvestedCad - inputs.currentDebtCad
                            }
                            currency="CAD"
                          />
                        </Link>{' '}
                        net worth with <MoneyText amount={totalMonthlyInvested} currency="CAD" decimals={0} />/mo invested at{' '}
                        {formatPct(inputs.expectedReturnPct, false, 1)}
                      </p>
                    </div>
                  </div>

                  <div className="card-body">
                    <div className="compound-summary-grid">
                      <div
                        className="compound-stat is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={() => setPlannerPhase('post-retirement')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPlannerPhase('post-retirement');
                          }
                        }}
                        title="Model retirement drawdown in Post-Retirement"
                      >
                        <div className="compound-stat-top">
                          <span className="micro-label">
                            Final Net Worth ({valuationMode === 'real' ? 'Real' : 'Nominal'})
                          </span>
                          <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                        </div>
                        <div className="compound-stat-value">
                          <MoneyText amount={compoundSummary.displayNetWorth} currency="CAD" />
                        </div>
                        <span className="compound-stat-sub">
                          {valuationMode === 'real' ? 'Nominal:' : 'Today’s CAD:'}{' '}
                          <MoneyText amount={compoundSummary.alternateNetWorth} currency="CAD" compact />
                        </span>
                      </div>

                      <div
                        className="compound-stat is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={() => setShowContributionsLine((prev) => !prev)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setShowContributionsLine((prev) => !prev);
                          }
                        }}
                        title="Click to toggle Cumulative Contributions curve on chart"
                      >
                        <div className="compound-stat-top">
                          <span className="micro-label">Total Contributions</span>
                          <Link
                            to={buildBudgetHref()}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            title="Inspect monthly savings capacity in Budget"
                          >
                            Budget <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                        </div>
                        <div className="compound-stat-value">
                          <MoneyText amount={compoundSummary.displayContributions} currency="CAD" />
                        </div>
                        <span className="compound-stat-sub tabular-nums">
                          {formatPct(compoundSummary.contribSharePct, false, 1)} of portfolio
                        </span>
                      </div>

                      <Link
                        to={buildInvestmentsHref()}
                        className="compound-stat is-clickable"
                        title="Inspect portfolio holdings & expected return drivers in Investments"
                      >
                        <div className="compound-stat-top">
                          <span className="micro-label">Compound Growth</span>
                          <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                        </div>
                        <div className="compound-stat-value text-positive">
                          <MoneyText
                            amount={compoundSummary.displayGrowth}
                            currency="CAD"
                            signed
                            colorize
                          />
                        </div>
                        <span className="compound-stat-sub tabular-nums">
                          {formatPct(compoundSummary.growthSharePct, false, 1)} of portfolio
                        </span>
                      </Link>

                      <div
                        className="compound-stat is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={() => setPlannerPhase('post-retirement')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPlannerPhase('post-retirement');
                          }
                        }}
                        title="Plan post-retirement income mix & tax"
                      >
                        <div className="compound-stat-top">
                          <span className="micro-label">Monthly Passive Income</span>
                          <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                        </div>
                        <div className="compound-stat-value">
                          <MoneyText amount={compoundSummary.monthlyPassiveIncome} currency="CAD" />
                        </div>
                        <span className="compound-stat-sub">
                          At {formatPct(swrPct, false, 1)} SWR (
                          {valuationMode === 'real' ? `${startCalendarYear} CAD` : 'Nominal'})
                        </span>
                      </div>
                    </div>

                    <div
                      className="compound-split-bar"
                      aria-label="Contributions vs compound growth proportion"
                    >
                      <div
                        className="compound-split-contrib"
                        style={{ width: `${compoundSummary.contribSharePct}%` }}
                      />
                      <div
                        className="compound-split-growth"
                        style={{ width: `${compoundSummary.growthSharePct}%` }}
                      />
                    </div>
                    <div className="compound-split-legend">
                      <span className="row-sm">
                        <span
                          className="planner-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-2)' }}
                        />
                        <span>
                          Contributions ({formatPct(compoundSummary.contribSharePct, false, 1)})
                        </span>
                      </span>
                      <span className="row-sm">
                        <span
                          className="planner-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-1)' }}
                        />
                        <span>
                          Investment Growth ({formatPct(compoundSummary.growthSharePct, false, 1)})
                        </span>
                      </span>
                    </div>
                  </div>
                </section>
              ) : null}

              {/* Milestone Timeline Strip */}
              {/* Household Individual Partner Projections */}
              {activeScope === 'household' &&
              defaults.householdMembers &&
              defaults.householdMembers.length > 1 ? (
                <section className="card" aria-label="Individual household partner projections">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">
                        {householdName} — Individual Partner Projections
                      </h2>
                      <p className="card-subtitle">
                        Each member&apos;s own balances, age, and retirement horizon projected
                        separately alongside the combined household total
                      </p>
                    </div>
                  </div>
                  <div className="card-body">
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: 12,
                      }}
                    >
                      {defaults.householdMembers.map((member) => {
                        const memberAge =
                          memberAgeOverrides[member.id]?.currentAge ??
                          computeAgeFromDob(member.dateOfBirth) ??
                          member.currentAge ??
                          inputs.currentAge ??
                          31;
                        const memberRetireAge =
                          memberAgeOverrides[member.id]?.retirementAge ??
                          member.retirementAge ??
                          inputs.retirementAge ??
                          60;
                        const memberHorizon = Math.min(
                          40,
                          Math.max(0, memberRetireAge - memberAge),
                        );
                        const memberSim = runSimulation({
                          ...inputs,
                          currentCashCad: round2(
                            member.currentNetWorth - member.currentInvested + member.currentDebt,
                          ),
                          currentInvestedCad: member.currentInvested,
                          currentDebtCad: member.currentDebt,
                          monthlyIncome: member.monthlyIncome,
                          monthlyExpenses: member.monthlyExpenses,
                          monthlyContribution: round2(
                            member.monthlyContribution + member.employerMatchMonthlyCad,
                          ),
                          horizonYears: memberHorizon,
                          currentAge: memberAge,
                          retirementAge: memberRetireAge,
                        });
                        const endReal = memberSim.finalRealNetWorthCad;
                        const passiveMo = round2((endReal * (inputs.safeWithdrawalRatePct ?? 4) / 100) / 12);
                        return (
                          <div
                            key={member.id}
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
                            <div className="row-between">
                              <strong style={{ fontSize: '0.92rem' }}>{member.displayName}</strong>
                              <span className="text-secondary" style={{ fontSize: '0.78rem' }}>
                                {memberHorizon === 0
                                  ? `Age ${memberAge} (Now)`
                                  : `Age ${memberAge} → ${memberRetireAge} (${memberHorizon}Y)`}
                              </span>
                            </div>
                            <div className="row-sm" style={{ gap: 8 }}>
                              <label
                                className="field"
                                style={{ flex: 1, fontSize: '0.72rem', color: 'var(--text-secondary)' }}
                              >
                                <span>Age</span>
                                <input
                                  type="number"
                                  min={18}
                                  max={95}
                                  className="input input-sm tabular-nums"
                                  style={{ height: 26, padding: '2px 6px' }}
                                  value={memberAge}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (!Number.isFinite(v)) return;
                                    setMemberAgeOverrides((prev) => ({
                                      ...prev,
                                      [member.id]: {
                                        ...prev[member.id],
                                        currentAge: Math.min(95, Math.max(18, Math.round(v))),
                                      },
                                    }));
                                  }}
                                />
                              </label>
                              <label
                                className="field"
                                style={{ flex: 1, fontSize: '0.72rem', color: 'var(--text-secondary)' }}
                              >
                                <span>Retire Age</span>
                                <input
                                  type="number"
                                  min={18}
                                  max={100}
                                  className="input input-sm tabular-nums"
                                  style={{ height: 26, padding: '2px 6px' }}
                                  value={memberRetireAge}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (!Number.isFinite(v)) return;
                                    setMemberAgeOverrides((prev) => ({
                                      ...prev,
                                      [member.id]: {
                                        ...prev[member.id],
                                        retirementAge: Math.min(100, Math.max(18, Math.round(v))),
                                      },
                                    }));
                                  }}
                                />
                              </label>
                            </div>
                            <div className="row-between" style={{ fontSize: '0.82rem' }}>
                              <span className="text-secondary">Starting</span>
                              <span className="tabular-nums">
                                <MoneyText amount={member.currentNetWorth} currency="CAD" />
                              </span>
                            </div>
                            <div className="row-between" style={{ fontSize: '0.82rem' }}>
                              <span className="text-secondary">
                                Projected ({memberHorizon}Y, Today&apos;s $)
                              </span>
                              <strong className="tabular-nums">
                                <MoneyText amount={endReal} currency="CAD" />
                              </strong>
                            </div>
                            <div className="row-between" style={{ fontSize: '0.78rem' }}>
                              <span className="text-secondary">4% SWR Passive</span>
                              <span className="tabular-nums text-secondary">
                                <MoneyText amount={passiveMo} currency="CAD" />/mo
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              ) : null}

              <section id="planner-section-milestones" className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">Milestone Timeline</h2>
                    <p className="card-subtitle">
                      Estimated month, year{inputs.currentAge ? ', and age' : ''} to clear debt and cross key net-worth thresholds
                    </p>
                  </div>
                  {valuationMode === 'real' ? (
                    <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                      Thresholds in nominal CAD
                    </span>
                  ) : null}
                </div>

                <div className="card-body">
                  <div className="milestones-grid">
                    {displayMilestones.map((m) => {
                      const reachedNow = m.reached && m.month === 0;
                      const reachedFuture = m.reached && m.month !== null && m.month > 0;
                      const ageAtHit =
                        m.reached && m.month !== null && inputs.currentAge
                          ? Math.floor(inputs.currentAge + m.month / 12)
                          : null;

                      const handleMilestoneClick = () => {
                        if (m.id === 'debt-free') {
                          flashAndScrollElement('planner-section-debt', 'center');
                          return;
                        }
                        if (m.id === 'fire') {
                          if (m.targetValueCad <= 0) {
                            const el = document.getElementById('ctrl-retire-spend');
                            if (el) {
                              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              el.focus();
                            }
                          } else {
                            setPlannerPhase('post-retirement');
                          }
                          return;
                        }
                        if (m.reached && m.date) {
                          setHighlightedMilestone({
                            calendarYear: m.date.slice(0, 4),
                            label: m.label,
                          });
                          flashAndScrollElement('planner-section-trajectory', 'center');
                        } else if (inputs.horizonYears < 40) {
                          // Expand horizon toward reaching this milestone (up to 40y)
                          let targetH = 40;
                          for (let h = inputs.horizonYears + 1; h <= 40; h += 1) {
                            const sim = runSimulation({ ...inputs, horizonYears: h });
                            const hit = sim.milestones.find((sm) => sm.id === m.id);
                            if (hit?.reached) {
                              targetH = h;
                              break;
                            }
                          }
                          updateInput('horizonYears', targetH);
                          flashAndScrollElement('planner-section-trajectory', 'center');
                        } else {
                          flashAndScrollElement('ctrl-contrib-block', 'center');
                        }
                      };

                      return (
                        <div
                          key={m.id}
                          className={`milestone-card is-clickable ${m.reached ? 'is-reached' : ''}`}
                          role="button"
                          tabIndex={0}
                          onClick={handleMilestoneClick}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleMilestoneClick();
                            }
                          }}
                          title={
                            m.id === 'debt-free'
                              ? 'Jump to Debt Paydown vs. Invest Comparison'
                              : m.id === 'fire'
                                ? 'Open Post-Retirement plan'
                                : m.reached
                                  ? `Highlight ${m.label} on trajectory chart`
                                  : 'Extend planning horizon to reach milestone'
                          }
                        >
                          <div className="milestone-card-top">
                            <span className="milestone-title">
                              {m.id === 'fire' ? (
                                <>
                                  FIRE (<MoneyText amount={m.targetValueCad} currency="CAD" compact />)
                                </>
                              ) : (
                                m.label
                              )}
                            </span>
                            <StatusBadge
                              tone={
                                m.id === 'fire' && m.targetValueCad <= 0
                                  ? 'neutral'
                                  : reachedNow
                                    ? 'positive'
                                    : reachedFuture
                                      ? 'benchmark'
                                      : 'neutral'
                              }
                              label={
                                m.id === 'fire' && m.targetValueCad <= 0
                                  ? 'Unset'
                                  : reachedNow
                                    ? 'Reached'
                                    : reachedFuture
                                      ? `${m.year?.toFixed(1)} yrs`
                                      : `>${inputs.horizonYears} yrs`
                              }
                            />
                          </div>

                          <div className="milestone-date">
                            {m.id === 'fire' && m.targetValueCad <= 0
                              ? 'Set Spending'
                              : reachedNow
                                ? m.id === 'debt-free'
                                  ? 'Debt-Free Now'
                                  : 'Already Reached'
                                : reachedFuture && m.date
                                  ? formatDate(m.date.slice(0, 7), 'short')
                                  : 'Beyond Horizon'}
                          </div>

                          <div className="milestone-meta milestone-meta-row">
                            <span>
                              {m.id === 'fire' && m.targetValueCad <= 0
                                ? 'Enter retirement spending to track'
                                : m.reached && m.month !== null
                                  ? `Month ${m.month}${ageAtHit !== null ? ` · Age ${ageAtHit}` : ''}`
                                  : inputs.horizonYears < 40
                                    ? 'Click to extend horizon'
                                    : 'Raise contributions to reach'}
                            </span>
                            {m.id === 'debt-free' ? (
                              <Link
                                to={buildAccountsHref({ group: 'liabilities' })}
                                className="inline-jump-link"
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => e.stopPropagation()}
                                title="View liabilities in Accounts"
                              >
                                Debts <ArrowUpRight size={11} aria-hidden="true" />
                              </Link>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              {/* Debt vs. Invest Comparison Card */}
              {debtVsInvest ? (
                <section id="planner-section-debt" className="card">
                  <div className="card-header chart-card-header">
                    <div>
                      <h2 className="card-title">Debt Paydown vs. Invest Comparison</h2>
                      <p className="card-subtitle">
                        Deploying an extra{' '}
                        <MoneyText amount={debtVsInvest.extraMonthlyCad} currency="CAD" decimals={0} />
                        /mo toward {formatPct(debtVsInvest.debtAprPct, false, 2)} APR debt vs investing at{' '}
                        {formatPct(debtVsInvest.expectedReturnPct, false, 1)}
                        {inputs.extraDebtPayment === 0 ? ' (illustrative $300/mo)' : ''}
                      </p>
                    </div>

                    <div className="row-sm row-wrap">
                      <StatusBadge
                        dot
                        tone={
                          debtVsInvest.recommendedStrategy === 'pay_debt'
                            ? 'warning'
                            : debtVsInvest.recommendedStrategy === 'invest'
                              ? 'positive'
                              : 'neutral'
                        }
                        label={
                          debtVsInvest.recommendedStrategy === 'pay_debt'
                            ? 'Pay Debt Wins (20y)'
                            : debtVsInvest.recommendedStrategy === 'invest'
                              ? 'Invest Wins (20y)'
                              : 'Virtual Tie (20y)'
                        }
                      />
                      {debtVsInvest.recommendedStrategy !== 'tie' ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            const extra = debtVsInvest.extraMonthlyCad;
                            if (debtVsInvest.recommendedStrategy === 'pay_debt') {
                              updateInput('extraDebtPayment', extra);
                              updateInput('extraMonthlySavings', 0);
                              notify(`Applied Pay Debt First (+$${Math.round(extra)}/mo extra debt payment).`, 'success');
                            } else {
                              updateInput('extraDebtPayment', 0);
                              updateInput('extraMonthlySavings', extra);
                              setShowExtraSavingsField(true);
                              notify(`Applied Invest strategy (+$${Math.round(extra)}/mo extra savings).`, 'success');
                            }
                          }}
                        >
                          Apply winning strategy
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="card-body">
                    <div className="debt-invest-callouts">
                      <div
                        className="debt-invest-callout is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          const el = document.getElementById('ctrl-extra-debt');
                          if (el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            el.focus();
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            const el = document.getElementById('ctrl-extra-debt');
                            if (el) {
                              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              el.focus();
                            }
                          }
                        }}
                        title="Focus Extra Monthly Debt Payment slider"
                      >
                        <div className="debt-invest-callout-top">
                          <span className="micro-label">Interest Saved (Accelerated Paydown)</span>
                          <Link
                            to={buildAccountsHref({ group: 'liabilities' })}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            title="Inspect liabilities in Accounts"
                          >
                            Accounts <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                        </div>
                        <div className="debt-invest-callout-val">
                          <MoneyText
                            amount={debtVsInvest.interestSavedCad}
                            currency="CAD"
                            colorize={debtVsInvest.interestSavedCad > 0}
                          />
                        </div>
                        <span className="milestone-meta">
                          Pay debt interest{' '}
                          <MoneyText amount={debtVsInvest.payDebtTotalInterestCad} currency="CAD" /> vs
                          minimum-only{' '}
                          <MoneyText amount={debtVsInvest.investTotalInterestCad} currency="CAD" />
                        </span>
                      </div>

                      <div
                        className="debt-invest-callout is-clickable"
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          const el = document.getElementById('ctrl-extra-debt');
                          if (el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            el.focus();
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            const el = document.getElementById('ctrl-extra-debt');
                            if (el) {
                              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              el.focus();
                            }
                          }
                        }}
                        title="Focus Extra Monthly Debt Payment slider"
                      >
                        <div className="debt-invest-callout-top">
                          <span className="micro-label">Debt-Free Timeline</span>
                          <Link
                            to={buildInvestmentsHref()}
                            className="inline-jump-link"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            title="Open Investments"
                          >
                            Investments <ArrowUpRight size={11} aria-hidden="true" />
                          </Link>
                        </div>
                        <div className="debt-invest-callout-val">
                          {inputs.currentDebtCad <= 0
                            ? 'Debt-Free Now'
                            : debtVsInvest.payDebtFreeMonth !== null
                              ? formatMonthOffset(
                                  inputs.startDate ?? getLocalTodayIso(),
                                  debtVsInvest.payDebtFreeMonth,
                                )
                              : 'Beyond 20y'}
                        </div>
                        <span className="milestone-meta">
                          {inputs.currentDebtCad <= 0
                            ? 'Both paths direct extra cash directly into your invested portfolio.'
                            : debtVsInvest.investDebtFreeMonth !== null
                              ? `vs ${formatMonthOffset(
                                  inputs.startDate ?? getLocalTodayIso(),
                                  debtVsInvest.investDebtFreeMonth,
                                )} paying minimums only`
                              : 'Minimum payments extend past 20y'}
                        </span>
                      </div>
                    </div>

                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Horizon</th>
                            <th className="num">
                              <Link
                                to={buildAccountsHref({ group: 'liabilities' })}
                                className="planner-provenance-link"
                              >
                                Pay Debt First
                              </Link>
                            </th>
                            <th className="num">
                              <Link
                                to={buildInvestmentsHref()}
                                className="planner-provenance-link"
                              >
                                Invest in Brokerage
                              </Link>
                            </th>
                            <th>Visual Split</th>
                            <th className="num">Net Advantage</th>
                          </tr>
                        </thead>
                        <tbody>
                          {debtVsInvest.horizons.map((h) => {
                            const maxVal = Math.max(1, h.payDebtNetWorthCad, h.investNetWorthCad);
                            const debtPct = Math.max(0, (h.payDebtNetWorthCad / maxVal) * 100);
                            const invPct = Math.max(0, (h.investNetWorthCad / maxVal) * 100);
                            const advAmount = Math.abs(h.differenceCad);
                            const isSelectedHorizon = inputs.horizonYears === h.years;

                            return (
                              <tr
                                key={h.years}
                                className={`is-clickable${isSelectedHorizon ? ' is-selected-horizon' : ''}`}
                                tabIndex={0}
                                onClick={() => {
                                  updateInput('horizonYears', h.years);
                                  flashAndScrollElement('planner-section-trajectory', 'center');
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    updateInput('horizonYears', h.years);
                                    flashAndScrollElement('planner-section-trajectory', 'center');
                                  }
                                }}
                                title={`Set planning horizon to ${h.years} years`}
                              >
                                <td>
                                  <strong>{h.years}-Year Net Worth</strong>
                                </td>
                                <td className="num">
                                  <MoneyText amount={h.payDebtNetWorthCad} currency="CAD" />
                                </td>
                                <td className="num">
                                  <MoneyText amount={h.investNetWorthCad} currency="CAD" />
                                </td>
                                <td>
                                  <div className="comparison-bars-stack">
                                    <div className="comparison-bar-row">
                                      <div className="comparison-bar-track">
                                        <div
                                          className="comparison-bar-fill--debt"
                                          style={{ width: `${debtPct}%` }}
                                        />
                                      </div>
                                    </div>
                                    <div className="comparison-bar-row">
                                      <div className="comparison-bar-track">
                                        <div
                                          className="comparison-bar-fill--invest"
                                          style={{ width: `${invPct}%` }}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="num" style={{ whiteSpace: 'nowrap' }}>
                                  {h.winner === 'tie' ? (
                                    <StatusBadge tone="neutral" label="Tie" />
                                  ) : (
                                    <span
                                      className={
                                        h.winner === 'invest' ? 'text-positive' : 'text-warning'
                                      }
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'baseline',
                                        justifyContent: 'flex-end',
                                        gap: 4,
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      <span>{h.winner === 'invest' ? 'Invest' : 'Pay Debt'}</span>
                                      <span>
                                        +<MoneyText amount={advAmount} currency="CAD" decimals={0} />
                                      </span>
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        </div>
        )
      ) : null}

      <RecommendationsBox
        title="Meridian Financial Advisor"
        subtitle="Ask any question about your retirement, taxes, withdrawal order, or portfolio"
        items={[]}
        storageKey="planner-advisor"
      />

      {/* Save As New Scenario Modal */}
      <Modal
        open={saveModalOpen}
        onClose={() => {
          if (!savingScenario) setSaveModalOpen(false);
        }}
        title="Save Planning Scenario"
        subtitle="Store your current assumptions in the local SQLite ledger for side-by-side comparison."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingScenario}
              onClick={() => setSaveModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="save-scenario-form"
              className="btn btn-primary"
              disabled={savingScenario}
            >
              {savingScenario ? 'Saving…' : 'Save Scenario'}
            </button>
          </>
        }
      >
        <form
          id="save-scenario-form"
          className="stack-md"
          onSubmit={(e) => void handleCreateScenarioSubmit(e)}
        >
          <div className="field">
            <label htmlFor="scen-name-input" className="field-label">
              Scenario Name
            </label>
            <input
              id="scen-name-input"
              type="text"
              className="input"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="e.g. Max TFSA + 8% Growth"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="scen-desc-input" className="field-label">
              Notes (optional)
            </label>
            <textarea
              id="scen-desc-input"
              className="textarea"
              value={saveDescription}
              onChange={(e) => setSaveDescription(e.target.value)}
              placeholder="Summary of contribution or payoff assumptions…"
            />
          </div>
        </form>
      </Modal>

      {/* Delete Scenario Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingScenario) setDeleteTarget(null);
        }}
        title="Delete Scenario"
        subtitle="This removes the saved planning scenario from your workspace."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={deletingScenario}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deletingScenario}
              onClick={() => {
                void handleConfirmDeleteScenario();
              }}
            >
              {deletingScenario ? 'Deleting…' : 'Delete Scenario'}
            </button>
          </>
        }
      >
        {deleteTarget ? (
          <p style={{ fontSize: '0.9rem', lineHeight: 1.5 }}>
            Delete saved scenario <strong>{deleteTarget.name}</strong>? Your actual account balances
            and transactions remain untouched.
          </p>
        ) : null}
      </Modal>
    </div>
  );
}

export default PlannerPage;
