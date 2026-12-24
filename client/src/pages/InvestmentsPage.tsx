import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Bell,
  Calculator,
  Check,
  ChevronDown,
  ChevronRight,
  Columns3,
  Edit3,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  computeDividendSummary,
  computePortfolioInsights,
  computeRebalancePlan,
  getDetailedAssetSlice,
} from '@shared/analytics/portfolio';
import type {
  ContributionRoomResponse,
  CreateHoldingRequest,
  InvestmentsOverviewResponse,
  InvestmentsScope,
  RebalanceCalculateResponse,
} from '@shared/types/api';
import type {
  AccountSubtype,
  Currency,
  EnrichedHolding,
  HoldingAssetClass,
  HoldingGeography,
  MarketQuote,
  RegisteredAccountType,
  RegisteredYtdMode,
  TimeRange,
} from '@shared/types/finance';
import {
  ApiError,
  api,
  type StockAlertDto,
  type StockPlanDto,
} from '../api/client';
import {
  DateRangePopover,
  EmptyState,
  InfoTooltip,
  InstitutionLinkButton,
  KpiCard,
  Modal,
  MoneyText,
  PageBackButton,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
  type StatusTone,
} from '../components/ui';
import { CanadianTaxCard } from '../components/CanadianTaxCard';
import { AllocationDonut } from '../components/investments/AllocationDonut';
import { PortfolioSummaryCard } from '../components/investments/PortfolioSummaryCard';
import { useApp } from '../context/AppContext';
import { resolveInstitutionLinks } from '../utils/institutions';
import {
  formatCompactCurrency,
  formatCurrency,
  formatDate,
  formatNumber,
  formatPct,
  getAssetClassLabel,
  getSubtypeLabel,
} from '../utils/format';
import {
  buildAccountsHref,
  buildPlannerHref,
  buildSettingsHref,
  buildStocksHref,
  buildTransactionsHref,
  getMonthRangeForDate,
} from '../utils/navigation';
import './InvestmentsPage.css';

type PerformanceMode = 'value' | 'benchmark';
type AllocationAngle = 'account' | 'currency' | 'asset' | 'sector' | 'holdings';
type RebalanceMode = 'buy_only' | 'full';
type ToggleableHoldingColumnId =
  | 'security'
  | 'shares'
  | 'avgCost'
  | 'livePrice'
  | 'dayChange'
  | 'marketValue'
  | 'unrealizedGl'
  | 'weightTarget';

const HOLDINGS_COLUMNS: ReadonlyArray<{ id: ToggleableHoldingColumnId; label: string }> = [
  { id: 'security', label: 'Security & Account' },
  { id: 'shares', label: 'Shares' },
  { id: 'avgCost', label: 'Avg Cost' },
  { id: 'livePrice', label: 'Live Price' },
  { id: 'dayChange', label: "Day's Change" },
  { id: 'marketValue', label: 'Market Value' },
  { id: 'unrealizedGl', label: 'Unrealized G/L' },
  { id: 'weightTarget', label: 'Weight / Target' },
];

const DEFAULT_VISIBLE_HOLDING_COLUMNS: Record<ToggleableHoldingColumnId, boolean> = {
  security: true,
  shares: true,
  avgCost: true,
  livePrice: true,
  dayChange: true,
  marketValue: true,
  unrealizedGl: true,
  weightTarget: true,
};

const HOLDING_COLUMNS_STORAGE_KEY = 'meridian.investments.holdingColumns.v1';
const LIVE_FEED_STORAGE_KEY = 'meridian.investments.liveFeedEnabled';

function readStoredHoldingColumns(): Record<ToggleableHoldingColumnId, boolean> {
  try {
    const raw = window.localStorage.getItem(HOLDING_COLUMNS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VISIBLE_HOLDING_COLUMNS };
    const parsed = JSON.parse(raw) as Partial<Record<ToggleableHoldingColumnId, unknown>>;
    const next = { ...DEFAULT_VISIBLE_HOLDING_COLUMNS };
    for (const col of HOLDINGS_COLUMNS) {
      if (typeof parsed[col.id] === 'boolean') {
        next[col.id] = parsed[col.id] as boolean;
      }
    }
    return next;
  } catch {
    return { ...DEFAULT_VISIBLE_HOLDING_COLUMNS };
  }
}

function readStoredLiveFeedEnabled(): boolean {
  try {
    return window.localStorage.getItem(LIVE_FEED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function formatRelativeAge(iso: string | null, nowMs: number): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

type HoldingsSortKey =
  | 'symbol'
  | 'quantity'
  | 'avgCost'
  | 'currentPrice'
  | 'dayChangePct'
  | 'dayChangeCad'
  | 'marketValueCad'
  | 'unrealizedGainCad'
  | 'actualWeight';
type SortDirection = 'asc' | 'desc';
type LowerTab = 'dividends' | 'contribution' | 'activity';
type ActivityTypeFilter =
  | 'all'
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'interest'
  | 'split'
  | 'deposit'
  | 'withdrawal'
  | 'fee';

const VALID_RANGES = new Set<TimeRange>(['1D', '1W', '1M', '3M', '6M', 'YTD', '1Y', 'ALL']);
const VALID_ANGLES = new Set<AllocationAngle>(['account', 'currency', 'asset', 'sector', 'holdings']);
const VALID_ACTIVITY_TYPES = new Set<ActivityTypeFilter>([
  'all',
  'buy',
  'sell',
  'dividend',
  'interest',
  'split',
  'deposit',
  'withdrawal',
  'fee',
]);

function parseTimeRange(raw: string | null): TimeRange {
  const upper = (raw ?? '').trim().toUpperCase() as TimeRange;
  return VALID_RANGES.has(upper) ? upper : '1Y';
}

function parseIsoDateParam(raw: string | null): string {
  const clean = (raw ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : '';
}

function parseMonthParam(raw: string | null): string {
  const clean = (raw ?? '').trim();
  return /^\d{4}-\d{2}$/.test(clean) ? clean : '';
}

function parsePerfMode(raw: string | null): PerformanceMode {
  return raw === 'benchmark' ? 'benchmark' : 'value';
}

function parseAllocationAngle(raw: string | null): AllocationAngle {
  return raw && VALID_ANGLES.has(raw as AllocationAngle) ? (raw as AllocationAngle) : 'account';
}

function parseLowerTab(raw: string | null): LowerTab {
  return raw === 'contribution' || raw === 'activity' ? raw : 'dividends';
}

function parseActivityType(raw: string | null): ActivityTypeFilter {
  return raw && VALID_ACTIVITY_TYPES.has(raw as ActivityTypeFilter)
    ? (raw as ActivityTypeFilter)
    : 'all';
}

function parseRebalanceMode(raw: string | null): RebalanceMode {
  return raw === 'full' ? 'full' : 'buy_only';
}

function parseTaxYearParam(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1990 && n <= 2100 ? n : undefined;
}

function getHoldingDayChangeCad(h: EnrichedHolding, fxRate: number): number {
  const fx = h.currency === 'USD' ? fxRate : 1;
  const dayChangePerShare =
    h.previousClose > 0 ? h.currentPrice - h.previousClose : h.currentPrice * (h.dayChangePct / 100);
  return dayChangePerShare * h.quantity * fx;
}

function inferSymbolMeta(symbol: string, currency: Currency): {
  geography: HoldingGeography;
  assetClass: HoldingAssetClass;
} {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('.TO') || upper.endsWith('.V') || upper.endsWith('.NE') || upper.endsWith('.CN')) {
    return { geography: 'Canada', assetClass: 'equity' };
  }
  if (currency === 'USD') {
    return { geography: 'US', assetClass: 'equity' };
  }
  return { geography: 'Canada', assetClass: 'equity' };
}

function getSymbolPlanAlertMeta(
  symbol: string,
  currentPrice: number,
  currency: Currency,
  plansBySymbol: Record<string, StockPlanDto>,
  alertsBySymbol: Record<string, StockAlertDto[]>,
): {
  planBadge: { label: string; tone: StatusTone } | null;
  alertBadge: { label: string; tone: StatusTone } | null;
} {
  const upper = symbol.trim().toUpperCase();
  const plan = plansBySymbol[upper];
  const alerts = alertsBySymbol[upper] ?? [];
  let planBadge: { label: string; tone: StatusTone } | null = null;

  if (plan) {
    if (plan.targetBuy != null && plan.targetBuy > 0 && currentPrice > 0 && currentPrice <= plan.targetBuy) {
      planBadge = {
        label: `Buy ≤ ${formatCurrency(plan.targetBuy, currency)}`,
        tone: 'positive',
      };
    } else if (
      plan.targetSell != null &&
      plan.targetSell > 0 &&
      currentPrice > 0 &&
      currentPrice >= plan.targetSell
    ) {
      planBadge = {
        label: `Sell ≥ ${formatCurrency(plan.targetSell, currency)}`,
        tone: 'warning',
      };
    } else if (plan.targetBuy != null && plan.targetBuy > 0) {
      planBadge = {
        label: `Target ${formatCurrency(plan.targetBuy, currency)}`,
        tone: 'neutral',
      };
    } else if (plan.targetSell != null && plan.targetSell > 0) {
      planBadge = {
        label: `Sell ${formatCurrency(plan.targetSell, currency)}`,
        tone: 'neutral',
      };
    }
  }

  const firedCount = alerts.filter((a) => Boolean(a.triggeredAt)).length;
  const activeCount = alerts.filter((a) => !a.triggeredAt).length;
  let alertBadge: { label: string; tone: StatusTone } | null = null;
  if (firedCount > 0) {
    alertBadge = {
      label: firedCount > 1 ? `${firedCount} Alerts Fired` : 'Alert Fired',
      tone: 'warning',
    };
  } else if (activeCount > 0) {
    alertBadge = {
      label: `${activeCount} Alert${activeCount > 1 ? 's' : ''}`,
      tone: 'benchmark',
    };
  }

  return { planBadge, alertBadge };
}

const TIME_RANGE_OPTIONS: ReadonlyArray<SegmentedOption<TimeRange>> = [
  { value: '1D', label: '1D' },
  { value: '1W', label: '1W' },
  { value: '1M', label: '1M' },
  { value: '3M', label: '3M' },
  { value: '6M', label: '6M' },
  { value: 'YTD', label: 'YTD' },
  { value: '1Y', label: '1Y' },
  { value: 'ALL', label: 'ALL' },
];

const PERF_MODE_OPTIONS: ReadonlyArray<SegmentedOption<PerformanceMode>> = [
  { value: 'value', label: 'Value vs. Contributions' },
  { value: 'benchmark', label: 'Return % vs. Benchmarks' },
];

const SCOPE_OPTIONS: ReadonlyArray<SegmentedOption<InvestmentsScope>> = [
  { value: 'personal', label: 'Me' },
  { value: 'household', label: 'Household' },
];

const ALLOCATION_OPTIONS: ReadonlyArray<SegmentedOption<AllocationAngle>> = [
  { value: 'account', label: 'Account' },
  { value: 'currency', label: 'Currency' },
  { value: 'asset', label: 'Asset' },
  { value: 'sector', label: 'Sector' },
  { value: 'holdings', label: 'Holdings' },
];

const ALLOCATION_OPTIONS_HOUSEHOLD: ReadonlyArray<SegmentedOption<AllocationAngle>> = [
  { value: 'account', label: 'Account' },
  { value: 'currency', label: 'Currency' },
  { value: 'asset', label: 'Asset' },
  { value: 'sector', label: 'Sector' },
];

const REBALANCE_MODE_OPTIONS: ReadonlyArray<SegmentedOption<RebalanceMode>> = [
  { value: 'buy_only', label: 'Buy-Only with New Cash' },
  { value: 'full', label: 'Full Rebalance' },
];

const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
];

const SECTOR_SUGGESTIONS = [
  'Broad Market ETF',
  'US Equity ETF',
  'Canadian Dividend',
  'High Interest Cash',
  'Financials',
  'Technology',
  'Energy',
  'Industrials',
  'Real Estate',
  'Fixed Income',
];

interface HoldingFormState {
  accountId: string;
  createNewAccount: boolean;
  newAccountName: string;
  newAccountSubtype: AccountSubtype;
  newAccountCurrency: Currency;
  symbol: string;
  name: string;
  quantity: string;
  avgCost: string;
  currency: Currency;
  assetClass: HoldingAssetClass;
  sector: string;
  geography: HoldingGeography;
  targetWeight: string;
  annualDividendPerShare: string;
}

const DEFAULT_HOLDING_FORM: HoldingFormState = {
  accountId: '',
  createNewAccount: false,
  newAccountName: 'NBDB TFSA',
  newAccountSubtype: 'tfsa',
  newAccountCurrency: 'CAD',
  symbol: '',
  name: '',
  quantity: '',
  avgCost: '',
  currency: 'CAD',
  assetClass: 'equity',
  sector: 'Broad Market ETF',
  geography: 'Canada',
  targetWeight: '0',
  annualDividendPerShare: '0',
};

function getChartColor(index: number): string {
  return CHART_COLORS[index % CHART_COLORS.length];
}

interface TooltipPayloadItem {
  dataKey?: string | number;
  name?: string;
  value?: number | string | null;
  color?: string;
  payload?: Record<string, unknown>;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
  mode: PerformanceMode;
}

function PerformanceTooltip({ active, payload, label, mode }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const firstPayload = payload[0]?.payload;
  const rawDate = typeof firstPayload?.date === 'string' ? firstPayload.date : label;

  if (mode === 'value') {
    const valueCad = Number(firstPayload?.portfolioValueCad ?? 0);
    const contribCad = Number(firstPayload?.contributionsCad ?? 0);
    const marketGainCad = valueCad - contribCad;

    return (
      <div className="chart-tooltip">
        <div className="chart-tooltip-title">{formatDate(rawDate, 'medium')}</div>
        <div className="chart-tooltip-rows">
          <div className="chart-tooltip-row">
            <span className="chart-tooltip-name">
              <span className="series-swatch" style={{ backgroundColor: 'var(--chart-1)' }} />
              Portfolio Value
            </span>
            <span className="chart-tooltip-val">
              <MoneyText amount={valueCad} currency="CAD" />
            </span>
          </div>
          <div className="chart-tooltip-row">
            <span className="chart-tooltip-name">
              <span className="series-swatch" style={{ backgroundColor: 'var(--chart-2)' }} />
              Contributions
            </span>
            <span className="chart-tooltip-val">
              <MoneyText amount={contribCad} currency="CAD" />
            </span>
          </div>
          <div className="chart-tooltip-row">
            <span className="chart-tooltip-name">Market Gain</span>
            <span className="chart-tooltip-val">
              <MoneyText amount={marketGainCad} currency="CAD" signed colorize />
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{formatDate(rawDate, 'medium')}</div>
      <div className="chart-tooltip-rows">
        {payload.map((entry) => {
          const val = typeof entry.value === 'number' ? entry.value : Number(entry.value);
          if (!Number.isFinite(val)) return null;
          return (
            <div key={String(entry.dataKey)} className="chart-tooltip-row">
              <span className="chart-tooltip-name">
                <span className="series-swatch" style={{ backgroundColor: entry.color }} />
                {entry.name}
              </span>
              <span
                className={`chart-tooltip-val tabular-nums ${
                  val > 0 ? 'text-positive' : val < 0 ? 'text-negative' : ''
                }`}
              >
                {formatPct(val, true, 2)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DividendTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const amountCad = Number(payload[0]?.value ?? 0);

  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{formatDate(label, 'month')}</div>
      <div className="chart-tooltip-rows">
        <div className="chart-tooltip-row">
          <span className="chart-tooltip-name">Dividends</span>
          <span className="chart-tooltip-val">
            <MoneyText amount={amountCad} currency="CAD" />
          </span>
        </div>
      </div>
    </div>
  );
}

export function InvestmentsPage() {
  const navigate = useNavigate();
  const {
    workspace,
    refreshKey,
    fhsaEligible,
    province,
    currentUser,
    demoGuest,
    refreshAll,
    bumpRefresh,
    notify,
  } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();

  const hasHousehold = Boolean(currentUser?.householdId && !demoGuest);
  const rawScopeParam = searchParams.get('scope');
  const scope: InvestmentsScope =
    hasHousehold && rawScopeParam === 'household' ? 'household' : 'personal';
  const isHouseholdView = scope === 'household';

  const updateUrlParams = useCallback(
    (mutate: (next: URLSearchParams) => void, replace = true) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mutate(next);
          return next;
        },
        replace ? { replace: true } : undefined,
      );
    },
    [setSearchParams],
  );

  // Reactive URL-derived state
  const range = parseTimeRange(searchParams.get('range'));
  const customFrom = parseIsoDateParam(searchParams.get('from'));
  const customTo = parseIsoDateParam(searchParams.get('to'));
  const perfMode = parsePerfMode(searchParams.get('perfMode'));
  const allocationAngle = parseAllocationAngle(searchParams.get('angle'));
  const expandedSliceKey = searchParams.get('slice') || null;
  const [hoveredSliceKey, setHoveredSliceKey] = useState<string | null>(null);

  useEffect(() => {
    setHoveredSliceKey(null);
  }, [allocationAngle]);
  const accountFilter = searchParams.get('accountId') || 'ALL';
  const accountTypeFilter = searchParams.get('accountType') || '';
  const assetClassFilter = searchParams.get('assetClass') || '';
  const sectorFilter = searchParams.get('sector') || '';
  const currencyFilter = (searchParams.get('currency') || '').toUpperCase();
  const urlSymbol = (searchParams.get('symbol') || '').trim().toUpperCase();
  const urlAction = searchParams.get('action');
  const urlSection = searchParams.get('section');
  const urlTabRaw = searchParams.get('tab');
  const lowerTab = parseLowerTab(urlTabRaw);
  const activityTypeFilter = parseActivityType(searchParams.get('activityType'));
  const activityAccountId = searchParams.get('activityAccountId') || 'ALL';
  const activityMonth = parseMonthParam(searchParams.get('activityMonth'));
  const urlActivitySearch = searchParams.get('activitySearch') || '';
  const rebalanceAccountId = searchParams.get('rebalanceAccountId') || 'ALL';
  const rebalanceMode = parseRebalanceMode(searchParams.get('rebalanceMode'));
  const urlRebalanceContrib = searchParams.get('rebalanceContribution');
  const urlTaxYear = parseTaxYearParam(searchParams.get('taxYear'));

  const [showSp500, setShowSp500] = useState<boolean>(true);
  const [showTsx, setShowTsx] = useState<boolean>(true);

  const [data, setData] = useState<InvestmentsOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchingRange, setFetchingRange] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshingQuotes, setRefreshingQuotes] = useState<boolean>(false);
  const [liveFeedEnabled, setLiveFeedEnabled] = useState<boolean>(() => readStoredLiveFeedEnabled());
  const [lastBrokerSyncAt, setLastBrokerSyncAt] = useState<string | null>(null);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [visibleHoldingColumns, setVisibleHoldingColumns] = useState<
    Record<ToggleableHoldingColumnId, boolean>
  >(() => readStoredHoldingColumns());
  const [columnMenuOpen, setColumnMenuOpen] = useState<boolean>(false);
  const columnMenuRef = useRef<HTMLDivElement | null>(null);
  const [plansBySymbol, setPlansBySymbol] = useState<Record<string, StockPlanDto>>({});
  const [alertsBySymbol, setAlertsBySymbol] = useState<Record<string, StockAlertDto[]>>({});

  // Add / Edit / Delete Holding modals
  const [holdingModalOpen, setHoldingModalOpen] = useState<boolean>(false);
  const [editingHolding, setEditingHolding] = useState<EnrichedHolding | null>(null);
  const [holdingForm, setHoldingForm] = useState<HoldingFormState>(DEFAULT_HOLDING_FORM);
  const [savingHolding, setSavingHolding] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EnrichedHolding | null>(null);
  const [deletingHolding, setDeletingHolding] = useState<boolean>(false);
  const [expandedHoldingId, setExpandedHoldingId] = useState<string | null>(null);

  // Rebalancer state
  const [contributionInput, setContributionInput] = useState<string>(
    urlRebalanceContrib ?? '1000',
  );
  const lastSyncedContribRef = useRef<string | null>(urlRebalanceContrib);
  useEffect(() => {
    if (urlRebalanceContrib !== lastSyncedContribRef.current) {
      lastSyncedContribRef.current = urlRebalanceContrib;
      if (urlRebalanceContrib !== null) {
        setContributionInput(urlRebalanceContrib);
      }
    }
  }, [urlRebalanceContrib]);

  const [draftTargetWeights, setDraftTargetWeights] = useState<Record<string, string>>({});
  const [weightsDirty, setWeightsDirty] = useState<boolean>(false);
  const [savingWeights, setSavingWeights] = useState<boolean>(false);
  const [calculatingTrades, setCalculatingTrades] = useState<boolean>(false);
  const [serverRebalancePlan, setServerRebalancePlan] =
    useState<RebalanceCalculateResponse | null>(null);
  const [cashInputFlash, setCashInputFlash] = useState<boolean>(false);
  const cashFlashTimerRef = useRef<number | null>(null);

  const triggerCashInputFlash = useCallback(() => {
    if (cashFlashTimerRef.current !== null) {
      window.clearTimeout(cashFlashTimerRef.current);
    }
    setCashInputFlash(false);
    window.requestAnimationFrame(() => {
      setCashInputFlash(true);
      cashFlashTimerRef.current = window.setTimeout(() => {
        setCashInputFlash(false);
        cashFlashTimerRef.current = null;
      }, 650);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (cashFlashTimerRef.current !== null) {
        window.clearTimeout(cashFlashTimerRef.current);
      }
    };
  }, []);

  // Holdings table sorting & inline target edit state
  const [holdingsSort, setHoldingsSort] = useState<{ key: HoldingsSortKey; dir: SortDirection }>({
    key: 'marketValueCad',
    dir: 'desc',
  });
  const [inlineTargetId, setInlineTargetId] = useState<string | null>(null);
  const [inlineTargetValue, setInlineTargetValue] = useState<string>('');
  const [savingInlineTarget, setSavingInlineTarget] = useState<boolean>(false);

  // Lower tabbed section state
  const [contributionRoom, setContributionRoom] = useState<ContributionRoomResponse | null>(null);
  const [contributionDraft, setContributionDraft] = useState<
    Record<
      RegisteredAccountType,
      {
        annualLimit: string;
        carryForwardRoom: string;
        ytdContributions: string;
        ytdMode: RegisteredYtdMode;
      }
    >
  >({
    tfsa: { annualLimit: '7000', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
    rrsp: { annualLimit: '0', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
    fhsa: { annualLimit: '8000', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
  });
  const [savingContributionRoom, setSavingContributionRoom] = useState<boolean>(false);

  const [activitySearch, setActivitySearch] = useState<string>(urlActivitySearch);
  const lastSyncedActivitySearchRef = useRef<string>(urlActivitySearch);
  useEffect(() => {
    if (urlActivitySearch !== lastSyncedActivitySearchRef.current) {
      lastSyncedActivitySearchRef.current = urlActivitySearch;
      setActivitySearch(urlActivitySearch);
    }
  }, [urlActivitySearch]);

  const flashTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const scrollAndFlash = useCallback((elementId: string) => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(elementId);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.remove('highlight-flash');
      void el.offsetWidth;
      el.classList.add('highlight-flash');
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        el.classList.remove('highlight-flash');
        flashTimerRef.current = null;
      }, 2100);
    });
  }, []);

  const skipNextTabScrollRef = useRef(false);

  const overviewSeqRef = useRef(0);
  const loadOverview = useCallback(
    async (
      targetRange: TimeRange,
      isInitialOrWorkspaceSwitch: boolean,
      customRange?: { from?: string; to?: string },
      targetScope: InvestmentsScope = scope,
    ) => {
      const seq = ++overviewSeqRef.current;
      if (isInitialOrWorkspaceSwitch) {
        setLoading(true);
      } else {
        setFetchingRange(true);
      }
      setError(null);

      try {
        const overview = await api.investments.overview(targetRange, {
          ...(customRange ?? {}),
          scope: targetScope,
        });
        if (seq !== overviewSeqRef.current) return;
        setData(overview);
        setServerRebalancePlan(null);
      } catch (err) {
        if (seq !== overviewSeqRef.current) return;
        const msg = err instanceof ApiError ? err.message : 'Unable to load investments overview.';
        setError(msg);
      } finally {
        if (seq === overviewSeqRef.current) {
          setLoading(false);
          setFetchingRange(false);
        }
      }
    },
    [scope],
  );

  const loadContributionRoom = useCallback(async () => {
    try {
      const resp = await api.investments.getContributionRoom();
      setContributionRoom(resp);
      const nextDraft: Record<
        RegisteredAccountType,
        {
          annualLimit: string;
          carryForwardRoom: string;
          ytdContributions: string;
          ytdMode: RegisteredYtdMode;
        }
      > = {
        tfsa: { annualLimit: '7000', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
        rrsp: { annualLimit: '0', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
        fhsa: { annualLimit: '8000', carryForwardRoom: '0', ytdContributions: '0', ytdMode: 'auto' },
      };
      for (const b of resp.buckets) {
        nextDraft[b.accountType] = {
          annualLimit: String(b.annualLimit),
          carryForwardRoom: String(b.carryForwardRoom),
          ytdContributions: String(b.ytdContributed),
          ytdMode: b.ytdMode ?? 'auto',
        };
      }
      setContributionDraft(nextDraft);
    } catch {
      // Non-blocking: lower tab gracefully shows fallback if unavailable
    }
  }, []);

  useEffect(() => {
    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
    void loadOverview(range, data === null, customRange, scope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customFrom, customTo, refreshKey, workspace, scope]);

  useEffect(() => {
    void loadContributionRoom();
  }, [loadContributionRoom, refreshKey, workspace]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.stocks.plans(), api.stocks.alerts()])
      .then(([plansRes, alertsRes]) => {
        if (cancelled) return;
        const pMap: Record<string, StockPlanDto> = {};
        for (const p of plansRes.plans) {
          pMap[p.symbol.trim().toUpperCase()] = p;
        }
        const aMap: Record<string, StockAlertDto[]> = {};
        for (const a of alertsRes.alerts) {
          const sym = a.symbol.trim().toUpperCase();
          if (!aMap[sym]) aMap[sym] = [];
          aMap[sym].push(a);
        }
        setPlansBySymbol(pMap);
        setAlertsBySymbol(aMap);
      })
      .catch(() => {
        // Non-critical plan/alert enrichment
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshKey]);

  const effectiveRebalanceAccountId = useMemo(() => {
    if (!data || rebalanceAccountId === 'ALL') return 'ALL';
    return data.investmentAccounts.some((a) => a.id === rebalanceAccountId)
      ? rebalanceAccountId
      : 'ALL';
  }, [data, rebalanceAccountId]);

  const rebalanceScopedHoldings = useMemo(() => {
    if (!data) return [];
    if (effectiveRebalanceAccountId === 'ALL') return data.holdings;
    return data.holdings.filter((h) => h.accountId === effectiveRebalanceAccountId);
  }, [data, effectiveRebalanceAccountId]);

  // Sync draft target weights per symbol whenever holdings or rebalance account scope refresh
  const symbolHoldingSummary = useMemo(() => {
    if (!data) return [];
    const map = new Map<
      string,
      {
        symbol: string;
        name: string;
        currency: Currency;
        holdings: EnrichedHolding[];
        savedTargetWeight: number;
        currentValueCad: number;
      }
    >();

    for (const h of rebalanceScopedHoldings) {
      const existing = map.get(h.symbol);
      if (existing) {
        existing.holdings.push(h);
        existing.savedTargetWeight += h.targetWeight;
        existing.currentValueCad += h.marketValueCad;
      } else {
        map.set(h.symbol, {
          symbol: h.symbol,
          name: h.name,
          currency: h.currency,
          holdings: [h],
          savedTargetWeight: h.targetWeight,
          currentValueCad: h.marketValueCad,
        });
      }
    }
    return Array.from(map.values());
  }, [data, rebalanceScopedHoldings]);

  useEffect(() => {
    const nextWeights: Record<string, string> = {};
    for (const entry of symbolHoldingSummary) {
      nextWeights[entry.symbol] = String(Math.round(entry.savedTargetWeight * 100) / 100);
    }
    setDraftTargetWeights(nextWeights);
    setWeightsDirty(false);
  }, [symbolHoldingSummary]);

  const quotesBySymbol = useMemo<Record<string, MarketQuote>>(() => {
    if (!data) return {};
    const record: Record<string, MarketQuote> = {};
    for (const q of data.quotes) {
      record[q.symbol] = q;
    }
    return record;
  }, [data]);

  const parsedTargetWeights = useMemo<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const entry of symbolHoldingSummary) {
      const raw = Number(draftTargetWeights[entry.symbol] ?? entry.savedTargetWeight);
      out[entry.symbol] = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    }
    return out;
  }, [draftTargetWeights, symbolHoldingSummary]);

  const savedTargetWeightMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of symbolHoldingSummary) {
      map.set(entry.symbol, Math.round(entry.savedTargetWeight * 100) / 100);
    }
    return map;
  }, [symbolHoldingSummary]);

  const targetWeightSum = useMemo(() => {
    return Object.values(parsedTargetWeights).reduce((sum, w) => sum + w, 0);
  }, [parsedTargetWeights]);

  const isTargetSumValid = Math.abs(targetWeightSum - 100) < 0.05;

  const parsedContributionCad = useMemo(() => {
    const val = Number(contributionInput);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }, [contributionInput]);

  const liveRebalancePlan = useMemo<RebalanceCalculateResponse | null>(() => {
    if (!data || rebalanceScopedHoldings.length === 0) return null;
    if (!weightsDirty && serverRebalancePlan) {
      return serverRebalancePlan;
    }
    return computeRebalancePlan(
      rebalanceScopedHoldings,
      quotesBySymbol,
      parsedContributionCad,
      rebalanceMode === 'full',
      data.fxRate,
      parsedTargetWeights,
    );
  }, [
    data,
    rebalanceScopedHoldings,
    quotesBySymbol,
    parsedContributionCad,
    rebalanceMode,
    parsedTargetWeights,
    weightsDirty,
    serverRebalancePlan,
  ]);

  const portfolioInsights = useMemo(() => {
    if (!data) return null;
    const totalCashUsdCad = data.investmentAccounts
      .filter((a) => !a.isHidden && a.currency === 'USD' && a.balance > 0)
      .reduce((sum, a) => sum + a.balance * data.fxRate, 0);
    return computePortfolioInsights(
      data.performanceSeries,
      data.holdings,
      totalCashUsdCad,
      data.totalPortfolioCad,
    );
  }, [data]);

  const todaySummary = useMemo(() => {
    if (!data) return null;
    const bySymbol = new Map<
      string,
      { symbol: string; dayChangeCad: number; prevValueCad: number }
    >();
    for (const h of data.holdings) {
      const fx = h.currency === 'USD' ? data.fxRate : 1;
      const dayChangePerShare =
        h.previousClose > 0
          ? h.currentPrice - h.previousClose
          : h.currentPrice * (h.dayChangePct / 100);
      const dayChangeCad = dayChangePerShare * h.quantity * fx;
      const prevPrice =
        h.previousClose > 0
          ? h.previousClose
          : h.dayChangePct !== -100
            ? h.currentPrice / (1 + h.dayChangePct / 100)
            : 0;
      const prevValueCad = prevPrice * h.quantity * fx;
      const key = h.symbol.toUpperCase();
      const cur = bySymbol.get(key);
      if (cur) {
        cur.dayChangeCad += dayChangeCad;
        cur.prevValueCad += prevValueCad;
      } else {
        bySymbol.set(key, { symbol: h.symbol, dayChangeCad, prevValueCad });
      }
    }

    const movers = Array.from(bySymbol.values()).map((m) => ({
      symbol: m.symbol,
      dayChangeCad: m.dayChangeCad,
      dayChangePct: m.prevValueCad > 0 ? (m.dayChangeCad / m.prevValueCad) * 100 : 0,
    }));

    const topGainers = movers
      .filter((m) => m.dayChangeCad > 0.005)
      .sort((a, b) => b.dayChangeCad - a.dayChangeCad);
    const topLosers = movers
      .filter((m) => m.dayChangeCad < -0.005)
      .sort((a, b) => a.dayChangeCad - b.dayChangeCad);
    const topMoversByDollar = [...movers]
      .filter((m) => Math.abs(m.dayChangeCad) > 0.005)
      .sort((a, b) => Math.abs(b.dayChangeCad) - Math.abs(a.dayChangeCad))
      .slice(0, 6);
    const topMoversByPct = [...movers]
      .filter((m) => Math.abs(m.dayChangePct) > 0.0005)
      .sort((a, b) => Math.abs(b.dayChangePct) - Math.abs(a.dayChangePct))
      .slice(0, 6);

    return {
      topGainer: topGainers[0] ?? null,
      topDrag: topLosers[0] ?? null,
      topGainers,
      topLosers,
      topMoversByDollar,
      topMoversByPct,
    };
  }, [data]);

  const dividendSummary = useMemo(() => {
    if (!data) return null;
    return computeDividendSummary(data.activities, data.holdings, data.fxRate);
  }, [data]);

  const dividendHoldings = useMemo(() => {
    if (!data) return [];
    return [...data.holdings]
      .filter((h) => h.estimatedAnnualDividendCad > 0 || h.annualDividendPerShare > 0)
      .sort((a, b) => b.estimatedAnnualDividendCad - a.estimatedAnnualDividendCad);
  }, [data]);

  const recentDividends = useMemo(() => {
    if (!data) return [];
    return data.activities.filter((a) => a.type === 'dividend').slice(0, 5);
  }, [data]);

  const accountMapById = useMemo(
    () => new Map((data?.investmentAccounts ?? []).map((a) => [a.id, a])),
    [data],
  );

  const effectiveAccountFilter = useMemo(() => {
    if (!data || accountFilter === 'ALL') return 'ALL';
    return data.investmentAccounts.some((a) => a.id === accountFilter) ? accountFilter : 'ALL';
  }, [data, accountFilter]);

  const effectiveActivityAccountId = useMemo(() => {
    if (!data || activityAccountId === 'ALL') return 'ALL';
    return data.investmentAccounts.some((a) => a.id === activityAccountId)
      ? activityAccountId
      : 'ALL';
  }, [data, activityAccountId]);

  const filteredActivities = useMemo(() => {
    if (!data) return [];
    const q = activitySearch.trim().toLowerCase();
    return data.activities.filter((act) => {
      if (activityTypeFilter !== 'all' && act.type !== activityTypeFilter) return false;
      if (effectiveActivityAccountId !== 'ALL' && act.accountId !== effectiveActivityAccountId) {
        return false;
      }
      if (activityMonth && !act.date.startsWith(`${activityMonth}-`)) return false;
      if (!q) return true;
      const acctName = act.accountName ?? accountMapById.get(act.accountId)?.name ?? '';
      const hay = `${act.symbol ?? ''} ${act.description} ${act.type} ${acctName}`.toLowerCase();
      return hay.includes(q);
    });
  }, [
    data,
    activitySearch,
    activityTypeFilter,
    effectiveActivityAccountId,
    activityMonth,
    accountMapById,
  ]);

  const allocationSlices = useMemo<
    Array<{ key: string; label: string; detail?: string; valueCad: number; pct: number }>
  >(() => {
    if (!data) return [];
    switch (allocationAngle) {
      case 'account':
        return data.allocationByAccountType;
      case 'currency':
        return data.allocationByCurrency;
      case 'asset':
        return data.allocationByAssetClass;
      case 'sector':
        return data.allocationBySector;
      case 'holdings': {
        const grouped = new Map<
          string,
          { label: string; name: string; valueCad: number; accountIds: Set<string> }
        >();
        for (const h of data.holdings) {
          const valCad = Math.max(0, h.marketValueCad);
          if (valCad <= 0) continue;
          const symbol = h.symbol.trim().toUpperCase();
          const key = symbol || h.name.trim().toUpperCase() || h.id;
          const existing = grouped.get(key);
          if (existing) {
            existing.valueCad += valCad;
            existing.accountIds.add(h.accountId);
            if (!existing.name && h.name) existing.name = h.name;
          } else {
            grouped.set(key, {
              label: symbol || h.name || key,
              name: h.name,
              valueCad: valCad,
              accountIds: new Set([h.accountId]),
            });
          }
        }

        const raw: Array<{ key: string; label: string; detail?: string; valueCad: number }> = [];
        for (const [key, entry] of grouped.entries()) {
          const acctCount = entry.accountIds.size;
          const acctSuffix = acctCount > 1 ? `${acctCount} accounts` : '';
          const detail = [entry.name && entry.name !== entry.label ? entry.name : '', acctSuffix]
            .filter(Boolean)
            .join(' · ');
          raw.push({
            key,
            label: entry.label,
            detail: detail || undefined,
            valueCad: Math.round((entry.valueCad + Number.EPSILON) * 100) / 100,
          });
        }

        if (data.totalCashCad > 0) {
          raw.push({
            key: '__cash__',
            label: 'Uninvested Cash',
            valueCad: Math.round((data.totalCashCad + Number.EPSILON) * 100) / 100,
          });
        }

        raw.sort((a, b) => b.valueCad - a.valueCad);
        const total = raw.reduce((sum, item) => sum + item.valueCad, 0);
        return raw.map((item) => ({
          ...item,
          pct: total > 0 ? Math.round(((item.valueCad / total) * 100 + Number.EPSILON) * 10000) / 10000 : 0,
        }));
      }
    }
  }, [data, allocationAngle]);

  const coloredAllocationSlices = useMemo(
    () =>
      allocationSlices.map((slice, idx) => ({
        ...slice,
        color: getChartColor(idx),
      })),
    [allocationSlices],
  );

  const selectedAllocationSlice = useMemo(
    () =>
      expandedSliceKey
        ? coloredAllocationSlices.find((s) => s.key === expandedSliceKey) ?? null
        : null,
    [coloredAllocationSlices, expandedSliceKey],
  );

  const allocationItemsByKey = useMemo(() => {
    const map = new Map<
      string,
      Array<{ id: string; symbol: string; name: string; valueCad: number; pct: number }>
    >();
    if (!data) return map;

    const totalCad = data.totalPortfolioCad > 0 ? data.totalPortfolioCad : 0;
    const rate = data.fxRate > 0 ? data.fxRate : 1.385;

    const pushItem = (
      key: string,
      item: { id: string; symbol: string; name: string; valueCad: number },
    ) => {
      const pct = totalCad > 0 ? (item.valueCad / totalCad) * 100 : 0;
      const list = map.get(key);
      if (list) {
        list.push({ ...item, pct });
      } else {
        map.set(key, [{ ...item, pct }]);
      }
    };

    for (const h of data.holdings) {
      const valCad = Math.max(0, h.marketValueCad);
      if (valCad <= 0) continue;

      let key: string;
      switch (allocationAngle) {
        case 'account':
          key = h.accountSubtype;
          break;
        case 'currency':
          key = h.currency;
          break;
        case 'asset':
          key = getDetailedAssetSlice(h).key;
          break;
        case 'sector':
          key = h.sector.trim() || 'Other';
          break;
        case 'holdings':
          key = h.symbol.trim().toUpperCase() || h.name.trim().toUpperCase() || h.id;
          break;
      }

      pushItem(key, {
        id: h.id,
        symbol: h.symbol,
        name: h.name,
        valueCad: valCad,
      });
    }

    for (const acct of data.investmentAccounts) {
      if (acct.isHidden || acct.balance <= 0) continue;
      const cashCad = acct.currency === 'USD' ? acct.balance * rate : acct.balance;
      if (cashCad <= 0) continue;

      let key: string;
      switch (allocationAngle) {
        case 'account':
          key = acct.subtype;
          break;
        case 'currency':
          key = acct.currency;
          break;
        case 'asset':
          key = 'cash_equiv';
          break;
        case 'sector':
          key = 'Cash';
          break;
        case 'holdings':
          key = '__cash__';
          break;
      }

      pushItem(key, {
        id: `cash-${acct.id}`,
        symbol: 'Cash',
        name: acct.name,
        valueCad: cashCad,
      });
    }

    for (const list of map.values()) {
      list.sort((a, b) => b.valueCad - a.valueCad);
    }

    return map;
  }, [data, allocationAngle]);

  const selectedSliceItemsCount = selectedAllocationSlice
    ? (allocationItemsByKey.get(selectedAllocationSlice.key)?.length ?? 0)
    : 0;

  const toggleHoldingsSort = (key: HoldingsSortKey) => {
    setHoldingsSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'symbol' ? 'asc' : 'desc' },
    );
  };

  const renderSortIcon = (key: HoldingsSortKey) => {
    if (holdingsSort.key !== key) {
      return <ArrowUpDown size={12} className="sort-icon" aria-hidden="true" />;
    }
    return holdingsSort.dir === 'asc' ? (
      <ArrowUp size={12} className="sort-icon is-active" aria-hidden="true" />
    ) : (
      <ArrowDown size={12} className="sort-icon is-active" aria-hidden="true" />
    );
  };

  const toggleHoldingFilter = useCallback(
    (
      kind: 'accountId' | 'accountType' | 'assetClass' | 'sector' | 'currency',
      value: string,
    ) => {
      const clean = value.trim();
      updateUrlParams((next) => {
        if (kind === 'accountId') {
          if (!clean || clean === 'ALL' || next.get('accountId') === clean) next.delete('accountId');
          else next.set('accountId', clean);
        } else {
          const cur = next.get(kind) ?? '';
          if (!clean || cur.toLowerCase() === clean.toLowerCase()) {
            next.delete(kind);
            if (
              (kind === 'accountType' && allocationAngle === 'account') ||
              (kind === 'currency' && allocationAngle === 'currency') ||
              (kind === 'assetClass' && allocationAngle === 'asset') ||
              (kind === 'sector' && allocationAngle === 'sector')
            ) {
              next.delete('slice');
            }
          } else {
            next.set(kind, clean);
          }
        }
      });
    },
    [allocationAngle, updateUrlParams],
  );

  const clearAllHoldingFilters = useCallback(() => {
    updateUrlParams((next) => {
      next.delete('accountId');
      next.delete('accountType');
      next.delete('assetClass');
      next.delete('sector');
      next.delete('currency');
      next.delete('slice');
    });
  }, [updateUrlParams]);

  const handleToggleAllocationSlice = useCallback(
    (sliceKey: string) => {
      const isClosing = expandedSliceKey === sliceKey;
      updateUrlParams((next) => {
        if (isClosing) {
          next.delete('slice');
          if (allocationAngle === 'account') next.delete('accountType');
          else if (allocationAngle === 'currency') next.delete('currency');
          else if (allocationAngle === 'asset') next.delete('assetClass');
          else if (allocationAngle === 'sector') next.delete('sector');
          return;
        }
        next.set('slice', sliceKey);
        if (
          allocationAngle === 'account' ||
          allocationAngle === 'currency' ||
          allocationAngle === 'asset' ||
          allocationAngle === 'sector'
        ) {
          next.delete('accountType');
          next.delete('currency');
          next.delete('assetClass');
          next.delete('sector');
          if (sliceKey !== '__cash__' && !(allocationAngle === 'sector' && sliceKey === 'Cash')) {
            if (allocationAngle === 'account') next.set('accountType', sliceKey);
            else if (allocationAngle === 'currency') next.set('currency', sliceKey);
            else if (allocationAngle === 'asset') next.set('assetClass', sliceKey);
            else if (allocationAngle === 'sector') next.set('sector', sliceKey);
          }
        }
      });
    },
    [expandedSliceKey, allocationAngle, updateUrlParams],
  );

  const clearSelectedAllocationSlice = useCallback(() => {
    updateUrlParams((next) => {
      next.delete('slice');
      if (allocationAngle === 'account') next.delete('accountType');
      else if (allocationAngle === 'currency') next.delete('currency');
      else if (allocationAngle === 'asset') next.delete('assetClass');
      else if (allocationAngle === 'sector') next.delete('sector');
    });
  }, [allocationAngle, updateUrlParams]);

  const applyAllocationFilter = useCallback(
    (angle: AllocationAngle, sliceKey: string, options?: { scroll?: boolean }) => {
      const shouldScroll = options?.scroll ?? true;
      if (sliceKey === '__cash__' || (angle === 'sector' && sliceKey === 'Cash')) {
        updateUrlParams((next) => {
          next.delete('accountId');
          next.delete('accountType');
          next.delete('assetClass');
          next.delete('sector');
          next.delete('currency');
        });
        if (shouldScroll) scrollAndFlash('cash-balances-section');
        return;
      }
      if (angle === 'holdings') {
        const match = data?.holdings.find(
          (h) => (h.symbol.trim().toUpperCase() || h.name.trim().toUpperCase() || h.id) === sliceKey,
        );
        updateUrlParams((next) => {
          next.delete('accountId');
          next.delete('accountType');
          next.delete('assetClass');
          next.delete('sector');
          next.delete('currency');
        });
        if (match) {
          setExpandedHoldingId(match.id);
          if (shouldScroll) {
            const desktopRow = document.getElementById(`holding-row-${match.id}`);
            const targetId =
              desktopRow && desktopRow.offsetParent !== null
                ? `holding-row-${match.id}`
                : `holding-mobile-${match.id}`;
            scrollAndFlash(targetId);
          }
        } else if (shouldScroll) {
          scrollAndFlash('holdings-section');
        }
        return;
      }
      updateUrlParams((next) => {
        next.delete('accountType');
        next.delete('currency');
        next.delete('assetClass');
        next.delete('sector');
        if (angle === 'account') next.set('accountType', sliceKey);
        else if (angle === 'currency') next.set('currency', sliceKey);
        else if (angle === 'asset') next.set('assetClass', sliceKey);
        else if (angle === 'sector') next.set('sector', sliceKey);
      });
      if (shouldScroll) {
        scrollAndFlash('holdings-section');
      }
    },
    [data, scrollAndFlash, updateUrlParams],
  );

  const clearAllocationCrossFilter = useCallback(() => {
    updateUrlParams((next) => {
      next.delete('slice');
      next.delete('accountType');
      next.delete('currency');
      next.delete('assetClass');
      next.delete('sector');
    });
  }, [updateUrlParams]);

  const toggleDonutSliceCrossFilter = useCallback(
    (sliceKey: string) => {
      if (expandedSliceKey === sliceKey) {
        clearAllocationCrossFilter();
        return;
      }
      updateUrlParams((next) => {
        next.set('slice', sliceKey);
        if (sliceKey === '__cash__' || (allocationAngle === 'sector' && sliceKey === 'Cash')) {
          next.delete('accountType');
          next.delete('currency');
          next.delete('assetClass');
          next.delete('sector');
          return;
        }
        if (allocationAngle === 'holdings') {
          next.delete('accountType');
          next.delete('currency');
          next.delete('assetClass');
          next.delete('sector');
          return;
        }
        next.delete('accountType');
        next.delete('currency');
        next.delete('assetClass');
        next.delete('sector');
        if (allocationAngle === 'account') next.set('accountType', sliceKey);
        else if (allocationAngle === 'currency') next.set('currency', sliceKey);
        else if (allocationAngle === 'asset') next.set('assetClass', sliceKey);
        else if (allocationAngle === 'sector') next.set('sector', sliceKey);
      });
      if (allocationAngle === 'holdings') {
        const match = data?.holdings.find(
          (h) => (h.symbol.trim().toUpperCase() || h.name.trim().toUpperCase() || h.id) === sliceKey,
        );
        if (match) setExpandedHoldingId(match.id);
      }
    },
    [allocationAngle, clearAllocationCrossFilter, data, expandedSliceKey, updateUrlParams],
  );

  const filteredHoldings = useMemo(() => {
    if (!data) return [];
    const base = data.holdings.filter((h) => {
      if (effectiveAccountFilter !== 'ALL' && h.accountId !== effectiveAccountFilter) return false;
      if (accountTypeFilter && h.accountSubtype !== accountTypeFilter) return false;
      if (currencyFilter && h.currency !== currencyFilter) return false;
      if (
        assetClassFilter &&
        h.assetClass !== assetClassFilter &&
        getDetailedAssetSlice(h).key !== assetClassFilter
      ) {
        return false;
      }
      if (sectorFilter && (h.sector.trim() || 'Other').toLowerCase() !== sectorFilter.toLowerCase()) {
        return false;
      }
      return true;
    });
    const mult = holdingsSort.dir === 'asc' ? 1 : -1;
    return [...base].sort((a, b) => {
      switch (holdingsSort.key) {
        case 'symbol':
          return a.symbol.localeCompare(b.symbol) * mult;
        case 'quantity':
          return (a.quantity - b.quantity) * mult;
        case 'avgCost':
          return (a.avgCost - b.avgCost) * mult;
        case 'currentPrice':
          return (a.currentPrice - b.currentPrice) * mult;
        case 'dayChangePct':
          return (a.dayChangePct - b.dayChangePct) * mult;
        case 'dayChangeCad':
          return (getHoldingDayChangeCad(a, data.fxRate) - getHoldingDayChangeCad(b, data.fxRate)) * mult;
        case 'marketValueCad':
          return (a.marketValueCad - b.marketValueCad) * mult;
        case 'unrealizedGainCad':
          return (a.unrealizedGainCad - b.unrealizedGainCad) * mult;
        case 'actualWeight':
          return (a.actualWeight - b.actualWeight) * mult;
      }
    });
  }, [
    data,
    effectiveAccountFilter,
    accountTypeFilter,
    currencyFilter,
    assetClassFilter,
    sectorFilter,
    holdingsSort,
  ]);

  const filteredCashAccounts = useMemo(() => {
    if (!data) return [];
    const allowCashForAssetOrSector =
      (!assetClassFilter || assetClassFilter === 'cash_equiv') &&
      (!sectorFilter || sectorFilter.toLowerCase() === 'cash');
    if (!allowCashForAssetOrSector) return [];
    return data.investmentAccounts.filter((a) => {
      if (effectiveAccountFilter !== 'ALL' && a.id !== effectiveAccountFilter) return false;
      if (accountTypeFilter && a.subtype !== accountTypeFilter) return false;
      if (currencyFilter && a.currency !== currencyFilter) return false;
      return true;
    });
  }, [data, effectiveAccountFilter, accountTypeFilter, currencyFilter, assetClassFilter, sectorFilter]);

  const hasActiveHoldingFilters = Boolean(
    effectiveAccountFilter !== 'ALL' ||
      accountTypeFilter ||
      assetClassFilter ||
      sectorFilter ||
      currencyFilter,
  );

  const scopedCashCad = useMemo(() => {
    if (!data) return 0;
    if (effectiveRebalanceAccountId === 'ALL') return data.totalCashCad;
    const acct = data.investmentAccounts.find((a) => a.id === effectiveRebalanceAccountId);
    return acct ? Math.max(0, acct.cashBalanceCad) : 0;
  }, [data, effectiveRebalanceAccountId]);

  const rebalanceRoomWarning = useMemo(() => {
    if (!data || effectiveRebalanceAccountId === 'ALL' || parsedContributionCad <= 0) return null;
    const acct = data.investmentAccounts.find((a) => a.id === effectiveRebalanceAccountId);
    if (!acct || (acct.subtype !== 'tfsa' && acct.subtype !== 'rrsp' && acct.subtype !== 'fhsa')) {
      return null;
    }
    const bucket = contributionRoom?.buckets.find((b) => b.accountType === acct.subtype);
    if (!bucket) return null;
    const remaining = Math.max(0, bucket.remainingRoom);
    if (parsedContributionCad > remaining + 0.01) {
      return {
        accountType: bucket.accountType,
        label: bucket.label,
        remainingRoom: bucket.remainingRoom,
        excessCad: parsedContributionCad - remaining,
      };
    }
    return null;
  }, [data, effectiveRebalanceAccountId, parsedContributionCad, contributionRoom]);

  const jumpToLowerTab = useCallback(
    (
      tab: LowerTab,
      opts?: {
        activityType?: ActivityTypeFilter;
        activitySearch?: string;
        activityAccountId?: string;
        activityMonth?: string;
        scrollTargetId?: string;
      },
    ) => {
      skipNextTabScrollRef.current = true;
      if (opts?.activitySearch !== undefined) {
        lastSyncedActivitySearchRef.current = opts.activitySearch;
        setActivitySearch(opts.activitySearch);
      }
      updateUrlParams((next) => {
        if (tab === 'dividends') next.delete('tab');
        else next.set('tab', tab);
        if (tab === 'activity' && opts) {
          if (opts.activityType && opts.activityType !== 'all') {
            next.set('activityType', opts.activityType);
          } else if (opts.activityType === 'all') {
            next.delete('activityType');
          }
          if (opts.activitySearch !== undefined) {
            if (opts.activitySearch.trim()) next.set('activitySearch', opts.activitySearch);
            else next.delete('activitySearch');
          }
          if (opts.activityAccountId && opts.activityAccountId !== 'ALL') {
            next.set('activityAccountId', opts.activityAccountId);
          } else if (opts.activityAccountId === 'ALL') {
            next.delete('activityAccountId');
          }
          if (opts.activityMonth) {
            next.set('activityMonth', opts.activityMonth);
          } else if (opts.activityMonth === '') {
            next.delete('activityMonth');
          }
        }
      });
      scrollAndFlash(opts?.scrollTargetId ?? 'lower-section');
    },
    [scrollAndFlash, updateUrlParams],
  );

  const jumpToActivity = useCallback(
    (opts: {
      type?: ActivityTypeFilter;
      search?: string;
      accountId?: string;
      month?: string;
    }) => {
      jumpToLowerTab('activity', {
        activityType: opts.type ?? 'all',
        activitySearch: opts.search ?? '',
        activityAccountId: opts.accountId ?? 'ALL',
        activityMonth: opts.month ?? '',
      });
    },
    [jumpToLowerTab],
  );

  const jumpToRebalance = useCallback(
    (accountId: string, symbol?: string, contributionCad?: number) => {
      setServerRebalancePlan(null);
      if (contributionCad !== undefined) {
        const val = String(Math.max(0, Math.round(contributionCad)));
        lastSyncedContribRef.current = val;
        setContributionInput(val);
      }
      updateUrlParams((next) => {
        if (!accountId || accountId === 'ALL') next.delete('rebalanceAccountId');
        else next.set('rebalanceAccountId', accountId);
        if (contributionCad !== undefined) {
          next.set('rebalanceContribution', String(Math.max(0, Math.round(contributionCad))));
        }
      });
      const rowId = symbol ? `rebalance-row-${symbol.trim().toUpperCase()}` : 'rebalance-section';
      window.requestAnimationFrame(() => {
        if (document.getElementById(rowId)) scrollAndFlash(rowId);
        else scrollAndFlash('rebalance-section');
      });
    },
    [scrollAndFlash, updateUrlParams],
  );

  // Consume ?action=add prefill once data load settles
  const handledAddActionRef = useRef(false);
  useEffect(() => {
    if (urlAction !== 'add') {
      handledAddActionRef.current = false;
      return;
    }
    if (loading || handledAddActionRef.current) return;
    handledAddActionRef.current = true;

    const accounts = data?.investmentAccounts ?? [];
    const sym = (searchParams.get('symbol') || '').trim().toUpperCase();
    const rawName = (searchParams.get('name') || '').trim();
    const rawCur = (searchParams.get('currency') || '').trim().toUpperCase();
    const requestedAcctId = searchParams.get('accountId') || '';
    const requestedAcct = accounts.find((a) => a.id === requestedAcctId);
    const currencyAcct =
      rawCur === 'USD' || rawCur === 'CAD'
        ? accounts.find((a) => a.currency === rawCur)
        : undefined;
    const chosenAcct = requestedAcct ?? currencyAcct ?? accounts[0];
    const resolvedCur: Currency =
      rawCur === 'USD' || rawCur === 'CAD'
        ? rawCur
        : chosenAcct?.currency ?? 'CAD';
    const rawPrice = Number(searchParams.get('price'));
    const rawSector = (searchParams.get('sector') || '').trim();
    const inferred = sym ? inferSymbolMeta(sym, resolvedCur) : null;

    setEditingHolding(null);
    setFormError(null);
    setHoldingForm({
      ...DEFAULT_HOLDING_FORM,
      accountId: chosenAcct?.id ?? '',
      createNewAccount: accounts.length === 0,
      currency: resolvedCur,
      symbol: sym,
      name: rawName,
      avgCost: Number.isFinite(rawPrice) && rawPrice > 0 ? String(rawPrice) : '',
      sector: rawSector || DEFAULT_HOLDING_FORM.sector,
      geography: inferred?.geography ?? DEFAULT_HOLDING_FORM.geography,
      assetClass: inferred?.assetClass ?? DEFAULT_HOLDING_FORM.assetClass,
    });
    setHoldingModalOpen(true);

    updateUrlParams((next) => {
      next.delete('action');
      next.delete('name');
      next.delete('price');
      next.delete('sector');
    });
  }, [urlAction, loading, data, searchParams, updateUrlParams]);

  // Deep-link section / symbol / tab scroll & highlight
  const lastDeepLinkKeyRef = useRef<string>('');
  useEffect(() => {
    if (!data) return;
    const key = `${urlSection ?? ''}|${urlSymbol}|${urlTabRaw ?? ''}|${accountTypeFilter}|${effectiveAccountFilter}`;
    if (!urlSection && !urlSymbol && !urlTabRaw) {
      lastDeepLinkKeyRef.current = '';
      return;
    }
    if (skipNextTabScrollRef.current) {
      skipNextTabScrollRef.current = false;
      lastDeepLinkKeyRef.current = key;
      return;
    }
    if (lastDeepLinkKeyRef.current === key) return;

    if (urlSection === 'rebalance') {
      lastDeepLinkKeyRef.current = key;
      const targetId =
        urlSymbol && document.getElementById(`rebalance-row-${urlSymbol}`)
          ? `rebalance-row-${urlSymbol}`
          : 'rebalance-section';
      scrollAndFlash(targetId);
      return;
    }

    if (urlSection) {
      const sectionMap: Record<string, string> = {
        performance: 'performance-section',
        allocation: 'allocation-section',
        holdings: 'holdings-section',
        rebalance: 'rebalance-section',
        lower: 'lower-section',
        tax: 'canadian-tax-card',
      };
      const targetId = sectionMap[urlSection];
      if (targetId) {
        lastDeepLinkKeyRef.current = key;
        scrollAndFlash(targetId);
        return;
      }
    }

    if (urlSymbol) {
      const match =
        (effectiveAccountFilter !== 'ALL'
          ? data.holdings.find(
              (h) =>
                h.symbol.trim().toUpperCase() === urlSymbol && h.accountId === effectiveAccountFilter,
            )
          : undefined) ??
        filteredHoldings.find((h) => h.symbol.trim().toUpperCase() === urlSymbol) ??
        data.holdings.find((h) => h.symbol.trim().toUpperCase() === urlSymbol);
      lastDeepLinkKeyRef.current = key;
      if (match) {
        setExpandedHoldingId(match.id);
        window.setTimeout(() => {
          const desktopRow = document.getElementById(`holding-row-${match.id}`);
          const targetId =
            desktopRow && desktopRow.offsetParent !== null
              ? `holding-row-${match.id}`
              : `holding-mobile-${match.id}`;
          scrollAndFlash(targetId);
        }, 60);
      } else {
        scrollAndFlash('holdings-section');
      }
      return;
    }

    if (urlTabRaw) {
      lastDeepLinkKeyRef.current = key;
      if (
        urlTabRaw === 'contribution' &&
        accountTypeFilter &&
        document.getElementById(`contribution-room-card-${accountTypeFilter}`)
      ) {
        scrollAndFlash(`contribution-room-card-${accountTypeFilter}`);
      } else {
        scrollAndFlash('lower-section');
      }
    }
  }, [
    data,
    urlSection,
    urlSymbol,
    urlTabRaw,
    accountTypeFilter,
    effectiveAccountFilter,
    filteredHoldings,
    scrollAndFlash,
  ]);

  const performanceStats = useMemo(() => {
    if (!data || data.performanceSeries.length === 0) {
      return null;
    }
    const first = data.performanceSeries[0];
    const last = data.performanceSeries[data.performanceSeries.length - 1];
    return {
      latestValueCad: last.portfolioValueCad,
      latestContribCad: last.contributionsCad,
      marketGainCad: last.portfolioValueCad - last.contributionsCad,
      portfolioReturnPct: last.portfolioReturnPct,
      sp500ReturnPct: last.sp500ReturnPct,
      tsxReturnPct: last.tsxReturnPct,
      startDate: first.date,
      endDate: last.date,
    };
  }, [data]);

  const perfChartWrapRef = useRef<HTMLDivElement | null>(null);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 40, y: 40 });
  const brushDragRef = useRef(false);
  const [touchTooltipHidden, setTouchTooltipHidden] = useState(false);
  const clearChartHover = useCallback(() => {
    const root = perfChartWrapRef.current;
    if (!root) return;
    const targets = root.querySelectorAll('.recharts-wrapper, .recharts-surface');
    for (const el of targets) {
      el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
    }
  }, []);
  const [dragState, setDragState] = useState<{
    active: boolean;
    startDate: string;
    endDate: string;
    mouseX: number;
    mouseY: number;
  } | null>(null);
  const [dragCommittedRange, setDragCommittedRange] = useState<{
    from: string;
    to: string;
  } | null>(null);

  const commitDragSelection = useCallback((cur: { active: boolean; startDate: string; endDate: string } | null) => {
    if (cur?.active && cur.startDate && cur.endDate && cur.startDate !== cur.endDate) {
      const [from, to] =
        cur.startDate <= cur.endDate ? [cur.startDate, cur.endDate] : [cur.endDate, cur.startDate];
      setDragCommittedRange({ from, to });
    }
    setDragState(null);
  }, []);

  useEffect(() => {
    if (!dragState?.active) return;
    const handleWindowMouseUp = () => {
      commitDragSelection(dragState);
    };
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [dragState, commitDragSelection]);

  const dragSummary = useMemo(() => {
    if (!dragState?.active || !data || data.performanceSeries.length === 0) {
      return null;
    }
    const [fromIso, toIso] =
      dragState.startDate <= dragState.endDate
        ? [dragState.startDate, dragState.endDate]
        : [dragState.endDate, dragState.startDate];

    const fromPt = data.performanceSeries.find((p) => p.date === fromIso);
    const toPt = data.performanceSeries.find((p) => p.date === toIso);
    if (!fromPt || !toPt) return null;

    // Human-readable time gap
    const [fy, fm, fd] = fromIso.split('-').map(Number);
    const [ty, tm, td] = toIso.split('-').map(Number);
    const fromUtc = Date.UTC(fy, fm - 1, fd);
    const toUtc = Date.UTC(ty, tm - 1, td);
    const totalDays = Math.max(0, Math.round((toUtc - fromUtc) / 86400000));

    let timeGapLabel = 'Same day';
    if (totalDays === 1) {
      timeGapLabel = '1 day';
    } else if (totalDays < 14) {
      timeGapLabel = `${totalDays} days`;
    } else if (totalDays < 60) {
      const weeks = Math.floor(totalDays / 7);
      const remDays = totalDays % 7;
      timeGapLabel =
        remDays > 0
          ? `${weeks} week${weeks === 1 ? '' : 's'}, ${remDays} day${remDays === 1 ? '' : 's'}`
          : `${weeks} week${weeks === 1 ? '' : 's'}`;
    } else if (totalDays < 365) {
      const months = Math.floor(totalDays / 30.4375);
      const remDays = Math.round(totalDays - months * 30.4375);
      timeGapLabel =
        remDays > 0
          ? `${months} month${months === 1 ? '' : 's'}, ${remDays} day${remDays === 1 ? '' : 's'}`
          : `${months} month${months === 1 ? '' : 's'}`;
    } else {
      const years = Math.floor(totalDays / 365.25);
      const remMonths = Math.round((totalDays - years * 365.25) / 30.4375);
      timeGapLabel =
        remMonths > 0
          ? `${years} year${years === 1 ? '' : 's'}, ${remMonths} month${remMonths === 1 ? '' : 's'}`
          : `${years} year${years === 1 ? '' : 's'}`;
    }

    const startVal = fromPt.portfolioValueCad;
    const endVal = toPt.portfolioValueCad;
    const diffVal = endVal - startVal;
    const diffPct = startVal > 0 ? (diffVal / startVal) * 100 : 0;

    const startRet = fromPt.portfolioReturnPct;
    const endRet = toPt.portfolioReturnPct;
    const diffRet = endRet - startRet;

    return {
      fromIso,
      toIso,
      timeGapLabel,
      startVal,
      endVal,
      diffVal,
      diffPct,
      startRet,
      endRet,
      diffRet,
    };
  }, [dragState, data]);

  const computeNiceYAxis = (
    values: number[],
    clampZero: boolean,
  ): { domain: [number, number]; ticks: number[] } => {
    const finite = values.filter((v) => Number.isFinite(v));
    if (finite.length === 0) {
      return { domain: [0, 100], ticks: [0, 25, 50, 75, 100] };
    }
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const rawSpan = max - min;
    const pad = rawSpan > 0 ? rawSpan * 0.15 : Math.max(Math.abs(max) * 0.1, 10);
    const paddedMin = clampZero && min >= 0 ? Math.max(0, min - pad) : min - pad;
    const paddedMax = max + pad;
    const targetSpan = Math.max(paddedMax - paddedMin, 1e-4);
    const rawStep = targetSpan / 4;
    const mag = 10 ** Math.floor(Math.log10(rawStep));
    const norm = rawStep / mag;
    const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    const step = niceNorm * mag;
    const niceMin = Math.floor(paddedMin / step) * step;
    const niceMax = Math.ceil(paddedMax / step) * step;

    const ticks: number[] = [];
    for (let v = niceMin; v <= niceMax + step * 0.001; v += step) {
      ticks.push(Math.round(v * 1_000_000) / 1_000_000);
    }
    return { domain: [niceMin, niceMax], ticks };
  };

  const valueYAxis = useMemo(() => {
    if (!data || data.performanceSeries.length === 0) {
      return computeNiceYAxis([], true);
    }
    const vals: number[] = [];
    for (const pt of data.performanceSeries) {
      vals.push(pt.portfolioValueCad, pt.contributionsCad);
    }
    return computeNiceYAxis(vals, true);
  }, [data]);

  const returnYAxis = useMemo(() => {
    if (!data || data.performanceSeries.length === 0) {
      return computeNiceYAxis([-5, 5], false);
    }
    const vals: number[] = [0];
    for (const pt of data.performanceSeries) {
      vals.push(pt.portfolioReturnPct);
      if (showSp500 && pt.sp500ReturnPct !== null) vals.push(pt.sp500ReturnPct);
      if (showTsx && pt.tsxReturnPct !== null) vals.push(pt.tsxReturnPct);
    }
    return computeNiceYAxis(vals, false);
  }, [data, showSp500, showTsx]);

  const handleRefreshQuotes = async () => {
    setRefreshingQuotes(true);
    try {
      const resp = await api.investments.refreshQuotes();
      await loadOverview(range, false);
      await refreshAll();
      if (resp.updatedDividendsCount && resp.updatedDividendsCount > 0) {
        notify(
          `Quotes refreshed · synced trailing dividends for ${resp.updatedDividendsCount} ${
            resp.updatedDividendsCount === 1 ? 'holding' : 'holdings'
          }`,
          'success',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to refresh market quotes', 'error');
    } finally {
      setRefreshingQuotes(false);
    }
  };

  // Automatically refresh stale quotes (> 2 min old) on load, every 5 min while visible,
  // or every 60s when Live 60s mode is enabled.
  const autoRefreshInFlightRef = useRef(false);
  const lastAutoRefreshAtRef = useRef(0);
  const autoRefreshQuotesQuietly = useCallback(
    async (minIntervalMs = 2 * 60 * 1000) => {
      if (demoGuest || autoRefreshInFlightRef.current) return;
      const now = Date.now();
      if (now - lastAutoRefreshAtRef.current < minIntervalMs) return;
      autoRefreshInFlightRef.current = true;
      lastAutoRefreshAtRef.current = now;
      setRefreshingQuotes(true);
      try {
        await api.investments.refreshQuotes();
        await loadOverview(range, false);
        setNowTickMs(Date.now());
      } catch {
        // Non-blocking background refresh
      } finally {
        autoRefreshInFlightRef.current = false;
        setRefreshingQuotes(false);
      }
    },
    [demoGuest, loadOverview, range],
  );

  const toggleLiveFeed = useCallback(() => {
    setLiveFeedEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(LIVE_FEED_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage quota errors
      }
      if (next) {
        void autoRefreshQuotesQuietly(0);
      }
      return next;
    });
  }, [autoRefreshQuotesQuietly]);

  const toggleHoldingColumn = useCallback((colId: ToggleableHoldingColumnId) => {
    setVisibleHoldingColumns((prev) => {
      const next = { ...prev, [colId]: !prev[colId] };
      try {
        window.localStorage.setItem(HOLDING_COLUMNS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }, []);

  const resetHoldingColumns = useCallback(() => {
    const next = { ...DEFAULT_VISIBLE_HOLDING_COLUMNS };
    setVisibleHoldingColumns(next);
    try {
      window.localStorage.setItem(HOLDING_COLUMNS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  useEffect(() => {
    if (!columnMenuOpen) return undefined;
    const handlePointerDown = (e: MouseEvent) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(e.target as Node)) {
        setColumnMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColumnMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [columnMenuOpen]);

  useEffect(() => {
    if (demoGuest || isHouseholdView) return undefined;
    let cancelled = false;
    api.connections
      .list()
      .then((res) => {
        if (cancelled) return;
        const brokerageSyncs = res.connections
          .filter((c) => c.provider === 'snaptrade' && c.lastSyncAt)
          .map((c) => c.lastSyncAt as string);
        const fallbackSyncs = res.connections
          .filter((c) => c.lastSyncAt)
          .map((c) => c.lastSyncAt as string);
        const candidates = brokerageSyncs.length > 0 ? brokerageSyncs : fallbackSyncs;
        if (candidates.length === 0) {
          setLastBrokerSyncAt(null);
          return;
        }
        candidates.sort((a, b) => Date.parse(b) - Date.parse(a));
        setLastBrokerSyncAt(candidates[0] ?? null);
      })
      .catch(() => {
        // Non-blocking metadata lookup
      });
    return () => {
      cancelled = true;
    };
  }, [demoGuest, isHouseholdView]);

  const lastQuoteAt = useMemo(() => {
    if (!data || data.quotes.length === 0) return null;
    let latestMs = -1;
    let latestIso: string | null = null;
    for (const q of data.quotes) {
      if (!q.fetchedAt) continue;
      const ts = Date.parse(q.fetchedAt);
      if (Number.isFinite(ts) && ts > latestMs) {
        latestMs = ts;
        latestIso = q.fetchedAt;
      }
    }
    return latestIso;
  }, [data]);

  const visibleColumnCount = useMemo(() => {
    let count = 2; // Symbol + Actions are always visible
    for (const col of HOLDINGS_COLUMNS) {
      if (visibleHoldingColumns[col.id]) count += 1;
    }
    return count;
  }, [visibleHoldingColumns]);

  const leadingTotalColSpan = useMemo(() => {
    let count = 1; // Symbol
    if (visibleHoldingColumns.security) count += 1;
    if (visibleHoldingColumns.shares) count += 1;
    if (visibleHoldingColumns.avgCost) count += 1;
    if (visibleHoldingColumns.livePrice) count += 1;
    return count;
  }, [visibleHoldingColumns]);

  const hasHiddenHoldingColumns = useMemo(
    () => HOLDINGS_COLUMNS.some((col) => !visibleHoldingColumns[col.id]),
    [visibleHoldingColumns],
  );

  useEffect(() => {
    if (demoGuest || !data || data.holdings.length === 0) return;
    const staleThresholdMs = 2 * 60 * 1000;
    const now = Date.now();
    const hasStaleQuote =
      data.quotes.length === 0 ||
      data.quotes.some((q) => {
        if (!q.fetchedAt) return true;
        const ts = Date.parse(q.fetchedAt);
        return !Number.isFinite(ts) || now - ts > staleThresholdMs;
      });
    if (hasStaleQuote) {
      void autoRefreshQuotesQuietly();
    }
  }, [autoRefreshQuotesQuietly, data, demoGuest]);

  useEffect(() => {
    if (demoGuest) return undefined;
    const refreshPeriodMs = liveFeedEnabled ? 60 * 1000 : 5 * 60 * 1000;
    const minIntervalMs = liveFeedEnabled ? 55 * 1000 : 2 * 60 * 1000;
    const intervalId = window.setInterval(() => {
      setNowTickMs(Date.now());
      if (document.visibilityState === 'visible') {
        void autoRefreshQuotesQuietly(minIntervalMs);
      }
    }, refreshPeriodMs);
    const tickId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNowTickMs(Date.now());
      }
    }, liveFeedEnabled ? 15 * 1000 : 60 * 1000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowTickMs(Date.now());
        void autoRefreshQuotesQuietly(minIntervalMs);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.clearInterval(tickId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [autoRefreshQuotesQuietly, demoGuest, liveFeedEnabled]);

  const openAddHoldingModal = (acctOverride?: { id: string; currency: Currency }) => {
    const accounts = data?.investmentAccounts ?? [];
    const chosenAcct = acctOverride ?? accounts[0];
    setEditingHolding(null);
    setFormError(null);
    setHoldingForm({
      ...DEFAULT_HOLDING_FORM,
      accountId: chosenAcct?.id ?? '',
      createNewAccount: accounts.length === 0,
      currency: chosenAcct?.currency ?? 'CAD',
    });
    setHoldingModalOpen(true);
  };

  const openEditHoldingModal = (holding: EnrichedHolding) => {
    setEditingHolding(holding);
    setFormError(null);
    setHoldingForm({
      accountId: holding.accountId,
      createNewAccount: false,
      newAccountName: '',
      newAccountSubtype: holding.accountSubtype,
      newAccountCurrency: holding.currency,
      symbol: holding.symbol,
      name: holding.name,
      quantity: String(holding.quantity),
      avgCost: String(holding.avgCost),
      currency: holding.currency,
      assetClass: holding.assetClass,
      sector: holding.sector,
      geography: holding.geography,
      targetWeight: String(holding.targetWeight),
      annualDividendPerShare: String(holding.annualDividendPerShare),
    });
    setHoldingModalOpen(true);
  };

  const handleSaveHolding = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const symbol = holdingForm.symbol.trim().toUpperCase();
    const name = holdingForm.name.trim();
    const quantity = Number(holdingForm.quantity);
    const avgCost = Number(holdingForm.avgCost);
    const targetWeight = Number(holdingForm.targetWeight || '0');
    const annualDividendPerShare = Number(holdingForm.annualDividendPerShare || '0');

    if (!symbol) {
      setFormError('Ticker symbol is required.');
      return;
    }
    if (!name) {
      setFormError('Security name is required.');
      return;
    }
    if (!Number.isFinite(quantity) || quantity < 0) {
      setFormError('Shares quantity must be a valid non-negative number.');
      return;
    }
    if (!Number.isFinite(avgCost) || avgCost < 0) {
      setFormError('Average cost must be a valid non-negative number.');
      return;
    }
    if (!Number.isFinite(targetWeight) || targetWeight < 0 || targetWeight > 100) {
      setFormError('Target weight must be between 0% and 100%.');
      return;
    }
    if (!Number.isFinite(annualDividendPerShare) || annualDividendPerShare < 0) {
      setFormError('Annual dividend per share must be non-negative.');
      return;
    }

    setSavingHolding(true);
    try {
      let targetAccountId = holdingForm.accountId;
      let createdNewAcct = false;

      if (!editingHolding && holdingForm.createNewAccount) {
        const acctName = holdingForm.newAccountName.trim() || `NBDB ${getSubtypeLabel(holdingForm.newAccountSubtype)}`;
        const createdAcct = await api.accounts.create({
          institution: 'National Bank Direct Brokerage',
          name: acctName,
          accountClass: 'investment',
          subtype: holdingForm.newAccountSubtype,
          currency: holdingForm.currency,
          balance: 0,
        });
        targetAccountId = createdAcct.account.id;
        createdNewAcct = true;
      }

      if (!targetAccountId) {
        setFormError('Select or create an investment account first.');
        setSavingHolding(false);
        return;
      }

      const payload: CreateHoldingRequest = {
        accountId: targetAccountId,
        symbol,
        name,
        quantity,
        avgCost,
        currency: holdingForm.currency,
        assetClass: holdingForm.assetClass,
        sector: holdingForm.sector.trim() || 'Other',
        geography: holdingForm.geography,
        targetWeight,
        annualDividendPerShare,
      };

      if (editingHolding) {
        await api.investments.updateHolding(editingHolding.id, payload);
        notify(`Updated ${symbol}`, 'success');
      } else {
        await api.investments.createHolding(payload);
        notify(`Added ${symbol} to portfolio`, 'success');
      }

      setHoldingModalOpen(false);
      await loadOverview(range, false);
      if (createdNewAcct) {
        await refreshAll({ sync: false });
      } else {
        bumpRefresh();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save holding');
    } finally {
      setSavingHolding(false);
    }
  };

  const handleConfirmDeleteHolding = async () => {
    if (!deleteTarget) return;
    setDeletingHolding(true);
    try {
      await api.investments.deleteHolding(deleteTarget.id);
      notify(`Removed ${deleteTarget.symbol}`, 'info');
      setDeleteTarget(null);
      await loadOverview(range, false);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete holding', 'error');
    } finally {
      setDeletingHolding(false);
    }
  };

  const handleSaveTargetWeights = async () => {
    if (!data) return;
    if (!isTargetSumValid) {
      notify('Target weights must sum to 100% before saving.', 'warning');
      return;
    }

    setSavingWeights(true);
    try {
      const weightsPayload: Array<{ holdingId?: string; symbol?: string; targetWeight: number }> =
        [];

      for (const entry of symbolHoldingSummary) {
        const target = Math.round((parsedTargetWeights[entry.symbol] ?? 0) * 100) / 100;
        if (entry.holdings.length === 1) {
          weightsPayload.push({
            holdingId: entry.holdings[0].id,
            targetWeight: target,
          });
        } else {
          const totalVal = entry.holdings.reduce((s, h) => s + h.marketValueCad, 0);
          let assigned = 0;
          entry.holdings.forEach((h, idx) => {
            if (idx === entry.holdings.length - 1) {
              weightsPayload.push({
                holdingId: h.id,
                targetWeight: Math.max(0, Math.round((target - assigned) * 100) / 100),
              });
            } else {
              const share =
                totalVal > 0
                  ? (h.marketValueCad / totalVal) * target
                  : target / entry.holdings.length;
              const roundedShare = Math.round(share * 100) / 100;
              assigned += roundedShare;
              weightsPayload.push({
                holdingId: h.id,
                targetWeight: roundedShare,
              });
            }
          });
        }
      }

      await api.investments.updateTargetWeights({ weights: weightsPayload });
      notify('Saved portfolio target weights', 'success');
      setWeightsDirty(false);
      await loadOverview(range, false);
      bumpRefresh();
      try {
        const calc = await api.investments.calculateRebalance({
          contributionCad: parsedContributionCad,
          allowSells: rebalanceMode === 'full',
          accountId: effectiveRebalanceAccountId === 'ALL' ? null : effectiveRebalanceAccountId,
        });
        setServerRebalancePlan(calc);
      } catch (calcErr) {
        notify(
          calcErr instanceof Error
            ? `Target weights saved, but rebalance calculation failed: ${calcErr.message}`
            : 'Target weights saved, but rebalance calculation failed',
          'warning',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save target weights', 'error');
    } finally {
      setSavingWeights(false);
    }
  };

  const handleNormalizeTargetWeights = () => {
    if (targetWeightSum <= 0 || symbolHoldingSummary.length === 0) return;
    const normalized: Record<string, string> = {};
    let running = 0;
    symbolHoldingSummary.forEach((entry, idx) => {
      if (idx === symbolHoldingSummary.length - 1) {
        normalized[entry.symbol] = String(Math.max(0, Math.round((100 - running) * 10) / 10));
      } else {
        const scaled = Math.round(((parsedTargetWeights[entry.symbol] ?? 0) / targetWeightSum) * 1000) / 10;
        running += scaled;
        normalized[entry.symbol] = String(scaled);
      }
    });
    setDraftTargetWeights(normalized);
    setWeightsDirty(true);
    setServerRebalancePlan(null);
  };

  const handleApplyTargetPreset = (preset: 'equal' | 'current' | 'clear') => {
    if (symbolHoldingSummary.length === 0) return;
    const next: Record<string, string> = {};
    if (preset === 'clear') {
      for (const entry of symbolHoldingSummary) {
        next[entry.symbol] = '0';
      }
    } else if (preset === 'equal') {
      const n = symbolHoldingSummary.length;
      const base = Math.floor((100 / n) * 10) / 10;
      let running = 0;
      symbolHoldingSummary.forEach((entry, idx) => {
        if (idx === n - 1) {
          next[entry.symbol] = String(Math.max(0, Math.round((100 - running) * 10) / 10));
        } else {
          next[entry.symbol] = String(base);
          running += base;
        }
      });
    } else {
      const totalVal = symbolHoldingSummary.reduce((sum, e) => sum + e.currentValueCad, 0);
      let running = 0;
      symbolHoldingSummary.forEach((entry, idx) => {
        if (idx === symbolHoldingSummary.length - 1) {
          next[entry.symbol] = String(Math.max(0, Math.round((100 - running) * 10) / 10));
        } else {
          const pct = totalVal > 0 ? Math.round((entry.currentValueCad / totalVal) * 1000) / 10 : 0;
          next[entry.symbol] = String(pct);
          running += pct;
        }
      });
    }
    setDraftTargetWeights(next);
    setWeightsDirty(true);
    setServerRebalancePlan(null);
  };

  const handleInlineTargetSave = async (holdingId: string) => {
    const parsed = Number(inlineTargetValue);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      notify('Target weight must be between 0% and 100%', 'warning');
      return;
    }
    setSavingInlineTarget(true);
    try {
      await api.investments.updateTargetWeights({
        weights: [{ holdingId, targetWeight: Math.round(parsed * 100) / 100 }],
      });
      setInlineTargetId(null);
      await loadOverview(range, false);
      bumpRefresh();
      notify('Updated holding target weight', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update target weight', 'error');
    } finally {
      setSavingInlineTarget(false);
    }
  };

  const visibleRoomTypes = useMemo<RegisteredAccountType[]>(() => {
    const base: RegisteredAccountType[] = ['tfsa', 'rrsp', 'fhsa'];
    return base.filter((t) => fhsaEligible || t !== 'fhsa');
  }, [fhsaEligible]);

  const handleSaveContributionRoom = async () => {
    setSavingContributionRoom(true);
    try {
      const buckets = visibleRoomTypes.map((accountType) => {
        const draft = contributionDraft[accountType];
        return {
          accountType,
          annualLimit: Math.max(0, Number(draft.annualLimit) || 0),
          carryForwardRoom: Math.max(0, Number(draft.carryForwardRoom) || 0),
          ytdMode: draft.ytdMode,
          ...(draft.ytdMode === 'manual'
            ? { ytdContributions: Math.max(0, Number(draft.ytdContributions) || 0) }
            : {}),
        };
      });
      const saved = await api.investments.saveContributionRoom({
        taxYear: contributionRoom?.taxYear,
        buckets,
      });
      setContributionRoom(saved);
      setContributionDraft((prev) => {
        const next = { ...prev };
        for (const b of saved.buckets) {
          next[b.accountType] = {
            annualLimit: String(b.annualLimit),
            carryForwardRoom: String(b.carryForwardRoom),
            ytdContributions: String(b.ytdContributed),
            ytdMode: b.ytdMode ?? 'auto',
          };
        }
        return next;
      });
      bumpRefresh();
      notify('Saved registered contribution room', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save contribution room', 'error');
    } finally {
      setSavingContributionRoom(false);
    }
  };

  const handleCalculateTrades = async () => {
    if (!data) return;
    if (weightsDirty) {
      const plan = computeRebalancePlan(
        rebalanceScopedHoldings,
        quotesBySymbol,
        parsedContributionCad,
        rebalanceMode === 'full',
        data.fxRate,
        parsedTargetWeights,
      );
      setServerRebalancePlan(plan);
      notify('Calculated trades with updated target weights (click Save Target Weights to persist)', 'info');
      return;
    }

    setCalculatingTrades(true);
    try {
      const plan = await api.investments.calculateRebalance({
        contributionCad: parsedContributionCad,
        allowSells: rebalanceMode === 'full',
        accountId: effectiveRebalanceAccountId === 'ALL' ? null : effectiveRebalanceAccountId,
      });
      setServerRebalancePlan(plan);
      notify('Rebalance trade plan updated', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to calculate rebalance plan', 'error');
    } finally {
      setCalculatingTrades(false);
    }
  };

  const hasHoldings = Boolean(data && data.holdings.length > 0);
  const hasCashOrAccounts = Boolean(
    data && (data.investmentAccounts.length > 0 || data.totalCashCad > 0),
  );

  return (
    <div className="investments-page">
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              void handleRefreshQuotes();
            }}
            disabled={refreshingQuotes || loading}
          >
            <RefreshCw size={15} className={refreshingQuotes ? 'spin' : undefined} />
            <span>{refreshingQuotes ? 'Refreshing…' : 'Refresh Live Prices'}</span>
          </button>

          {!demoGuest ? (
            <button
              type="button"
              className={`btn btn-secondary btn-sm live-feed-pill${liveFeedEnabled ? ' is-active' : ''}`}
              onClick={toggleLiveFeed}
              aria-pressed={liveFeedEnabled}
              title={
                liveFeedEnabled
                  ? 'Live quote feed ON — refreshes market prices every 60s while visible'
                  : 'Turn on auto-refreshing market prices every 60s while visible'
              }
            >
              <span className={`live-feed-dot${liveFeedEnabled ? ' is-active' : ''}`} aria-hidden="true" />
              <span>Live 60s</span>
            </button>
          ) : null}

          <InstitutionLinkButton
            links={resolveInstitutionLinks(data?.investmentAccounts ?? [], 'brokerage')}
            fallbackLabel="Open Brokerage"
            size="sm"
          />

          {!isHouseholdView ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => openAddHoldingModal()}
            >
              <Plus size={15} />
              <span>Add Holding</span>
            </button>
          ) : (
            <span className="investments-scope-badge">
              <Users size={13} aria-hidden="true" />
              <span>Read-only Household</span>
            </span>
          )}
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Investments</h1>
          </div>
          <p className="page-subtitle">
            {isHouseholdView
              ? `Combined investment totals for ${data?.household?.name ?? currentUser?.householdName ?? 'your household'}. Personal positions stay private.`
              : 'Portfolio holdings, S&P 500 & TSX benchmark performance, dividend yield, and rebalancing.'}
          </p>

          <div className="investments-scope-bar">
            {hasHousehold ? (
              <>
                <SegmentedControl
                  size="sm"
                  ariaLabel="Investment scope"
                  options={SCOPE_OPTIONS}
                  value={scope}
                  onChange={(nextScope) => {
                    updateUrlParams((next) => {
                      if (nextScope === 'personal') {
                        next.delete('scope');
                      } else {
                        next.set('scope', 'household');
                        if (next.get('angle') === 'holdings') {
                          next.delete('angle');
                        }
                        next.delete('slice');
                      }
                    });
                  }}
                />
                {isHouseholdView && (data?.household?.name || currentUser?.householdName) ? (
                  <span className="investments-household-pill">
                    <Users size={13} aria-hidden="true" />
                    <span>{data?.household?.name ?? currentUser?.householdName}</span>
                    {data?.household?.memberCount ? (
                      <span className="investments-household-count">
                        · {data.household.memberCount}{' '}
                        {data.household.memberCount === 1 ? 'member' : 'members'}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </>
            ) : currentUser && !demoGuest ? (
              <Link
                to={buildSettingsHref({ section: 'household' })}
                className="investments-household-hint"
              >
                <Users size={13} aria-hidden="true" />
                <span>Combine with a partner or family in Settings → Shared Household</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      {loading && !data ? (
        <div className="stack-lg">
          <div className="kpi-grid">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="kpi-card">
                <div className="skeleton-block" style={{ height: 14, width: '55%' }} />
                <div className="skeleton-block" style={{ height: 32, width: '75%' }} />
                <div className="skeleton-block" style={{ height: 14, width: '60%' }} />
              </div>
            ))}
          </div>
          <div className="card card-body">
            <div className="skeleton-block investments-skeleton-chart" />
          </div>
        </div>
      ) : error && !data ? (
        <div className="card">
          <EmptyState
            icon={<TrendingUp size={20} />}
            title="Could not load portfolio"
            description={error}
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
                  void loadOverview(range, true, customRange);
                }}
              >
                Retry
              </button>
            }
          />
        </div>
      ) : data && !hasHoldings && !hasCashOrAccounts && (!isHouseholdView || data.totalPortfolioCad <= 0) ? (
        <div className="card">
          <EmptyState
            icon={<TrendingUp size={22} />}
            title={
              isHouseholdView
                ? 'No household investments yet'
                : workspace === 'live'
                  ? 'Your live investment ledger has no holdings yet'
                  : 'No holdings in this workspace'
            }
            description={
              isHouseholdView
                ? 'None of the members in your household have investment holdings or cash recorded yet.'
                : 'Import your National Bank Direct Brokerage (NBDB) 15-column activity CSV, connect SnapTrade for live holdings sync, or enter a position manually.'
            }
            action={
              !isHouseholdView ? (
                <div className="investments-empty-actions">
                  <Link to={buildAccountsHref({ tab: 'import' })} className="btn btn-primary">
                    <Upload size={15} />
                    <span>Import NBDB CSV</span>
                  </Link>
                  <Link to={buildAccountsHref({ tab: 'sync' })} className="btn btn-secondary">
                    <RefreshCw size={15} />
                    <span>Sync SnapTrade</span>
                  </Link>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => openAddHoldingModal()}
                  >
                    <Plus size={15} />
                    <span>Add Manual Holding</span>
                  </button>
                </div>
              ) : undefined
            }
          />
        </div>
      ) : data ? (
        <>
          {/* Portfolio Summary & Top Movers */}
          <PortfolioSummaryCard
            totalValue={data.totalPortfolioCad}
            dayChange={data.dayChangeCad}
            dayChangePct={data.dayChangePct}
            currency="CAD"
            topMoversByDollar={isHouseholdView ? [] : (todaySummary?.topMoversByDollar ?? [])}
            topMoversByPct={isHouseholdView ? [] : (todaySummary?.topMoversByPct ?? [])}
            onSelectSymbol={(symbol) => navigate(buildStocksHref({ symbol, range: '1D' }))}
            onClickTotal={() => scrollAndFlash('holdings-section')}
            onClickDayChange={() => {
              setHoldingsSort({ key: 'dayChangeCad', dir: 'desc' });
              scrollAndFlash('holdings-section');
            }}
          />

          {/* Household Member Breakdown */}
          {isHouseholdView && data.household && data.household.members.length > 0 ? (
            <section
              className="card investments-household-card"
              aria-label="Household member breakdown"
            >
              <div className="investments-household-card-header">
                <div className="investments-household-card-title-row">
                  <Users size={16} aria-hidden="true" />
                  <h2 className="card-title">{data.household.name}</h2>
                  <span className="investments-household-meta">
                    {data.household.memberCount}{' '}
                    {data.household.memberCount === 1 ? 'member' : 'members'}
                  </span>
                </div>
                <span className="investments-household-privacy-note">
                  Aggregated balances only · Individual positions stay private
                </span>
              </div>

              <div className="investments-household-members-grid">
                {data.household.members.map((member) => {
                  const sharePct =
                    data.totalPortfolioCad > 0
                      ? (member.totalPortfolioCad / data.totalPortfolioCad) * 100
                      : 0;
                  const isYou = member.id === currentUser?.id;
                  return (
                    <div
                      key={member.id}
                      className={`investments-member-card${isYou ? ' is-you' : ''}`}
                    >
                      <div className="investments-member-top">
                        <span className="investments-member-name">
                          {member.displayName || member.username}
                          {isYou ? <span className="investments-member-you">You</span> : null}
                        </span>
                        <span className="investments-member-share tabular-nums">
                          {formatPct(sharePct, false, 1)}
                        </span>
                      </div>
                      <div className="investments-member-total tabular-nums">
                        <MoneyText amount={member.totalPortfolioCad} currency="CAD" />
                      </div>
                      <div className="investments-member-bar" aria-hidden="true">
                        <div
                          className="investments-member-bar-fill"
                          style={{ width: `${Math.min(100, Math.max(0, sharePct))}%` }}
                        />
                      </div>
                      <div className="investments-member-breakdown">
                        <span>
                          Market <MoneyText amount={member.totalMarketValueCad} currency="CAD" />
                        </span>
                        <span>
                          Cash <MoneyText amount={member.totalCashCad} currency="CAD" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Performance Chart & Multi-Angle Allocation */}
          <section className="investments-top-grid">
            <div id="performance-section" className="card">
              <div className="card-header chart-card-header">
                <div>
                  <h2 className="card-title title-with-info">
                    <span>Performance &amp; Benchmarks</span>
                    <InfoTooltip
                      ariaLabel="About Performance & Benchmarks chart"
                      title="Performance & Benchmarks"
                      description="Compare your portfolio market value against net cash contributions, or switch to Return % to benchmark against S&P 500, TSX, and 60/40."
                    />
                  </h2>
                  <p className="card-subtitle">
                    {perfMode === 'value'
                      ? 'Total portfolio market value compared with net capital deposited'
                      : 'Time-aligned cumulative return rebased to 0.0% at start of selected range'}
                  </p>
                </div>

                <div className="chart-controls-stack">
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Chart display mode"
                    options={PERF_MODE_OPTIONS}
                    value={perfMode}
                    onChange={(nextMode) => {
                      updateUrlParams((next) => {
                        if (nextMode === 'value') next.delete('perfMode');
                        else next.set('perfMode', nextMode);
                      });
                    }}
                  />
                  <div className="chart-range-row">
                    <SegmentedControl
                      size="sm"
                      className="timeline-pill-scroll"
                      ariaLabel="Performance time range"
                      options={TIME_RANGE_OPTIONS}
                      value={customFrom || customTo ? ('' as TimeRange) : range}
                      onChange={(nextRange) => {
                        setDragCommittedRange(null);
                        updateUrlParams((next) => {
                          if (nextRange === '1Y') next.delete('range');
                          else next.set('range', nextRange);
                          next.delete('from');
                          next.delete('to');
                        });
                      }}
                    />
                    <DateRangePopover
                      variant="primary"
                      fromDate={customFrom}
                      toDate={customTo}
                      ariaLabel="Custom portfolio date range"
                      onChangeRange={(from, to) => {
                        setDragCommittedRange(null);
                        updateUrlParams((next) => {
                          if (from) next.set('from', from);
                          else next.delete('from');
                          if (to) next.set('to', to);
                          else next.delete('to');
                          if (from || to) next.set('range', 'ALL');
                        });
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="card-body">
                {data.performanceSeries.length === 0 ? (
                  <EmptyState
                    compact
                    title="No performance history for this range"
                    description="Historical snapshots accumulate automatically as your portfolio syncs or updates."
                  />
                ) : (
                  <>
                    <div className="chart-subbar">
                      {perfMode === 'benchmark' ? (
                        <div className="benchmark-toggles">
                          <span className="series-chip is-active" style={{ cursor: 'default' }}>
                            <span
                              className="series-swatch"
                              style={{ backgroundColor: 'var(--chart-1)' }}
                            />
                            <span>My Portfolio</span>
                          </span>
                          <label className={`series-chip ${showSp500 ? 'is-active' : ''}`}>
                            <input
                              type="checkbox"
                              checked={showSp500}
                              onChange={(e) => setShowSp500(e.target.checked)}
                            />
                            <span
                              className="series-swatch"
                              style={{ backgroundColor: 'var(--chart-2)' }}
                            />
                            <span>S&amp;P 500 (^GSPC)</span>
                          </label>
                          <label className={`series-chip ${showTsx ? 'is-active' : ''}`}>
                            <input
                              type="checkbox"
                              checked={showTsx}
                              onChange={(e) => setShowTsx(e.target.checked)}
                            />
                            <span
                              className="series-swatch"
                              style={{ backgroundColor: 'var(--chart-3)' }}
                            />
                            <span>S&amp;P/TSX (^GSPTSE)</span>
                          </label>
                        </div>
                      ) : (
                        <div className="benchmark-toggles">
                          <span className="series-chip is-active" style={{ cursor: 'default' }}>
                            <span
                              className="series-swatch"
                              style={{ backgroundColor: 'var(--chart-1)' }}
                            />
                            <span>Portfolio Value</span>
                          </span>
                          <span className="series-chip is-active" style={{ cursor: 'default' }}>
                            <span
                              className="series-swatch"
                              style={{ backgroundColor: 'var(--chart-2)' }}
                            />
                            <span>Net Contributions</span>
                          </span>
                        </div>
                      )}

                      {performanceStats ? (
                        <div className="perf-summary-strip">
                          {perfMode === 'value' ? (
                            <>
                              <button
                                type="button"
                                className="perf-stat perf-stat--interactive"
                                onClick={() => jumpToActivity({ type: 'deposit' })}
                                title="View deposit history in Activity Log"
                              >
                                <span className="perf-stat-label">Deposited:</span>
                                <span className="perf-stat-value">
                                  <MoneyText amount={performanceStats.latestContribCad} currency="CAD" />
                                </span>
                              </button>
                              <button
                                type="button"
                                className="perf-stat perf-stat--interactive"
                                onClick={() => {
                                  setHoldingsSort({ key: 'unrealizedGainCad', dir: 'desc' });
                                  scrollAndFlash('holdings-section');
                                }}
                                title="Sort holdings by unrealized gain"
                              >
                                <span className="perf-stat-label">Market Gain:</span>
                                <span className="perf-stat-value">
                                  <MoneyText
                                    amount={performanceStats.marketGainCad}
                                    currency="CAD"
                                    signed
                                    colorize
                                  />
                                </span>
                              </button>
                            </>
                          ) : (
                            <>
                              <span className="perf-stat">
                                <span className="perf-stat-label">Portfolio:</span>
                                <span
                                  className={`perf-stat-value tabular-nums ${
                                    performanceStats.portfolioReturnPct >= 0
                                      ? 'text-positive'
                                      : 'text-negative'
                                  }`}
                                >
                                  {formatPct(performanceStats.portfolioReturnPct, true, 2)}
                                </span>
                              </span>
                              {showSp500 && performanceStats.sp500ReturnPct !== null ? (
                                <Link
                                  to={buildStocksHref({
                                    symbol: '^GSPC',
                                    range: customFrom || customTo ? 'ALL' : range,
                                    from: customFrom || undefined,
                                    to: customTo || undefined,
                                  })}
                                  className="perf-stat perf-stat--interactive"
                                  title="Open S&P 500 (^GSPC) chart in Stocks"
                                >
                                  <span className="perf-stat-label">S&amp;P 500:</span>
                                  <span className="perf-stat-value tabular-nums text-benchmark">
                                    {formatPct(performanceStats.sp500ReturnPct, true, 2)}
                                  </span>
                                </Link>
                              ) : null}
                              {showTsx && performanceStats.tsxReturnPct !== null ? (
                                <Link
                                  to={buildStocksHref({
                                    symbol: '^GSPTSE',
                                    range: customFrom || customTo ? 'ALL' : range,
                                    from: customFrom || undefined,
                                    to: customTo || undefined,
                                  })}
                                  className="perf-stat perf-stat--interactive"
                                  title="Open S&P/TSX (^GSPTSE) chart in Stocks"
                                >
                                  <span className="perf-stat-label">TSX:</span>
                                  <span className="perf-stat-value tabular-nums text-warning">
                                    {formatPct(performanceStats.tsxReturnPct, true, 2)}
                                  </span>
                                </Link>
                              ) : null}
                            </>
                          )}
                          {fetchingRange ? (
                            <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                              Updating…
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {dragCommittedRange ? (
                      <div className="perf-drag-selection-bar">
                        <span className="tabular-nums text-secondary">
                          Selected window: <strong>{formatDate(dragCommittedRange.from, 'medium')}</strong> →{' '}
                          <strong>{formatDate(dragCommittedRange.to, 'medium')}</strong>
                        </span>
                        <div className="row-sm">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              const { from, to } = dragCommittedRange;
                              setDragCommittedRange(null);
                              updateUrlParams((next) => {
                                next.set('from', from);
                                next.set('to', to);
                                next.set('range', 'ALL');
                              });
                            }}
                          >
                            Apply Custom Range
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              const month = dragCommittedRange.to.slice(0, 7);
                              setDragCommittedRange(null);
                              jumpToActivity({ month });
                            }}
                          >
                            View Activity ({dragCommittedRange.to.slice(0, 7)})
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label="Dismiss selection"
                            onClick={() => setDragCommittedRange(null)}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      </div>
                    ) : null}

                    <div
                      ref={perfChartWrapRef}
                      className="perf-chart-wrap"
                      onMouseDownCapture={(e) => {
                        brushDragRef.current = Boolean(
                          (e.target as Element | null)?.closest?.('.recharts-brush'),
                        );
                      }}
                      onMouseMove={(e) => {
                        if (!perfChartWrapRef.current) return;
                        const rect = perfChartWrapRef.current.getBoundingClientRect();
                        const x = e.clientX - rect.left;
                        const y = e.clientY - rect.top;
                        lastMousePosRef.current = { x, y };
                        if (!dragState?.active) return;
                        setDragState((prev) =>
                          prev
                            ? {
                                ...prev,
                                mouseX: x,
                                mouseY: y,
                              }
                            : null,
                        );
                      }}
                      onPointerMove={(e) => {
                        if (e.pointerType === 'mouse' && touchTooltipHidden) {
                          setTouchTooltipHidden(false);
                        }
                      }}
                      onTouchStart={() => setTouchTooltipHidden(false)}
                      onTouchMove={() => setTouchTooltipHidden(false)}
                      onTouchEnd={() => {
                        setTouchTooltipHidden(true);
                        setDragState(null);
                        clearChartHover();
                      }}
                      onTouchCancel={() => {
                        setTouchTooltipHidden(true);
                        setDragState(null);
                        clearChartHover();
                      }}
                    >
                      {dragSummary && dragState ? (
                        <div
                          className="perf-drag-popup"
                          style={{
                            left: Math.max(
                              8,
                              Math.min(
                                (perfChartWrapRef.current?.clientWidth ?? 600) - 245,
                                dragState.mouseX + 14,
                              ),
                            ),
                            top: Math.max(
                              8,
                              Math.min(
                                (perfChartWrapRef.current?.clientHeight ?? 300) - 115,
                                dragState.mouseY - 24,
                              ),
                            ),
                          }}
                        >
                          <div className="perf-drag-popup-dates tabular-nums">
                            {formatDate(dragSummary.fromIso, 'short')} →{' '}
                            {formatDate(dragSummary.toIso, 'short')}
                          </div>
                          <div className="perf-drag-popup-gap">{dragSummary.timeGapLabel}</div>

                          {perfMode === 'value' ? (
                            <>
                              <div className="perf-drag-popup-delta tabular-nums">
                                <span
                                  className={
                                    dragSummary.diffVal > 0
                                      ? 'text-positive'
                                      : dragSummary.diffVal < 0
                                        ? 'text-negative'
                                        : ''
                                  }
                                >
                                  {dragSummary.diffVal >= 0 ? '+' : ''}
                                  {formatCurrency(dragSummary.diffVal, 'CAD')}
                                </span>
                                <span
                                  className={
                                    dragSummary.diffPct > 0
                                      ? 'text-positive'
                                      : dragSummary.diffPct < 0
                                        ? 'text-negative'
                                        : 'text-muted'
                                  }
                                >
                                  {formatPct(dragSummary.diffPct, true, 2)}
                                </span>
                              </div>
                              <div className="perf-drag-popup-endpoints tabular-nums">
                                <span>{formatCurrency(dragSummary.startVal, 'CAD')}</span>
                                <span>→</span>
                                <span>{formatCurrency(dragSummary.endVal, 'CAD')}</span>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="perf-drag-popup-delta tabular-nums">
                                <span
                                  className={
                                    dragSummary.diffRet > 0
                                      ? 'text-positive'
                                      : dragSummary.diffRet < 0
                                        ? 'text-negative'
                                        : ''
                                  }
                                >
                                  {formatPct(dragSummary.diffRet, true, 2)} pts
                                </span>
                              </div>
                              <div className="perf-drag-popup-endpoints tabular-nums">
                                <span>{formatPct(dragSummary.startRet, true, 2)}</span>
                                <span>→</span>
                                <span>{formatPct(dragSummary.endRet, true, 2)}</span>
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}

                      <ResponsiveContainer width="100%" height="100%">
                        {perfMode === 'value' ? (
                          <AreaChart
                            data={data.performanceSeries}
                            margin={{ top: 10, right: 8, left: 0, bottom: 2 }}
                            onMouseDown={(state) => {
                              if (brushDragRef.current) return;
                              if (!state?.activeLabel) return;
                              const label = String(state.activeLabel);
                              setDragState({
                                active: true,
                                startDate: label,
                                endDate: label,
                                mouseX: lastMousePosRef.current.x,
                                mouseY: lastMousePosRef.current.y,
                              });
                            }}
                            onMouseMove={(state) => {
                              if (!dragState?.active || !state?.activeLabel) return;
                              const nextEnd = String(state.activeLabel);
                              setDragState((prev) =>
                                prev ? { ...prev, endDate: nextEnd } : null,
                              );
                            }}
                            onMouseUp={() => commitDragSelection(dragState)}
                          >
                            <defs>
                              <linearGradient id="meridianPortfolioFill" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.22} />
                                <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid stroke="var(--chart-grid)" vertical={true} syncWithTicks={true} strokeDasharray="3 4" />
                            <XAxis
                              dataKey="date"
                              tickFormatter={(val: string) => formatDate(val, 'short')}
                              stroke="var(--text-muted)"
                              tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                              tickLine={false}
                              axisLine={{ stroke: 'var(--border-hairline)' }}
                              minTickGap={28}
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
                              width={54}
                              domain={valueYAxis.domain}
                              ticks={valueYAxis.ticks}
                            />
                            {!dragState?.active ? (
                              <Tooltip
                                active={touchTooltipHidden ? false : undefined}
                                content={<PerformanceTooltip mode="value" />}
                              />
                            ) : null}
                            {dragSummary ? (
                              <ReferenceArea
                                x1={dragSummary.fromIso}
                                x2={dragSummary.toIso}
                                fill={
                                  dragSummary.diffVal < 0
                                    ? 'var(--negative)'
                                    : 'var(--accent-primary)'
                                }
                                fillOpacity={0.14}
                                stroke={
                                  dragSummary.diffVal < 0
                                    ? 'var(--negative)'
                                    : 'var(--accent-primary)'
                                }
                                strokeOpacity={0.35}
                              />
                            ) : null}
                            <Area
                              type="monotone"
                              dataKey="portfolioValueCad"
                              name="Portfolio Value"
                              stroke="var(--chart-1)"
                              strokeWidth={2.25}
                              fill="url(#meridianPortfolioFill)"
                              dot={data.performanceSeries.length <= 2}
                              activeDot={{ r: 4, fill: 'var(--chart-1)', stroke: 'var(--bg-surface)', strokeWidth: 2 }}
                              isAnimationActive={false}
                            />
                            <Area
                              type="stepAfter"
                              dataKey="contributionsCad"
                              name="Contributions"
                              stroke="var(--chart-2)"
                              strokeWidth={1.75}
                              strokeDasharray="4 4"
                              fill="none"
                              dot={data.performanceSeries.length <= 2}
                              activeDot={{ r: 3.5, fill: 'var(--chart-2)' }}
                              isAnimationActive={false}
                            />
                            <Brush
                              dataKey="date"
                              height={22}
                              travellerWidth={8}
                              stroke="var(--accent-primary)"
                              fill="var(--bg-subtle)"
                              tickFormatter={(val: string) => formatDate(val, 'short')}
                            />
                          </AreaChart>
                        ) : (
                          <LineChart
                            data={data.performanceSeries}
                            margin={{ top: 10, right: 8, left: 0, bottom: 2 }}
                            onMouseDown={(state) => {
                              if (brushDragRef.current) return;
                              if (!state?.activeLabel) return;
                              const label = String(state.activeLabel);
                              setDragState({
                                active: true,
                                startDate: label,
                                endDate: label,
                                mouseX: lastMousePosRef.current.x,
                                mouseY: lastMousePosRef.current.y,
                              });
                            }}
                            onMouseMove={(state) => {
                              if (!dragState?.active || !state?.activeLabel) return;
                              const nextEnd = String(state.activeLabel);
                              setDragState((prev) =>
                                prev ? { ...prev, endDate: nextEnd } : null,
                              );
                            }}
                            onMouseUp={() => commitDragSelection(dragState)}
                          >
                            <CartesianGrid stroke="var(--chart-grid)" vertical={true} syncWithTicks={true} strokeDasharray="3 4" />
                            <ReferenceLine
                              y={0}
                              stroke="var(--border-strong)"
                              strokeDasharray="3 3"
                            />
                            <XAxis
                              dataKey="date"
                              tickFormatter={(val: string) => formatDate(val, 'short')}
                              stroke="var(--text-muted)"
                              tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                              tickLine={false}
                              axisLine={{ stroke: 'var(--border-hairline)' }}
                              minTickGap={28}
                            />
                            <YAxis
                              tickFormatter={(val: number) => formatPct(val, true, 1)}
                              stroke="var(--text-muted)"
                              tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                              tickLine={false}
                              axisLine={false}
                              width={50}
                              domain={returnYAxis.domain}
                              ticks={returnYAxis.ticks}
                            />
                            {!dragState?.active ? (
                              <Tooltip
                                active={touchTooltipHidden ? false : undefined}
                                content={<PerformanceTooltip mode="benchmark" />}
                              />
                            ) : null}
                            {dragSummary ? (
                              <ReferenceArea
                                x1={dragSummary.fromIso}
                                x2={dragSummary.toIso}
                                fill={
                                  dragSummary.diffRet < 0
                                    ? 'var(--negative)'
                                    : 'var(--accent-primary)'
                                }
                                fillOpacity={0.14}
                                stroke={
                                  dragSummary.diffRet < 0
                                    ? 'var(--negative)'
                                    : 'var(--accent-primary)'
                                }
                                strokeOpacity={0.35}
                              />
                            ) : null}
                            <Line
                              type="monotone"
                              dataKey="portfolioReturnPct"
                              name="My Portfolio"
                              stroke="var(--chart-1)"
                              strokeWidth={2.35}
                              dot={data.performanceSeries.length <= 2}
                              activeDot={{ r: 4, fill: 'var(--chart-1)' }}
                              isAnimationActive={false}
                            />
                            {showSp500 ? (
                              <Line
                                type="monotone"
                                dataKey="sp500ReturnPct"
                                name="S&P 500 (^GSPC)"
                                stroke="var(--chart-2)"
                                strokeWidth={1.85}
                                dot={data.performanceSeries.length <= 2}
                                connectNulls
                                activeDot={{ r: 3.5, fill: 'var(--chart-2)' }}
                                isAnimationActive={false}
                              />
                            ) : null}
                            {showTsx ? (
                              <Line
                                type="monotone"
                                dataKey="tsxReturnPct"
                                name="S&P/TSX (^GSPTSE)"
                                stroke="var(--chart-3)"
                                strokeWidth={1.85}
                                strokeDasharray="5 3"
                                dot={data.performanceSeries.length <= 2}
                                connectNulls
                                activeDot={{ r: 3.5, fill: 'var(--chart-3)' }}
                                isAnimationActive={false}
                              />
                            ) : null}
                            <Brush
                              dataKey="date"
                              height={22}
                              travellerWidth={8}
                              stroke="var(--accent-primary)"
                              fill="var(--bg-subtle)"
                              tickFormatter={(val: string) => formatDate(val, 'short')}
                            />
                          </LineChart>
                        )}
                      </ResponsiveContainer>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Multi-Angle Allocation Panel */}
            <div id="allocation-section" className="card">
              <div className="card-header allocation-header-row">
                <div>
                  <h2 className="card-title title-with-info">
                    <span>Multi-Angle Allocation</span>
                    <InfoTooltip
                      ariaLabel="About Multi-Angle Allocation chart"
                      title="Multi-Angle Allocation"
                      description="Breaks down your holdings and uninvested cash by Account Type, Currency exposure, Asset Class, Sector, or individual Holding (combined across all accounts)."
                      align="center"
                    />
                  </h2>
                  <p className="card-subtitle">Holdings &amp; investment cash in CAD</p>
                </div>

                {selectedAllocationSlice ? (
                  <button
                    type="button"
                    className="allocation-active-pill"
                    style={{ '--slice-color': selectedAllocationSlice.color } as CSSProperties}
                    onClick={clearSelectedAllocationSlice}
                    title={`Clear ${selectedAllocationSlice.label} selection`}
                  >
                    <span className="allocation-active-pill-dot" aria-hidden="true" />
                    <span>
                      {selectedAllocationSlice.label} ({selectedSliceItemsCount})
                    </span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>

              <div className="card-body allocation-card-body">
                <div className="allocation-tabs-wrap">
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Allocation breakdown angle"
                    options={isHouseholdView ? ALLOCATION_OPTIONS_HOUSEHOLD : ALLOCATION_OPTIONS}
                    value={
                      isHouseholdView && allocationAngle === 'holdings'
                        ? 'account'
                        : allocationAngle
                    }
                    onChange={(nextAngle) => {
                      setHoveredSliceKey(null);
                      updateUrlParams((next) => {
                        if (nextAngle === 'account') next.delete('angle');
                        else next.set('angle', nextAngle);
                      });
                    }}
                  />
                </div>

                {coloredAllocationSlices.length === 0 ? (
                  <EmptyState
                    compact
                    title="No allocation data"
                    description="Add holdings or cash in an investment account to view portfolio weights."
                  />
                ) : (
                  <>
                    <div className="allocation-donut-stage">
                      <AllocationDonut
                        slices={coloredAllocationSlices}
                        totalCad={data.totalPortfolioCad}
                        angleKey={allocationAngle}
                        selectedKey={expandedSliceKey}
                        hoveredKey={hoveredSliceKey}
                        onHoverKeyChange={setHoveredSliceKey}
                        onSelectKey={handleToggleAllocationSlice}
                      />
                    </div>

                    <div
                      className="allocation-list"
                      onMouseLeave={() => setHoveredSliceKey(null)}
                    >
                      {coloredAllocationSlices.map((slice) => {
                        const isExpanded = expandedSliceKey === slice.key;
                        const isHovered = hoveredSliceKey === slice.key;
                        const isDimmed = expandedSliceKey !== null && !isExpanded;
                        const items = allocationItemsByKey.get(slice.key) ?? [];
                        return (
                          <div
                            key={slice.key}
                            className={`allocation-item${isHovered ? ' is-hovered' : ''}${
                              isDimmed ? ' is-dimmed' : ''
                            }`}
                            style={{ '--slice-color': slice.color } as CSSProperties}
                            onMouseEnter={() => setHoveredSliceKey(slice.key)}
                            onMouseLeave={() =>
                              setHoveredSliceKey((cur) => (cur === slice.key ? null : cur))
                            }
                          >
                            <button
                              type="button"
                              className={`allocation-row${isExpanded ? ' is-expanded' : ''}${
                                isHovered ? ' is-hovered' : ''
                              }`}
                              aria-expanded={isExpanded}
                              onClick={() => handleToggleAllocationSlice(slice.key)}
                            >
                              <div className="allocation-label-cell">
                                <span
                                  className="series-swatch"
                                  style={{ backgroundColor: slice.color }}
                                />
                                <span
                                  className="allocation-label-text"
                                  title={
                                    slice.detail ? `${slice.label} — ${slice.detail}` : slice.label
                                  }
                                >
                                  {slice.label}
                                </span>
                                <ChevronRight
                                  size={14}
                                  className="allocation-chevron"
                                  aria-hidden="true"
                                />
                              </div>
                              <span className="allocation-pct tabular-nums">
                                {formatPct(slice.pct, false, 1)}
                              </span>
                              <span className="allocation-val">
                                <MoneyText amount={slice.valueCad} currency="CAD" />
                              </span>
                            </button>

                            <div
                              className={`allocation-dropdown-collapse${isExpanded ? ' is-open' : ''}`}
                              aria-hidden={!isExpanded}
                            >
                              <div className="allocation-dropdown-inner">
                                <div className="allocation-dropdown">
                                  <div className="allocation-dropdown-toolbar">
                                    <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                                      {items.length} {items.length === 1 ? 'item' : 'items'}
                                    </span>
                                    <button
                                      type="button"
                                      className="inline-jump-link"
                                      onClick={() => applyAllocationFilter(allocationAngle, slice.key)}
                                    >
                                      {slice.key === '__cash__' ||
                                      (allocationAngle === 'sector' && slice.key === 'Cash')
                                        ? 'Jump to cash balances →'
                                        : allocationAngle === 'holdings'
                                          ? 'Jump to holding →'
                                          : 'Jump to filtered holdings →'}
                                    </button>
                                  </div>
                                  {items.length === 0 ? (
                                    <div className="allocation-dropdown-empty">
                                      No holdings in this category
                                    </div>
                                  ) : (
                                    items.map((item, itemIdx) => {
                                      const rowStyle = { '--row-idx': itemIdx } as CSSProperties;
                                      if (item.id.startsWith('cash-')) {
                                        const acctId = item.id.slice('cash-'.length);
                                        return (
                                          <div
                                            key={item.id}
                                            className="allocation-dropdown-row"
                                            style={rowStyle}
                                          >
                                            <div className="allocation-dropdown-meta">
                                              <span className="allocation-dropdown-symbol">
                                                {item.symbol}
                                              </span>
                                              <Link
                                                to={buildAccountsHref({ accountId: acctId })}
                                                className="allocation-dropdown-name allocation-dropdown-link"
                                                title={`Open ${item.name} in Accounts`}
                                              >
                                                {item.name}
                                              </Link>
                                              <button
                                                type="button"
                                                className="inline-jump-link"
                                                onClick={() =>
                                                  jumpToRebalance(acctId, undefined, item.valueCad)
                                                }
                                                title={`Deploy ${item.name} cash in Rebalancer`}
                                              >
                                                Deploy
                                              </button>
                                            </div>
                                            <span className="allocation-dropdown-pct tabular-nums">
                                              {formatPct(item.pct, false, 1)}
                                            </span>
                                            <span className="allocation-dropdown-val">
                                              <MoneyText amount={item.valueCad} currency="CAD" />
                                            </span>
                                          </div>
                                        );
                                      }
                                      return (
                                        <Link
                                          key={item.id}
                                          to={buildStocksHref({ symbol: item.symbol })}
                                          className="allocation-dropdown-row allocation-dropdown-row--link"
                                          style={rowStyle}
                                          title={`Open ${item.symbol} in Stocks`}
                                        >
                                          <div className="allocation-dropdown-meta">
                                            <span className="allocation-dropdown-symbol">
                                              {item.symbol}
                                            </span>
                                            <span
                                              className="allocation-dropdown-name"
                                              title={item.name}
                                            >
                                              {item.name}
                                            </span>
                                          </div>
                                          <span className="allocation-dropdown-pct tabular-nums">
                                            {formatPct(item.pct, false, 1)}
                                          </span>
                                          <span className="allocation-dropdown-val">
                                            <MoneyText amount={item.valueCad} currency="CAD" />
                                          </span>
                                        </Link>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Portfolio KPI Row */}
          <section className="kpi-grid" aria-label="Portfolio summary">
            <KpiCard
              label="Total Portfolio Value"
              amount={data.totalPortfolioCad}
              currency="CAD"
              onClick={() => scrollAndFlash('holdings-section')}
              subtitle={
                <button
                  type="button"
                  className="inline-jump-link"
                  data-no-blur-gate="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    scrollAndFlash('cash-balances-section');
                  }}
                >
                  Incl. <MoneyText amount={data.totalCashCad} currency="CAD" /> uninvested cash
                </button>
              }
            />

            <KpiCard
              label="Day Change"
              value={
                <MoneyText
                  amount={data.dayChangeCad}
                  currency="CAD"
                  signed
                  colorize
                />
              }
              deltaPct={data.dayChangePct}
              deltaLabel="vs. prev close"
              onClick={() => {
                setHoldingsSort({ key: 'dayChangeCad', dir: 'desc' });
                scrollAndFlash('holdings-section');
              }}
              subtitle={
                <Link
                  to={buildSettingsHref({ section: 'fx' })}
                  className="inline-jump-link"
                  data-no-blur-gate="true"
                  onClick={(e) => e.stopPropagation()}
                  title="Adjust FX rate in Settings"
                >
                  1 USD = <span className="tabular-nums">{data.fxRate.toFixed(4)}</span> CAD ↗
                </Link>
              }
            />

            <KpiCard
              label="Total Unrealized Gain / Loss"
              value={
                <MoneyText
                  amount={data.unrealizedGainCad}
                  currency="CAD"
                  signed
                  colorize
                />
              }
              deltaPct={data.unrealizedGainPct}
              onClick={() => {
                setHoldingsSort({ key: 'unrealizedGainCad', dir: 'desc' });
                scrollAndFlash('holdings-section');
              }}
              subtitle={
                <button
                  type="button"
                  className="inline-jump-link"
                  data-no-blur-gate="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    scrollAndFlash('canadian-tax-card');
                  }}
                  title="Jump to Canadian Tax Prep & ACB"
                >
                  Cost basis <MoneyText amount={data.totalCostBasisCad} currency="CAD" />
                </button>
              }
            />

            <KpiCard
              label="Forward Annual Dividends"
              amount={data.estimatedAnnualDividendCad}
              currency="CAD"
              delta={`${formatPct(data.portfolioYieldPct, false, 2)} yield`}
              deltaTone={data.estimatedAnnualDividendCad > 0 ? 'positive' : 'neutral'}
              onClick={() => jumpToLowerTab('dividends')}
              action={
                <Link
                  to={buildPlannerHref()}
                  className="inline-jump-link"
                  data-no-blur-gate="true"
                  onClick={(e) => e.stopPropagation()}
                  title="Model dividend growth in Planning Lab"
                >
                  Planner ↗
                </Link>
              }
              subtitle={
                <span>
                  <MoneyText amount={data.estimatedAnnualDividendCad / 12} currency="CAD" /> / mo est.
                </span>
              }
            />
          </section>

          {/* Empty holdings banner when investment accounts/cash exist in live mode */}
          {!hasHoldings && !isHouseholdView ? (
            <div className="card">
              <EmptyState
                compact
                icon={<TrendingUp size={20} />}
                title="No securities held yet"
                description="Your investment accounts are set up. Import an NBDB CSV, sync via SnapTrade, or add a holding manually to unlock benchmark tracking and rebalancing."
                action={
                  <div className="investments-empty-actions">
                    <Link to={buildAccountsHref({ tab: 'import' })} className="btn btn-primary btn-sm">
                      Import NBDB CSV
                    </Link>
                    <Link to={buildAccountsHref({ tab: 'sync' })} className="btn btn-secondary btn-sm">
                      Sync SnapTrade
                    </Link>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => openAddHoldingModal()}
                    >
                      Add Manual Holding
                    </button>
                  </div>
                }
              />
            </div>
          ) : null}

          {/* Holdings & Uninvested Cash Table */}
          <section id="holdings-section" className="card">
            <div className="card-header chart-card-header">
              <div>
                <h2 className="card-title title-with-info">
                  <span>Holdings &amp; Uninvested Cash</span>
                  {isHouseholdView ? (
                    <span className="investments-personal-pill">Personal only</span>
                  ) : null}
                </h2>
                <p className="card-subtitle">
                  {isHouseholdView ? (
                    <span>
                      Showing your personal positions only — other household members&apos; holdings and accounts remain private. Switch to <strong>Me</strong> to edit.
                    </span>
                  ) : (
                    <span>
                      {data.holdings.length} {data.holdings.length === 1 ? 'position' : 'positions'} across{' '}
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', class: 'investment' })}
                        className="inline-jump-link"
                        title="Manage investment accounts"
                      >
                        {data.investmentAccounts.length}{' '}
                        {data.investmentAccounts.length === 1 ? 'account' : 'accounts'} ↗
                      </Link>{' '}
                      ·{' '}
                      <button
                        type="button"
                        className="inline-jump-link"
                        onClick={() => scrollAndFlash('cash-balances-section')}
                        title="Jump to uninvested cash balances"
                      >
                        <MoneyText amount={data.totalCashCad} currency="CAD" /> uninvested cash
                      </button>
                      {!demoGuest ? (
                        <span className="holdings-freshness-meta">
                          {' '}·{' '}
                          <span title={lastQuoteAt ? `Quotes fetched at ${new Date(lastQuoteAt).toLocaleString()}` : 'No quote timestamp yet'}>
                            Quotes {formatRelativeAge(lastQuoteAt, nowTickMs)}
                          </span>
                          {' '}·{' '}
                          <Link
                            to={buildAccountsHref({ tab: 'sync' })}
                            className="inline-jump-link"
                            title={
                              lastBrokerSyncAt
                                ? `Last brokerage sync: ${new Date(lastBrokerSyncAt).toLocaleString()}`
                                : 'Open Accounts & Sync to refresh brokerage positions'
                            }
                          >
                            Sync {formatRelativeAge(lastBrokerSyncAt, nowTickMs)} ↗
                          </Link>
                        </span>
                      ) : null}
                    </span>
                  )}
                </p>
              </div>

              <div className="holdings-header-tools">
                {data.investmentAccounts.length > 1 ? (
                  <select
                    className="select select-sm holdings-account-select"
                    aria-label="Filter by investment account"
                    value={effectiveAccountFilter}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      updateUrlParams((next) => {
                        if (nextId === 'ALL') next.delete('accountId');
                        else next.set('accountId', nextId);
                      });
                    }}
                  >
                    <option value="ALL">All Investment Accounts</option>
                    {data.investmentAccounts.map((acct) => (
                      <option key={acct.id} value={acct.id}>
                        {acct.name} ({acct.currency})
                      </option>
                    ))}
                  </select>
                ) : null}

                <div className="holdings-columns-wrap" ref={columnMenuRef}>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm${hasHiddenHoldingColumns ? ' is-filtered' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={columnMenuOpen}
                    onClick={() => setColumnMenuOpen((prev) => !prev)}
                  >
                    <Columns3 size={14} aria-hidden="true" />
                    <span>Columns</span>
                  </button>
                  {columnMenuOpen ? (
                    <div
                      className="holdings-columns-menu"
                      role="menu"
                      aria-label="Choose visible holdings columns"
                    >
                      <div className="holdings-columns-menu-header">
                        <span className="micro-label">Visible Columns</span>
                        {hasHiddenHoldingColumns ? (
                          <button
                            type="button"
                            className="inline-jump-link"
                            onClick={resetHoldingColumns}
                          >
                            Reset
                          </button>
                        ) : null}
                      </div>
                      <label className="holdings-column-option is-locked">
                        <input type="checkbox" checked disabled />
                        <span>Symbol (always on)</span>
                      </label>
                      {HOLDINGS_COLUMNS.map((col) => (
                        <label key={col.id} className="holdings-column-option">
                          <input
                            type="checkbox"
                            checked={visibleHoldingColumns[col.id]}
                            onChange={() => toggleHoldingColumn(col.id)}
                          />
                          <span>{col.label}</span>
                        </label>
                      ))}
                      <label className="holdings-column-option is-locked">
                        <input type="checkbox" checked disabled />
                        <span>Actions (always on)</span>
                      </label>
                    </div>
                  ) : null}
                </div>

                {!isHouseholdView ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => openAddHoldingModal()}
                  >
                    <Plus size={14} />
                    <span>Add Holding</span>
                  </button>
                ) : null}
              </div>
            </div>

            {hasActiveHoldingFilters ? (
              <div className="holdings-active-filters" role="region" aria-label="Active holdings filters">
                <span className="micro-label">Filters:</span>
                {effectiveAccountFilter !== 'ALL' ? (
                  <button
                    type="button"
                    className="holdings-filter-chip"
                    onClick={() => toggleHoldingFilter('accountId', 'ALL')}
                  >
                    <span>
                      Account: {accountMapById.get(effectiveAccountFilter)?.name ?? effectiveAccountFilter}
                    </span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                {accountTypeFilter ? (
                  <button
                    type="button"
                    className="holdings-filter-chip"
                    onClick={() => toggleHoldingFilter('accountType', '')}
                  >
                    <span>Type: {getSubtypeLabel(accountTypeFilter as AccountSubtype)}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                {assetClassFilter ? (
                  <button
                    type="button"
                    className="holdings-filter-chip"
                    onClick={() => toggleHoldingFilter('assetClass', '')}
                  >
                    <span>
                      Asset:{' '}
                      {
                        ({
                          equity: 'Equity',
                          fixed_income: 'Fixed Income',
                          cash_equiv: 'Cash Equivalent',
                          reit: 'REIT',
                          crypto: 'Crypto',
                          other: 'Other',
                          equity_ca_etf: 'Canadian Equity ETFs',
                          equity_us_etf: 'US Equity ETFs',
                          equity_global_etf: 'Global Equity ETFs',
                          equity_ca_stock: 'Canadian Stocks',
                          equity_us_stock: 'US Stocks',
                          equity_intl_stock: 'Intl Stocks',
                          cash_etf: 'Cash ETFs',
                        } as Record<string, string>)[assetClassFilter] ?? assetClassFilter
                      }
                    </span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                {sectorFilter ? (
                  <button
                    type="button"
                    className="holdings-filter-chip"
                    onClick={() => toggleHoldingFilter('sector', '')}
                  >
                    <span>Sector: {sectorFilter}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                {currencyFilter ? (
                  <button
                    type="button"
                    className="holdings-filter-chip"
                    onClick={() => toggleHoldingFilter('currency', '')}
                  >
                    <span>Currency: {currencyFilter}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={clearAllHoldingFilters}
                >
                  Clear all
                </button>
              </div>
            ) : null}

            <div className="card-body-flush table-wrap desktop-only-table">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>
                      <button
                        type="button"
                        className="sortable-th-btn"
                        onClick={() => toggleHoldingsSort('symbol')}
                      >
                        <span>Symbol</span>
                        {renderSortIcon('symbol')}
                      </button>
                    </th>
                    {visibleHoldingColumns.security ? <th>Security &amp; Account</th> : null}
                    {visibleHoldingColumns.shares ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('quantity')}
                        >
                          <span>Shares</span>
                          {renderSortIcon('quantity')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.avgCost ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('avgCost')}
                        >
                          <span>Avg Cost</span>
                          {renderSortIcon('avgCost')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.livePrice ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('currentPrice')}
                        >
                          <span>Live Price</span>
                          {renderSortIcon('currentPrice')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.dayChange ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('dayChangeCad')}
                          title="Sort by today's dollar change"
                        >
                          <span>Day&apos;s Change</span>
                          {renderSortIcon('dayChangeCad')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.marketValue ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('marketValueCad')}
                        >
                          <span>Market Value</span>
                          {renderSortIcon('marketValueCad')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.unrealizedGl ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('unrealizedGainCad')}
                        >
                          <span>Unrealized G/L</span>
                          {renderSortIcon('unrealizedGainCad')}
                        </button>
                      </th>
                    ) : null}
                    {visibleHoldingColumns.weightTarget ? (
                      <th className="num">
                        <button
                          type="button"
                          className="sortable-th-btn sortable-th-btn--num"
                          onClick={() => toggleHoldingsSort('actualWeight')}
                        >
                          <span>Weight / Target</span>
                          {renderSortIcon('actualWeight')}
                        </button>
                      </th>
                    ) : null}
                    <th className="num">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHoldings.length === 0 ? (
                    <tr>
                      <td colSpan={visibleColumnCount} className="text-center text-secondary" style={{ padding: 24 }}>
                        <span>No holdings match the active filter view. </span>
                        {hasActiveHoldingFilters ? (
                          <button
                            type="button"
                            className="inline-jump-link"
                            onClick={clearAllHoldingFilters}
                          >
                            Clear filters
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ) : (
                    filteredHoldings.map((h) => {
                      const isExpanded = expandedHoldingId === h.id;
                      const isBest =
                        portfolioInsights?.bestPerformer?.symbol.toUpperCase() ===
                        h.symbol.toUpperCase();
                      const isWorst =
                        portfolioInsights?.worstPerformer?.symbol.toUpperCase() ===
                        h.symbol.toUpperCase();
                      const isEditingTarget = inlineTargetId === h.id;
                      const { planBadge, alertBadge } = getSymbolPlanAlertMeta(
                        h.symbol,
                        h.currentPrice,
                        h.currency,
                        plansBySymbol,
                        alertsBySymbol,
                      );
                      const dayTone =
                        h.dayChangePct > 0
                          ? 'text-positive'
                          : h.dayChangePct < 0
                            ? 'text-negative'
                            : 'is-zero';
                      const glTone =
                        h.unrealizedGainCad > 0
                          ? 'text-positive'
                          : h.unrealizedGainCad < 0
                            ? 'text-negative'
                            : 'text-muted';
                      const driftTone =
                        Math.abs(h.weightDrift) >= 2.5 ? 'text-warning' : 'text-muted';
                      const dayChangePerShare =
                        h.previousClose > 0 ? h.currentPrice - h.previousClose : 0;
                      const dayChangeTotal = dayChangePerShare * h.quantity;
                      const dayChangeTotalCad =
                        h.currency === 'USD' ? dayChangeTotal * data.fxRate : dayChangeTotal;

                      return (
                        <Fragment key={h.id}>
                          <tr
                            id={`holding-row-${h.id}`}
                            className={`holding-row-clickable${isExpanded ? ' is-expanded' : ''}${
                              isBest ? ' is-top-performer' : isWorst ? ' is-worst-performer' : ''
                            }`}
                            onClick={() =>
                              setExpandedHoldingId((prev) => (prev === h.id ? null : h.id))
                            }
                            aria-expanded={isExpanded}
                          >
                            <td>
                              <div className="holding-symbol-cell">
                                <span className="holding-ticker-line">
                                  {isExpanded ? (
                                    <ChevronDown size={14} className="holding-chevron" aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={14} className="holding-chevron" aria-hidden="true" />
                                  )}
                                  <Link
                                    to={buildStocksHref({ symbol: h.symbol })}
                                    className="holding-ticker holding-ticker-link"
                                    onClick={(e) => e.stopPropagation()}
                                    title={`Open ${h.symbol} in Stocks`}
                                  >
                                    {h.symbol}
                                  </Link>
                                  {planBadge ? (
                                    <StatusBadge
                                      tone={planBadge.tone}
                                      label={planBadge.label}
                                      to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                                      onClick={(e) => e.stopPropagation()}
                                      title={`View ${h.symbol} plan targets`}
                                    />
                                  ) : null}
                                  {alertBadge ? (
                                    <StatusBadge
                                      tone={alertBadge.tone}
                                      label={alertBadge.label}
                                      to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                                      onClick={(e) => e.stopPropagation()}
                                      title={`View ${h.symbol} price alerts`}
                                    />
                                  ) : null}
                                </span>
                                <span className="holding-meta-line">
                                  <button
                                    type="button"
                                    className="holding-filter-link"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleHoldingFilter('assetClass', h.assetClass);
                                    }}
                                    title={`Filter by ${getAssetClassLabel(h.assetClass)}`}
                                  >
                                    {getAssetClassLabel(h.assetClass)}
                                  </button>
                                  <span> · </span>
                                  <button
                                    type="button"
                                    className="holding-filter-link"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleHoldingFilter('sector', h.sector);
                                    }}
                                    title={`Filter by ${h.sector}`}
                                  >
                                    {h.sector}
                                  </button>
                                </span>
                              </div>
                            </td>
                            {visibleHoldingColumns.security ? (
                              <td>
                                <div className="holding-name-cell">
                                  <span className="holding-name">{h.name}</span>
                                  <span className="holding-sub">
                                    <button
                                      type="button"
                                      className="holding-filter-link"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleHoldingFilter('accountId', h.accountId);
                                      }}
                                      title={`Filter holdings in ${h.accountName}`}
                                    >
                                      {h.accountName}
                                    </button>
                                    <Link
                                      to={buildAccountsHref({ accountId: h.accountId })}
                                      className="inline-jump-icon"
                                      onClick={(e) => e.stopPropagation()}
                                      aria-label={`Open ${h.accountName} in Accounts`}
                                      title={`Open ${h.accountName} in Accounts`}
                                    >
                                      <ArrowUpRight size={11} aria-hidden="true" />
                                    </Link>
                                    <span> · </span>
                                    <button
                                      type="button"
                                      className="holding-filter-link"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleHoldingFilter('currency', h.currency);
                                      }}
                                      title={`Filter by ${h.currency} holdings`}
                                    >
                                      {h.currency}
                                    </button>
                                  </span>
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.shares ? (
                              <td className="num">
                                {formatNumber(h.quantity, h.quantity % 1 === 0 ? 0 : 4)}
                              </td>
                            ) : null}
                            {visibleHoldingColumns.avgCost ? (
                              <td className="num">
                                <MoneyText amount={h.avgCost} currency={h.currency} />
                              </td>
                            ) : null}
                            {visibleHoldingColumns.livePrice ? (
                              <td className="num">
                                <MoneyText amount={h.currentPrice} currency={h.currency} />
                              </td>
                            ) : null}
                            {visibleHoldingColumns.dayChange ? (
                              <td className="num">
                                <div className="holding-stack-num">
                                  <MoneyText
                                    amount={dayChangeTotalCad}
                                    currency="CAD"
                                    signed
                                    colorize
                                  />
                                  <span className={`holding-sub-num tabular-nums ${dayTone}`}>
                                    {formatPct(h.dayChangePct, true, 2)}
                                  </span>
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.marketValue ? (
                              <td className="num">
                                <div className="holding-stack-num">
                                  <MoneyText amount={h.marketValueCad} currency="CAD" />
                                  {h.currency === 'USD' ? (
                                    <span className="holding-sub-num">
                                      <MoneyText
                                        amount={h.marketValue}
                                        currency="USD"
                                        showCurrencyCode
                                      />
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.unrealizedGl ? (
                              <td className="num">
                                <div className="holding-stack-num">
                                  <MoneyText
                                    amount={h.unrealizedGainCad}
                                    currency="CAD"
                                    signed
                                    colorize
                                  />
                                  <span className={`holding-sub-num tabular-nums ${glTone}`}>
                                    {formatPct(h.unrealizedGainPct, true, 2)}
                                  </span>
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.weightTarget ? (
                              <td className="num">
                                <div className="holding-stack-num">
                                  <span className="tabular-nums">
                                    {formatPct(h.actualWeight, false, 1)}
                                  </span>
                                  {isEditingTarget ? (
                                    <div
                                      className="inline-target-edit"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        step="0.1"
                                        className="input input-sm tabular-nums inline-target-input"
                                        aria-label={`Target weight for ${h.symbol}`}
                                        value={inlineTargetValue}
                                        autoFocus
                                        onChange={(e) => setInlineTargetValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            void handleInlineTargetSave(h.id);
                                          } else if (e.key === 'Escape') {
                                            setInlineTargetId(null);
                                          }
                                        }}
                                      />
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-icon btn-sm"
                                        aria-label={`Save target weight for ${h.symbol}`}
                                        disabled={savingInlineTarget}
                                        onClick={() => void handleInlineTargetSave(h.id)}
                                      >
                                        <Check size={13} />
                                      </button>
                                    </div>
                                  ) : isHouseholdView ? (
                                    <span className={`holding-sub-num tabular-nums ${driftTone}`}>
                                      Target {formatPct(h.targetWeight, false, 1)}
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      className={`holding-target-edit-btn holding-sub-num tabular-nums ${driftTone}`}
                                      title={`Click to edit ${h.symbol} target weight`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setInlineTargetId(h.id);
                                        setInlineTargetValue(String(Math.round(h.targetWeight * 100) / 100));
                                      }}
                                    >
                                      Target {formatPct(h.targetWeight, false, 1)}
                                    </button>
                                  )}
                                </div>
                              </td>
                            ) : null}
                            <td className="num">
                              {!isHouseholdView ? (
                                <div className="table-row-actions">
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-icon btn-sm"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openEditHoldingModal(h);
                                    }}
                                    aria-label={`Edit ${h.symbol}`}
                                    title={`Edit ${h.symbol}`}
                                  >
                                    <Edit3 size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-icon btn-sm"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDeleteTarget(h);
                                    }}
                                    aria-label={`Delete ${h.symbol}`}
                                    title={`Delete ${h.symbol}`}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          </tr>
                          {isExpanded ? (
                            <tr className="holding-detail-row">
                              <td colSpan={visibleColumnCount}>
                                <div className="holding-detail-panel">
                                  <div className="holding-detail-stat">
                                    <span className="holding-detail-label">Previous Close</span>
                                    <span className="holding-detail-value tabular-nums">
                                      <MoneyText
                                        amount={h.previousClose}
                                        currency={h.currency}
                                        showCurrencyCode={h.currency === 'USD'}
                                      />
                                    </span>
                                  </div>
                                  <div className="holding-detail-stat">
                                    <span className="holding-detail-label">Daily Change / Share</span>
                                    <span className="holding-detail-value tabular-nums">
                                      <MoneyText
                                        amount={dayChangePerShare}
                                        currency={h.currency}
                                        signed
                                        colorize
                                      />
                                      <span className={`holding-detail-sub ${dayTone}`}>
                                        ({formatPct(h.dayChangePct, true, 2)})
                                      </span>
                                    </span>
                                  </div>
                                  <div className="holding-detail-stat">
                                    <span className="holding-detail-label">Total Daily Change (CAD)</span>
                                    <span className="holding-detail-value tabular-nums">
                                      <MoneyText
                                        amount={dayChangeTotalCad}
                                        currency="CAD"
                                        signed
                                        colorize
                                      />
                                      {h.currency === 'USD' ? (
                                        <span className="holding-detail-sub text-muted">
                                          (<MoneyText amount={dayChangeTotal} currency="USD" signed showCurrencyCode />)
                                        </span>
                                      ) : null}
                                    </span>
                                  </div>
                                  <div className="holding-detail-stat">
                                    <span className="holding-detail-label">Shares Held</span>
                                    <span className="holding-detail-value tabular-nums">
                                      {formatNumber(h.quantity, h.quantity % 1 === 0 ? 0 : 4)}
                                    </span>
                                  </div>
                                  <div className="holding-detail-actions">
                                    <Link
                                      to={buildStocksHref({ symbol: h.symbol })}
                                      className="btn btn-secondary btn-sm"
                                    >
                                      Open in Stocks
                                    </Link>
                                    <Link
                                      to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                                      className="btn btn-secondary btn-sm"
                                    >
                                      <Bell size={13} aria-hidden="true" />
                                      <span>Plan &amp; Alerts</span>
                                    </Link>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() =>
                                        jumpToActivity({ search: h.symbol, accountId: h.accountId })
                                      }
                                    >
                                      Activity History
                                    </button>
                                    <Link
                                      to={buildAccountsHref({ accountId: h.accountId })}
                                      className="btn btn-secondary btn-sm"
                                    >
                                      View Account
                                    </Link>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => jumpToRebalance(h.accountId, h.symbol)}
                                    >
                                      Rebalance
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })
                  )}

                  {filteredCashAccounts.length > 0 ? (
                    <>
                      <tr id="cash-balances-section" className="cash-section-divider-row">
                        <td colSpan={visibleColumnCount}>Uninvested Cash Balances</td>
                      </tr>
                      {filteredCashAccounts.map((acct) => {
                        const weightPct =
                          data.totalPortfolioCad > 0
                            ? (acct.cashBalanceCad / data.totalPortfolioCad) * 100
                            : 0;
                        return (
                          <tr key={acct.id} className="cash-balance-row">
                            <td>
                              <span className="holding-ticker">CASH</span>
                            </td>
                            {visibleHoldingColumns.security ? (
                              <td>
                                <div className="holding-name-cell">
                                  <Link
                                    to={buildAccountsHref({ accountId: acct.id })}
                                    className="holding-name holding-ticker-link"
                                    title={`Open ${acct.name} in Accounts`}
                                  >
                                    {acct.name}
                                  </Link>
                                  <span className="holding-sub">
                                    <span>
                                      {getSubtypeLabel(acct.subtype)} · {acct.currency} cash ·{' '}
                                    </span>
                                    <Link
                                      to={buildTransactionsHref({ accountId: acct.id })}
                                      className="inline-jump-link"
                                      title={`View transactions in ${acct.name}`}
                                    >
                                      Transactions ↗
                                    </Link>
                                  </span>
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.shares ? (
                              <td className="num text-muted">—</td>
                            ) : null}
                            {visibleHoldingColumns.avgCost ? (
                              <td className="num text-muted">—</td>
                            ) : null}
                            {visibleHoldingColumns.livePrice ? (
                              <td className="num text-muted">
                                {acct.currency === 'USD' ? (
                                  <Link
                                    to={buildSettingsHref({ section: 'fx' })}
                                    className="inline-jump-link"
                                    title="Adjust FX rate in Settings"
                                  >
                                    FX {data.fxRate.toFixed(4)} ↗
                                  </Link>
                                ) : (
                                  '1.00'
                                )}
                              </td>
                            ) : null}
                            {visibleHoldingColumns.dayChange ? (
                              <td className="num text-muted">—</td>
                            ) : null}
                            {visibleHoldingColumns.marketValue ? (
                              <td className="num">
                                <div className="holding-stack-num">
                                  <MoneyText amount={acct.cashBalanceCad} currency="CAD" />
                                  {acct.currency === 'USD' ? (
                                    <span className="holding-sub-num">
                                      <MoneyText
                                        amount={acct.balance}
                                        currency="USD"
                                        showCurrencyCode
                                      />
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                            ) : null}
                            {visibleHoldingColumns.unrealizedGl ? (
                              <td className="num text-muted">—</td>
                            ) : null}
                            {visibleHoldingColumns.weightTarget ? (
                              <td className="num">
                                <span className="tabular-nums text-secondary">
                                  {formatPct(weightPct, false, 1)}
                                </span>
                              </td>
                            ) : null}
                            <td className="num">
                              {!isHouseholdView ? (
                                <div className="table-row-actions">
                                  {acct.cashBalanceCad > 0 ? (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() =>
                                        jumpToRebalance(acct.id, undefined, acct.cashBalanceCad)
                                      }
                                      title={`Deploy ${acct.name} cash in Rebalancer`}
                                    >
                                      Deploy
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() =>
                                      openAddHoldingModal({ id: acct.id, currency: acct.currency })
                                    }
                                    title={`Add holding to ${acct.name}`}
                                  >
                                    + Holding
                                  </button>
                                </div>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </>
                  ) : null}

                  <tr className="portfolio-total-row">
                    <td colSpan={leadingTotalColSpan}>
                      {!hasActiveHoldingFilters
                        ? 'Total Portfolio (Holdings + Cash)'
                        : 'Filtered Holdings Total'}
                    </td>
                    {visibleHoldingColumns.dayChange ? (
                      <td className="num">
                        <MoneyText
                          amount={filteredHoldings.reduce(
                            (s, h) => s + getHoldingDayChangeCad(h, data.fxRate),
                            0,
                          )}
                          currency="CAD"
                          signed
                          colorize
                        />
                      </td>
                    ) : null}
                    {visibleHoldingColumns.marketValue ? (
                      <td className="num">
                        <MoneyText
                          amount={
                            !hasActiveHoldingFilters
                              ? data.totalPortfolioCad
                              : filteredHoldings.reduce((s, h) => s + h.marketValueCad, 0) +
                                filteredCashAccounts.reduce((s, a) => s + a.cashBalanceCad, 0)
                          }
                          currency="CAD"
                        />
                      </td>
                    ) : null}
                    {visibleHoldingColumns.unrealizedGl ? (
                      <td className="num">
                        <MoneyText
                          amount={filteredHoldings.reduce((s, h) => s + h.unrealizedGainCad, 0)}
                          currency="CAD"
                          signed
                          colorize
                        />
                      </td>
                    ) : null}
                    {visibleHoldingColumns.weightTarget ? (
                      <td className="num tabular-nums">
                        {!hasActiveHoldingFilters
                          ? '100.0%'
                          : formatPct(
                              data.totalPortfolioCad > 0
                                ? ((filteredHoldings.reduce((s, h) => s + h.marketValueCad, 0) +
                                    filteredCashAccounts.reduce((s, a) => s + a.cashBalanceCad, 0)) /
                                    data.totalPortfolioCad) *
                                    100
                                : 0,
                              false,
                              1,
                            )}
                      </td>
                    ) : null}
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list">
              {filteredHoldings.length === 0 ? (
                <div className="text-center text-secondary" style={{ padding: 20 }}>
                  <span>No holdings match the active filter view. </span>
                  {hasActiveHoldingFilters ? (
                    <button
                      type="button"
                      className="inline-jump-link"
                      onClick={clearAllHoldingFilters}
                    >
                      Clear filters
                    </button>
                  ) : null}
                </div>
              ) : (
                filteredHoldings.map((h) => {
                  const isExpanded = expandedHoldingId === h.id;
                  const { planBadge, alertBadge } = getSymbolPlanAlertMeta(
                    h.symbol,
                    h.currentPrice,
                    h.currency,
                    plansBySymbol,
                    alertsBySymbol,
                  );
                  const dayTone =
                    h.dayChangePct > 0
                      ? 'text-positive'
                      : h.dayChangePct < 0
                        ? 'text-negative'
                        : 'is-zero';
                  const glTone =
                    h.unrealizedGainCad > 0
                      ? 'text-positive'
                      : h.unrealizedGainCad < 0
                        ? 'text-negative'
                        : 'text-muted';
                  const dayChangePerShare =
                    h.previousClose > 0 ? h.currentPrice - h.previousClose : 0;
                  const dayChangeTotal = dayChangePerShare * h.quantity;
                  const dayChangeTotalCad =
                    h.currency === 'USD' ? dayChangeTotal * data.fxRate : dayChangeTotal;

                  return (
                    <div
                      key={h.id}
                      id={`holding-mobile-${h.id}`}
                      className={`mobile-list-row${isExpanded ? ' is-expanded' : ''}`}
                    >
                      <div
                        className="mobile-list-top mobile-list-top--expandable"
                        onClick={() =>
                          setExpandedHoldingId((prev) => (prev === h.id ? null : h.id))
                        }
                      >
                        <div className="mobile-list-main">
                          <div className="mobile-list-title holding-mobile-title-row">
                            <button
                              type="button"
                              className="holding-mobile-chevron-btn"
                              aria-label={isExpanded ? `Collapse ${h.symbol}` : `Expand ${h.symbol}`}
                              aria-expanded={isExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedHoldingId((prev) => (prev === h.id ? null : h.id));
                              }}
                            >
                              {isExpanded ? (
                                <ChevronDown size={14} aria-hidden="true" />
                              ) : (
                                <ChevronRight size={14} aria-hidden="true" />
                              )}
                            </button>
                            <Link
                              to={buildStocksHref({ symbol: h.symbol })}
                              className="holding-ticker holding-ticker-link"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {h.symbol}
                            </Link>
                            <span style={{ fontWeight: 500 }}>{h.name}</span>
                            {planBadge ? (
                              <StatusBadge
                                tone={planBadge.tone}
                                label={planBadge.label}
                                to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : null}
                            {alertBadge ? (
                              <StatusBadge
                                tone={alertBadge.tone}
                                label={alertBadge.label}
                                to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : null}
                          </div>
                          <div className="mobile-list-subtitle">
                            <button
                              type="button"
                              className="holding-filter-link"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleHoldingFilter('accountId', h.accountId);
                              }}
                            >
                              {h.accountName}
                            </button>
                            <Link
                              to={buildAccountsHref({ accountId: h.accountId })}
                              className="inline-jump-icon"
                              onClick={(e) => e.stopPropagation()}
                              aria-label={`Open ${h.accountName} in Accounts`}
                            >
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </Link>
                            <span>
                              {' '}
                              · {formatNumber(h.quantity, h.quantity % 1 === 0 ? 0 : 4)} sh @{' '}
                              <MoneyText amount={h.currentPrice} currency={h.currency} />
                            </span>
                          </div>
                        </div>
                        <div className="mobile-list-amount">
                          <div style={{ fontWeight: 600 }}>
                            <MoneyText amount={h.marketValueCad} currency="CAD" />
                          </div>
                          <div className="tabular-nums" style={{ fontSize: '0.73rem' }}>
                            <span className="text-muted">Today: </span>
                            <MoneyText
                              amount={dayChangeTotalCad}
                              currency="CAD"
                              signed
                              colorize
                            />{' '}
                            <span className={dayTone}>({formatPct(h.dayChangePct, true, 2)})</span>
                          </div>
                          <div className={`tabular-nums ${glTone}`} style={{ fontSize: '0.73rem' }}>
                            <span className="text-muted">Total: </span>
                            <MoneyText
                              amount={h.unrealizedGainCad}
                              currency="CAD"
                              signed
                              colorize
                            />{' '}
                            ({formatPct(h.unrealizedGainPct, true, 1)})
                          </div>
                        </div>
                      </div>
                      <div className="mobile-list-bottom">
                        <div className="mobile-list-meta">
                          <button
                            type="button"
                            className="holding-filter-link"
                            onClick={() => toggleHoldingFilter('assetClass', h.assetClass)}
                          >
                            {getAssetClassLabel(h.assetClass)}
                          </button>
                          <span>·</span>
                          <span>Weight {formatPct(h.actualWeight, false, 1)}</span>
                          <span>·</span>
                          {isHouseholdView ? (
                            <span>Target {formatPct(h.targetWeight, false, 1)}</span>
                          ) : (
                            <button
                              type="button"
                              className="holding-filter-link"
                              onClick={() => {
                                setExpandedHoldingId(h.id);
                                setInlineTargetId(h.id);
                                setInlineTargetValue(String(Math.round(h.targetWeight * 100) / 100));
                              }}
                            >
                              Target {formatPct(h.targetWeight, false, 1)}
                            </button>
                          )}
                        </div>
                        {!isHouseholdView ? (
                          <div className="mobile-list-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              onClick={() => openEditHoldingModal(h)}
                              aria-label={`Edit ${h.symbol}`}
                            >
                              <Edit3 size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              onClick={() => setDeleteTarget(h)}
                              aria-label={`Delete ${h.symbol}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {isExpanded ? (
                        <div className="holding-mobile-detail">
                          {inlineTargetId === h.id ? (
                            <div className="inline-target-edit">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.1"
                                className="input input-sm tabular-nums inline-target-input"
                                aria-label={`Target weight for ${h.symbol}`}
                                value={inlineTargetValue}
                                onChange={(e) => setInlineTargetValue(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={savingInlineTarget}
                                onClick={() => void handleInlineTargetSave(h.id)}
                              >
                                Save Target
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setInlineTargetId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : null}
                          <div className="holding-detail-panel">
                            <div className="holding-detail-stat">
                              <span className="holding-detail-label">Previous Close</span>
                              <span className="holding-detail-value tabular-nums">
                                <MoneyText amount={h.previousClose} currency={h.currency} />
                              </span>
                            </div>
                            <div className="holding-detail-stat">
                              <span className="holding-detail-label">Day Change (CAD)</span>
                              <span className="holding-detail-value tabular-nums">
                                <MoneyText amount={dayChangeTotalCad} currency="CAD" signed colorize />{' '}
                                <span className={`holding-detail-sub ${dayTone}`}>
                                  ({formatPct(h.dayChangePct, true, 2)})
                                </span>
                              </span>
                            </div>
                          </div>
                          <div className="holding-detail-actions">
                            <Link
                              to={buildStocksHref({ symbol: h.symbol })}
                              className="btn btn-secondary btn-sm"
                            >
                              Open in Stocks
                            </Link>
                            <Link
                              to={buildStocksHref({ symbol: h.symbol, tab: 'plan' })}
                              className="btn btn-secondary btn-sm"
                            >
                              Plan &amp; Alerts
                            </Link>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() =>
                                jumpToActivity({ search: h.symbol, accountId: h.accountId })
                              }
                            >
                              Activity
                            </button>
                            <Link
                              to={buildAccountsHref({ accountId: h.accountId })}
                              className="btn btn-secondary btn-sm"
                            >
                              Account
                            </Link>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => jumpToRebalance(h.accountId, h.symbol)}
                            >
                              Rebalance
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}

              {filteredCashAccounts.map((acct) => (
                <div key={acct.id} className="mobile-list-row">
                  <div className="mobile-list-top">
                    <div className="mobile-list-main">
                      <div className="mobile-list-title">
                        <span className="holding-ticker">CASH</span>{' '}
                        <Link
                          to={buildAccountsHref({ accountId: acct.id })}
                          className="holding-ticker-link"
                          style={{ fontWeight: 500 }}
                        >
                          {acct.name}
                        </Link>
                      </div>
                      <div className="mobile-list-subtitle">
                        {getSubtypeLabel(acct.subtype)} · {acct.currency} uninvested cash ·{' '}
                        <Link
                          to={buildTransactionsHref({ accountId: acct.id })}
                          className="inline-jump-link"
                        >
                          Transactions ↗
                        </Link>
                      </div>
                    </div>
                    <div className="mobile-list-amount">
                      <div style={{ fontWeight: 600 }}>
                        <MoneyText amount={acct.cashBalanceCad} currency="CAD" />
                      </div>
                    </div>
                  </div>
                  <div className="mobile-list-bottom">
                    <div className="mobile-list-meta">
                      {acct.currency === 'USD' ? (
                        <Link to={buildSettingsHref({ section: 'fx' })} className="inline-jump-link">
                          FX {data.fxRate.toFixed(4)} ↗
                        </Link>
                      ) : (
                        <span>CAD Cash</span>
                      )}
                    </div>
                    {!isHouseholdView ? (
                      <div className="mobile-list-actions">
                        {acct.cashBalanceCad > 0 ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => jumpToRebalance(acct.id, undefined, acct.cashBalanceCad)}
                          >
                            Deploy
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            openAddHoldingModal({ id: acct.id, currency: acct.currency })
                          }
                        >
                          + Holding
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Target Allocation & Rebalancing Calculator */}
          {!isHouseholdView && hasHoldings && liveRebalancePlan ? (
            <section id="rebalance-section" className="card">
              <div className="card-header chart-card-header">
                <div>
                  <h2 className="card-title">Target Allocation &amp; Rebalancing Calculator</h2>
                  <p className="card-subtitle">
                    Deploy new CAD cash toward underweight ETFs &amp; equities or compute full rebalance trades.
                  </p>
                </div>

                <div className="row-sm row-wrap">
                  {data.investmentAccounts.length > 1 ? (
                    <select
                      className="select select-sm rebalance-account-select"
                      aria-label="Scope rebalance to account"
                      value={effectiveRebalanceAccountId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setServerRebalancePlan(null);
                        updateUrlParams((next) => {
                          if (nextId === 'ALL') next.delete('rebalanceAccountId');
                          else next.set('rebalanceAccountId', nextId);
                        });
                      }}
                    >
                      <option value="ALL">All Accounts</option>
                      {data.investmentAccounts.map((acct) => (
                        <option key={acct.id} value={acct.id}>
                          {acct.name} ({acct.currency})
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <StatusBadge
                    dot
                    tone={isTargetSumValid ? 'positive' : 'warning'}
                    label={
                      isTargetSumValid
                        ? `Target Sum: ${targetWeightSum.toFixed(1)}%`
                        : `Target Sum: ${targetWeightSum.toFixed(1)}% (must equal 100%)`
                    }
                  />
                  {!isTargetSumValid && targetWeightSum > 0 ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={handleNormalizeTargetWeights}
                    >
                      Normalize to 100%
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="card-body">
                <div className="rebalance-preset-bar">
                  <span className="rebalance-preset-label">Target Presets</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleApplyTargetPreset('equal')}
                  >
                    Equal Weight
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleApplyTargetPreset('current')}
                  >
                    Match Current
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleApplyTargetPreset('clear')}
                  >
                    Clear
                  </button>
                </div>

                <div className="rebalance-controls">
                  <div className="rebalance-control-group">
                    <div className="field rebalance-cash-field">
                      <label htmlFor="rebalance-cash-input" className="field-label">
                        New Cash Contribution
                      </label>
                      <div className={`input-group${cashInputFlash ? ' is-flashing' : ''}`}>
                        <span className="input-group-addon">$</span>
                        <input
                          id="rebalance-cash-input"
                          type="number"
                          min="0"
                          step="50"
                          className={`input input-sm tabular-nums${
                            cashInputFlash ? ' is-flashing' : ''
                          }`}
                          value={contributionInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            lastSyncedContribRef.current = val;
                            setContributionInput(val);
                            setServerRebalancePlan(null);
                            updateUrlParams((next) => {
                              if (!val || val === '1000') next.delete('rebalanceContribution');
                              else next.set('rebalanceContribution', val);
                            });
                          }}
                        />
                        <span className="input-group-addon">CAD</span>
                      </div>
                    </div>

                    <div className="rebalance-presets">
                      {[500, 1000, 2500].map((preset) => {
                        const isActive = Number(contributionInput) === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            className={`btn btn-sm rebalance-preset-btn ${
                              isActive ? 'btn-secondary is-active' : 'btn-ghost'
                            }`}
                            aria-pressed={isActive}
                            onClick={() => {
                              const val = String(preset);
                              lastSyncedContribRef.current = val;
                              setContributionInput(val);
                              setServerRebalancePlan(null);
                              triggerCashInputFlash();
                              updateUrlParams((next) => {
                                if (preset === 1000) next.delete('rebalanceContribution');
                                else next.set('rebalanceContribution', val);
                              });
                            }}
                          >
                            <MoneyText amount={preset} currency="CAD" decimals={0} />
                          </button>
                        );
                      })}
                      {scopedCashCad > 0 ? (
                        <button
                          type="button"
                          className={`btn btn-sm rebalance-preset-btn ${
                            Number(contributionInput) === Math.round(scopedCashCad)
                              ? 'btn-secondary is-active'
                              : 'btn-ghost'
                          }`}
                          aria-pressed={Number(contributionInput) === Math.round(scopedCashCad)}
                          onClick={() => {
                            const val = String(Math.round(scopedCashCad));
                            lastSyncedContribRef.current = val;
                            setContributionInput(val);
                            setServerRebalancePlan(null);
                            triggerCashInputFlash();
                            updateUrlParams((next) => {
                              next.set('rebalanceContribution', val);
                            });
                          }}
                        >
                          <span>
                            Use Cash (<MoneyText amount={scopedCashCad} currency="CAD" decimals={0} />)
                          </span>
                        </button>
                      ) : null}
                    </div>

                    <div className="field">
                      <span className="field-label">Rebalance Mode</span>
                      <SegmentedControl
                        size="sm"
                        ariaLabel="Rebalance mode"
                        options={REBALANCE_MODE_OPTIONS}
                        value={rebalanceMode}
                        onChange={(nextMode) => {
                          setServerRebalancePlan(null);
                          updateUrlParams((next) => {
                            if (nextMode === 'buy_only') next.delete('rebalanceMode');
                            else next.set('rebalanceMode', nextMode);
                          });
                        }}
                      />
                    </div>
                  </div>

                  <div className="rebalance-actions-group">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={!isTargetSumValid || savingWeights || !weightsDirty}
                      onClick={() => {
                        void handleSaveTargetWeights();
                      }}
                    >
                      <Scale size={14} />
                      <span>{savingWeights ? 'Saving…' : 'Save Target Weights'}</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!isTargetSumValid || calculatingTrades}
                      onClick={() => {
                        void handleCalculateTrades();
                      }}
                    >
                      <Calculator size={14} />
                      <span>{calculatingTrades ? 'Calculating…' : 'Calculate Trades'}</span>
                    </button>
                  </div>
                </div>

                {rebalanceRoomWarning ? (
                  <div className="rebalance-room-warning" role="alert">
                    <span>
                      New contribution exceeds remaining {rebalanceRoomWarning.label} room (
                      {formatCurrency(Math.max(0, rebalanceRoomWarning.remainingRoom), 'CAD')} left;{' '}
                      {formatCurrency(rebalanceRoomWarning.excessCad, 'CAD')} over). If deploying cash
                      already inside this account, no new contribution room is used.
                    </span>
                    <button
                      type="button"
                      className="inline-jump-link"
                      onClick={() =>
                        jumpToLowerTab('contribution', {
                          scrollTargetId: `contribution-room-card-${rebalanceRoomWarning.accountType}`,
                        })
                      }
                    >
                      Check {rebalanceRoomWarning.label} Room →
                    </button>
                  </div>
                ) : null}

                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Ticker</th>
                        <th className="num">Current Value</th>
                        <th className="num">Current %</th>
                        <th className="num">Target Weight %</th>
                        <th className="num">Drift</th>
                        <th>Action</th>
                        <th className="num">Trade Amount (CAD)</th>
                        <th className="num">Est. Shares</th>
                      </tr>
                    </thead>
                    <tbody>
                      {liveRebalancePlan.suggestions.map((s) => {
                        const badgeTone: StatusTone =
                          s.action === 'buy'
                            ? 'positive'
                            : s.action === 'sell'
                              ? 'negative'
                              : 'neutral';
                        const driftClass =
                          s.driftPct > 0.5
                            ? 'text-warning'
                            : s.driftPct < -0.5
                              ? 'text-positive'
                              : 'text-muted';
                        const { planBadge, alertBadge } = getSymbolPlanAlertMeta(
                          s.symbol,
                          s.currentPrice,
                          s.currency,
                          plansBySymbol,
                          alertsBySymbol,
                        );

                        return (
                          <tr
                            key={s.symbol}
                            id={`rebalance-row-${s.symbol.trim().toUpperCase()}`}
                          >
                            <td>
                              <div className="holding-symbol-cell">
                                <span className="holding-ticker-line">
                                  <Link
                                    to={buildStocksHref({ symbol: s.symbol })}
                                    className="holding-ticker holding-ticker-link"
                                    title={`Open ${s.symbol} in Stocks`}
                                  >
                                    {s.symbol}
                                  </Link>
                                  {planBadge ? (
                                    <StatusBadge
                                      tone={planBadge.tone}
                                      label={planBadge.label}
                                      to={buildStocksHref({ symbol: s.symbol, tab: 'plan' })}
                                      title={`View ${s.symbol} plan targets`}
                                    />
                                  ) : null}
                                  {alertBadge ? (
                                    <StatusBadge
                                      tone={alertBadge.tone}
                                      label={alertBadge.label}
                                      to={buildStocksHref({ symbol: s.symbol, tab: 'plan' })}
                                      title={`View ${s.symbol} price alerts`}
                                    />
                                  ) : null}
                                </span>
                                <span className="holding-meta-line">
                                  {s.name} ·{' '}
                                  <MoneyText amount={s.currentPrice} currency={s.currency} />{' '}
                                  {s.currency}
                                </span>
                              </div>
                            </td>
                            <td className="num">
                              <MoneyText amount={s.currentValueCad} currency="CAD" />
                            </td>
                            <td className="num tabular-nums">
                              {formatPct(s.currentWeightPct, false, 1)}
                            </td>
                            <td className="num">
                              {(() => {
                                const savedW = savedTargetWeightMap.get(s.symbol);
                                const draftRaw = Number(draftTargetWeights[s.symbol] ?? savedW ?? 0);
                                const isWeightDirty =
                                  savedW !== undefined && Math.abs(draftRaw - savedW) > 0.01;
                                return (
                                  <div
                                    className={`target-weight-input-wrap${
                                      isWeightDirty ? ' is-dirty' : ''
                                    }`}
                                  >
                                    <div
                                      className={`input-group${
                                        isWeightDirty ? ' is-dirty' : ''
                                      }`}
                                    >
                                      <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        step="0.5"
                                        aria-label={`Target weight percentage for ${s.symbol}`}
                                        className={`input input-sm target-weight-input${
                                          isWeightDirty ? ' is-dirty' : ''
                                        }`}
                                        value={draftTargetWeights[s.symbol] ?? '0'}
                                        onChange={(e) => {
                                          setDraftTargetWeights((prev) => ({
                                            ...prev,
                                            [s.symbol]: e.target.value,
                                          }));
                                          setWeightsDirty(true);
                                          setServerRebalancePlan(null);
                                        }}
                                      />
                                      <span className="input-group-addon">%</span>
                                    </div>
                                  </div>
                                );
                              })()}
                            </td>
                            <td
                              className={`num tabular-nums rebalance-live-cell ${
                                isTargetSumValid ? driftClass : 'text-muted'
                              }`}
                            >
                              <span
                                key={`drift-${s.symbol}-${s.driftPct.toFixed(1)}`}
                                className="rebalance-live-value"
                              >
                                {isTargetSumValid ? formatPct(s.driftPct, true, 1) : '—'}
                              </span>
                            </td>
                            <td className="rebalance-live-cell">
                              {isTargetSumValid ? (
                                <span
                                  key={`action-${s.symbol}-${s.action}`}
                                  className="rebalance-live-badge"
                                >
                                  <StatusBadge
                                    tone={badgeTone}
                                    label={s.action.toUpperCase()}
                                    to={buildStocksHref({ symbol: s.symbol, tab: 'plan' })}
                                    title={`Open ${s.symbol} plan & targets in Stocks`}
                                  />
                                </span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td className="num rebalance-live-cell">
                              {!isTargetSumValid || s.action === 'hold' ? (
                                <span className="text-muted">—</span>
                              ) : (
                                <span
                                  key={`amt-${s.symbol}-${Math.round(s.amountCad)}`}
                                  className="rebalance-live-value"
                                >
                                  <MoneyText amount={s.amountCad} currency="CAD" />
                                </span>
                              )}
                            </td>
                            <td className="num tabular-nums rebalance-live-cell">
                              {!isTargetSumValid || s.action === 'hold' ? (
                                <span className="text-muted">—</span>
                              ) : (
                                <span
                                  key={`sh-${s.symbol}-${s.estimatedShares.toFixed(2)}`}
                                  className="rebalance-live-value"
                                >
                                  {`${formatNumber(s.estimatedShares, 2)} sh`}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="rebalance-summary-bar">
                  <div className="rebalance-summary-stats">
                    <span className="rebalance-summary-item">
                      <span className="text-secondary">Holdings After Contribution:</span>
                      <strong>
                        <MoneyText
                          amount={liveRebalancePlan.totalPortfolioAfterContributionCad}
                          currency="CAD"
                        />
                      </strong>
                    </span>
                    <span className="rebalance-summary-item">
                      <span className="text-secondary">Total Buys:</span>
                      <strong className={isTargetSumValid ? 'text-positive' : 'text-muted'}>
                        {isTargetSumValid ? (
                          <MoneyText
                            amount={liveRebalancePlan.suggestions
                              .filter((s) => s.action === 'buy')
                              .reduce((sum, s) => sum + s.amountCad, 0)}
                            currency="CAD"
                          />
                        ) : (
                          '—'
                        )}
                      </strong>
                    </span>
                    {rebalanceMode === 'full' ? (
                      <span className="rebalance-summary-item">
                        <span className="text-secondary">Total Sells:</span>
                        <strong className={isTargetSumValid ? 'text-negative' : 'text-muted'}>
                          {isTargetSumValid ? (
                            <MoneyText
                              amount={liveRebalancePlan.suggestions
                                .filter((s) => s.action === 'sell')
                                .reduce((sum, s) => sum + s.amountCad, 0)}
                              currency="CAD"
                            />
                          ) : (
                            '—'
                          )}
                        </strong>
                      </span>
                    ) : null}
                  </div>
                  {!isTargetSumValid ? (
                    <span className="text-warning" style={{ fontSize: '0.78125rem' }}>
                      Target weights must equal 100% (currently {targetWeightSum.toFixed(1)}%) to calculate rebalance trades.
                    </span>
                  ) : weightsDirty ? (
                    <span className="text-warning" style={{ fontSize: '0.78125rem' }}>
                      Unsaved target weight edits, previewing live via shared rebalance engine.
                    </span>
                  ) : null}
                </div>
              </div>
            </section>
          ) : null}

          {/* Lower Tabbed Section: Dividend Tracker | Contribution Room | Activity Log */}
          <section id="lower-section" className="card">
            <div className="card-header investments-lower-header">
              <div className="investments-lower-tabs" role="tablist" aria-label="Portfolio details tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'dividends'}
                  className={`lower-tab-btn${lowerTab === 'dividends' ? ' is-active' : ''}`}
                  onClick={() => {
                    skipNextTabScrollRef.current = true;
                    updateUrlParams((next) => {
                      next.delete('tab');
                    });
                  }}
                >
                  Dividend Tracker
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'contribution'}
                  className={`lower-tab-btn${lowerTab === 'contribution' ? ' is-active' : ''}`}
                  onClick={() => {
                    skipNextTabScrollRef.current = true;
                    updateUrlParams((next) => {
                      next.set('tab', 'contribution');
                    });
                  }}
                >
                  Contribution Room
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'activity'}
                  className={`lower-tab-btn${lowerTab === 'activity' ? ' is-active' : ''}`}
                  onClick={() => {
                    skipNextTabScrollRef.current = true;
                    updateUrlParams((next) => {
                      next.set('tab', 'activity');
                    });
                  }}
                >
                  Activity Log
                  <span className="lower-tab-count tabular-nums">{data.activities.length}</span>
                </button>
              </div>

              {lowerTab === 'dividends' && dividendSummary ? (
                <StatusBadge
                  tone="positive"
                  label={`Portfolio Yield ${formatPct(dividendSummary.portfolioYieldPct, false, 2)}`}
                />
              ) : lowerTab === 'contribution' ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingContributionRoom}
                  onClick={() => void handleSaveContributionRoom()}
                >
                  {savingContributionRoom ? 'Saving…' : 'Save Limits'}
                </button>
              ) : null}
            </div>

            {lowerTab === 'dividends' && dividendSummary ? (
              <div className="card-body dividend-layout">
                <div>
                  <div className="dividend-metrics-grid">
                    <div
                      className="dividend-stat-box dividend-stat-box--interactive"
                      role="button"
                      tabIndex={0}
                      onClick={() => jumpToActivity({ type: 'dividend' })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          jumpToActivity({ type: 'dividend' });
                        }
                      }}
                      title="Filter Activity Log to dividends"
                    >
                      <span className="micro-label">YTD Dividends</span>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.ytdDividendsCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">Recorded distributions YTD ↗</span>
                    </div>

                    <div
                      className="dividend-stat-box dividend-stat-box--interactive"
                      role="button"
                      tabIndex={0}
                      onClick={() => jumpToActivity({ type: 'dividend' })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          jumpToActivity({ type: 'dividend' });
                        }
                      }}
                      title="Filter Activity Log to dividends"
                    >
                      <span className="micro-label">Trailing 12 Months</span>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.trailing12mDividendsCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">
                        <MoneyText amount={dividendSummary.trailing12mDividendsCad / 12} currency="CAD" /> / mo avg
                      </span>
                    </div>

                    <div
                      className="dividend-stat-box dividend-stat-box--interactive"
                      role="button"
                      tabIndex={0}
                      onClick={() => scrollAndFlash('dividend-holdings-table')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          scrollAndFlash('dividend-holdings-table');
                        }
                      }}
                      title="View per-holding dividend schedule"
                    >
                      <div className="row-between">
                        <span className="micro-label">Forward Annual Est.</span>
                        <Link
                          to={buildPlannerHref()}
                          className="inline-jump-link"
                          data-no-blur-gate="true"
                          onClick={(e) => e.stopPropagation()}
                          title="Model retirement cashflow in Planner"
                        >
                          Planner ↗
                        </Link>
                      </div>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.estimatedAnnualDividendCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">
                        <MoneyText amount={dividendSummary.estimatedAnnualDividendCad / 12} currency="CAD" /> / mo run-rate
                      </span>
                    </div>

                    <div
                      className="dividend-stat-box dividend-stat-box--interactive"
                      role="button"
                      tabIndex={0}
                      onClick={() => scrollAndFlash('dividend-holdings-table')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          scrollAndFlash('dividend-holdings-table');
                        }
                      }}
                      title="View per-holding dividend yields"
                    >
                      <span className="micro-label">Forward Yield</span>
                      <div className="dividend-stat-value tabular-nums">
                        {formatPct(dividendSummary.portfolioYieldPct, false, 2)}
                      </div>
                      <span className="dividend-stat-note">On invested market value</span>
                    </div>
                  </div>

                  {dividendHoldings.length > 0 ? (
                    <div id="dividend-holdings-table" className="dividend-holdings-wrap">
                      <div className="micro-label" style={{ marginBottom: 8 }}>
                        Per-Holding Dividend Yield &amp; Annual Payout
                      </div>
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Symbol</th>
                              <th>Account</th>
                              <th className="num">Annual / Share</th>
                              <th className="num">Yield</th>
                              <th className="num">Est. Annual (CAD)</th>
                              <th className="num">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dividendHoldings.map((h) => (
                              <tr key={h.id}>
                                <td>
                                  <Link
                                    to={buildStocksHref({ symbol: h.symbol })}
                                    className="holding-ticker holding-ticker-link"
                                  >
                                    {h.symbol}
                                  </Link>
                                </td>
                                <td>
                                  <Link
                                    to={buildAccountsHref({ accountId: h.accountId })}
                                    className="inline-jump-link"
                                    title={`Open ${h.accountName} in Accounts`}
                                  >
                                    {h.accountName}
                                  </Link>
                                </td>
                                <td className="num">
                                  <MoneyText amount={h.annualDividendPerShare} currency={h.currency} />
                                </td>
                                <td className="num tabular-nums">
                                  {formatPct(
                                    h.marketValueCad > 0
                                      ? (h.estimatedAnnualDividendCad / h.marketValueCad) * 100
                                      : 0,
                                    false,
                                    2,
                                  )}
                                </td>
                                <td className="num">
                                  <MoneyText amount={h.estimatedAnnualDividendCad} currency="CAD" />
                                </td>
                                <td className="num">
                                  <div className="table-row-actions">
                                    {!isHouseholdView ? (
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={() => openEditHoldingModal(h)}
                                        title={`Edit ${h.symbol} annual dividend per share`}
                                      >
                                        Edit
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() =>
                                        jumpToActivity({
                                          type: 'dividend',
                                          search: h.symbol,
                                          accountId: h.accountId,
                                        })
                                      }
                                      title={`View ${h.symbol} dividend payouts`}
                                    >
                                      History
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : null}

                  {recentDividends.length > 0 ? (
                    <div className="dividend-recent-list">
                      <div className="micro-label" style={{ marginBottom: 8 }}>
                        Recent Distributions
                      </div>
                      <div className="list-rows">
                        {recentDividends.map((act) => (
                          <div
                            key={act.id}
                            className="list-row list-row--interactive"
                            role="button"
                            tabIndex={0}
                            onClick={() =>
                              jumpToActivity({
                                type: 'dividend',
                                search: act.symbol ?? undefined,
                                accountId: act.accountId,
                              })
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                jumpToActivity({
                                  type: 'dividend',
                                  search: act.symbol ?? undefined,
                                  accountId: act.accountId,
                                });
                              }
                            }}
                            title="Inspect in Activity Log"
                          >
                            <div className="stack-xs">
                              <span style={{ fontWeight: 500, fontSize: '0.84375rem' }}>
                                {act.symbol ? (
                                  <Link
                                    to={buildStocksHref({ symbol: act.symbol })}
                                    className="holding-ticker holding-ticker-link"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {act.symbol}
                                  </Link>
                                ) : (
                                  'Dividend'
                                )}{' '}
                                · {formatDate(act.date, 'medium')}
                              </span>
                              <span className="text-muted" style={{ fontSize: '0.8125rem' }}>
                                {act.description}
                              </span>
                            </div>
                            <MoneyText
                              amount={Math.abs(act.amount)}
                              currency={act.currency}
                              showCurrencyCode={act.currency === 'USD'}
                              signed
                              colorize
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div>
                  <div className="row-between" style={{ marginBottom: 12 }}>
                    <span className="micro-label">Monthly Dividend Cashflow (CAD)</span>
                    <span className="text-muted" style={{ fontSize: '0.8125rem' }}>
                      {dividendSummary.monthlyDividends.length} months tracked · click bar for log
                    </span>
                  </div>

                  {dividendSummary.monthlyDividends.length === 0 ? (
                    <EmptyState
                      compact
                      title="No dividend distributions recorded yet"
                      description="Import brokerage activity CSVs or sync SnapTrade to plot historical monthly dividend cashflows."
                      action={
                        <Link
                          to={buildAccountsHref({ tab: 'import' })}
                          className="btn btn-primary btn-sm"
                        >
                          Import NBDB CSV
                        </Link>
                      }
                      secondaryAction={
                        <Link
                          to={buildAccountsHref({ tab: 'sync' })}
                          className="btn btn-secondary btn-sm"
                        >
                          Sync SnapTrade
                        </Link>
                      }
                    />
                  ) : (
                    <div className="dividend-chart-wrap">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={dividendSummary.monthlyDividends}
                          margin={{ top: 8, right: 8, left: 0, bottom: 2 }}
                        >
                          <CartesianGrid stroke="var(--chart-grid)" vertical={true} syncWithTicks={true} strokeDasharray="3 4" />
                          <XAxis
                            dataKey="month"
                            tickFormatter={(val: string) => formatDate(val, 'short')}
                            stroke="var(--text-muted)"
                            tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                            tickLine={false}
                            axisLine={{ stroke: 'var(--border-hairline)' }}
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
                            width={58}
                          />
                          <Tooltip
                            content={<DividendTooltip />}
                            cursor={{ fill: 'var(--bg-subtle)', opacity: 0.6 }}
                          />
                          <Bar
                            dataKey="amountCad"
                            name="Dividends (CAD)"
                            fill="var(--chart-1)"
                            radius={[5, 5, 0, 0]}
                            maxBarSize={38}
                            isAnimationActive={false}
                            style={{ cursor: 'pointer' }}
                            onClick={(barItem) => {
                              const rec = barItem as unknown as {
                                month?: string;
                                payload?: { month?: string };
                              };
                              const month = rec?.month ?? rec?.payload?.month;
                              if (month && /^\d{4}-\d{2}$/.test(month)) {
                                jumpToActivity({ type: 'dividend', month });
                              }
                            }}
                          />
                          <Brush
                            dataKey="month"
                            height={22}
                            travellerWidth={8}
                            stroke="var(--accent-primary)"
                            fill="var(--bg-subtle)"
                            tickFormatter={(val: string) => formatDate(val, 'short')}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>
              </div>
            ) : lowerTab === 'contribution' ? (
              <div className="card-body">
                <div className="row-between row-wrap" style={{ marginBottom: 16, gap: 8 }}>
                  <p className="card-subtitle" style={{ margin: 0 }}>
                    {contributionRoom?.taxYear ?? new Date().getFullYear()} Canadian registered account
                    limits. YTD contributions are synced with Accounts &amp; Planner.
                  </p>
                  <Link
                    to={buildSettingsHref({ section: 'fhsa' })}
                    className="inline-jump-link"
                    title="Configure FHSA eligibility in Settings"
                  >
                    FHSA Eligibility in Settings ↗
                  </Link>
                </div>
                {!fhsaEligible ? (
                  <div className="contribution-fhsa-note">
                    <span>FHSA room is hidden because FHSA eligibility is turned off in Settings.</span>
                    <Link to={buildSettingsHref({ section: 'fhsa' })} className="inline-jump-link">
                      Update FHSA eligibility ↗
                    </Link>
                  </div>
                ) : null}
                <div className="contribution-room-grid">
                  {visibleRoomTypes.map((accountType) => {
                    const bucket = contributionRoom?.buckets.find((b) => b.accountType === accountType);
                    const draft = contributionDraft[accountType];
                    const annualLimit = Math.max(0, Number(draft.annualLimit) || 0);
                    const carryForward = Math.max(0, Number(draft.carryForwardRoom) || 0);
                    const totalRoom = annualLimit + carryForward;
                    const ytdContributed =
                      draft.ytdMode === 'manual'
                        ? Math.max(0, Number(draft.ytdContributions) || 0)
                        : (bucket?.ytdContributed ?? 0);
                    const remainingRoom = totalRoom - ytdContributed;
                    const utilPct =
                      totalRoom > 0 ? Math.min(100, (ytdContributed / totalRoom) * 100) : 0;
                    const isOver = remainingRoom < 0;
                    const label = accountType.toUpperCase();
                    const matchingAccountId =
                      bucket?.accountIds?.[0] ??
                      data.investmentAccounts.find((a) => a.subtype === accountType)?.id;

                    return (
                      <div
                        key={accountType}
                        id={`contribution-room-card-${accountType}`}
                        className="contribution-room-card"
                      >
                        <div className="row-between">
                          <button
                            type="button"
                            className="contribution-room-title contribution-room-title--btn"
                            onClick={() => {
                              updateUrlParams((next) => {
                                next.delete('accountId');
                                next.set('accountType', accountType);
                              });
                              scrollAndFlash('holdings-section');
                            }}
                            title={`Filter holdings by ${label} accounts`}
                          >
                            {label}
                          </button>
                          <StatusBadge
                            tone={isOver ? 'negative' : utilPct >= 90 ? 'warning' : 'positive'}
                            label={
                              isOver
                                ? `Over by ${formatCurrency(Math.abs(remainingRoom), 'CAD')}`
                                : `${formatCurrency(remainingRoom, 'CAD')} left`
                            }
                          />
                        </div>

                        <div className="contribution-progress-track" aria-label={`${label} contribution progress`}>
                          <div
                            className={`contribution-progress-fill${isOver ? ' is-over' : ''}`}
                            style={{ width: `${utilPct}%` }}
                          />
                        </div>

                        <div className="contribution-room-stats">
                          <button
                            type="button"
                            className="contribution-stat-row contribution-stat-row--interactive"
                            onClick={() =>
                              jumpToActivity({
                                type: 'deposit',
                                accountId:
                                  bucket?.accountIds && bucket.accountIds.length === 1
                                    ? bucket.accountIds[0]
                                    : undefined,
                              })
                            }
                            title={`View ${label} deposit entries in Activity Log`}
                          >
                            <span>YTD Contributed ({draft.ytdMode === 'manual' ? 'Manual' : 'Auto'})</span>
                            <MoneyText amount={ytdContributed} currency="CAD" />
                          </button>
                          {(bucket?.ytdWithdrawals ?? 0) > 0 ? (
                            <div className="contribution-stat-row">
                              <span>YTD Withdrawals</span>
                              <MoneyText amount={bucket?.ytdWithdrawals ?? 0} currency="CAD" />
                            </div>
                          ) : null}
                          <Link
                            to={buildAccountsHref({
                              section: 'rooms',
                              room: accountType,
                              hash: 'registered-rooms',
                            })}
                            className="contribution-stat-row contribution-stat-row--interactive contribution-stat-row--link"
                            title={`Edit ${label} CRA room in Accounts`}
                          >
                            <span>Total Room</span>
                            <span>
                              <MoneyText amount={totalRoom} currency="CAD" /> ↗
                            </span>
                          </Link>
                        </div>

                        <div className="contribution-ytd-mode-row">
                          <span className="field-label" style={{ margin: 0 }}>
                            YTD Tracking
                          </span>
                          <div className="contribution-ytd-toggle" role="group" aria-label={`${label} YTD mode`}>
                            <button
                              type="button"
                              className={`btn btn-sm ${draft.ytdMode === 'auto' ? 'btn-secondary' : 'btn-ghost'}`}
                              onClick={() =>
                                setContributionDraft((prev) => ({
                                  ...prev,
                                  [accountType]: {
                                    ...prev[accountType],
                                    ytdMode: 'auto',
                                  },
                                }))
                              }
                            >
                              Auto
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${draft.ytdMode === 'manual' ? 'btn-secondary' : 'btn-ghost'}`}
                              onClick={() =>
                                setContributionDraft((prev) => ({
                                  ...prev,
                                  [accountType]: {
                                    ...prev[accountType],
                                    ytdMode: 'manual',
                                  },
                                }))
                              }
                            >
                              Manual
                            </button>
                          </div>
                        </div>

                        {draft.ytdMode === 'manual' ? (
                          <label className="field">
                            <span className="field-label">Manual YTD Contributed (CAD)</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className="input input-sm tabular-nums"
                              value={draft.ytdContributions}
                              onChange={(e) =>
                                setContributionDraft((prev) => ({
                                  ...prev,
                                  [accountType]: {
                                    ...prev[accountType],
                                    ytdContributions: e.target.value,
                                  },
                                }))
                              }
                            />
                          </label>
                        ) : (
                          <span className="text-muted" style={{ fontSize: '0.75rem' }}>
                            Auto-summed from deposits:{' '}
                            <MoneyText
                              amount={bucket?.autoYtdContributions ?? bucket?.ytdContributed ?? 0}
                              currency="CAD"
                            />
                          </span>
                        )}

                        <div className="contribution-room-inputs">
                          <label className="field">
                            <span className="field-label">
                              {contributionRoom?.taxYear ?? new Date().getFullYear()} Limit (CAD)
                            </span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className="input input-sm tabular-nums"
                              value={draft.annualLimit}
                              onChange={(e) =>
                                setContributionDraft((prev) => ({
                                  ...prev,
                                  [accountType]: {
                                    ...prev[accountType],
                                    annualLimit: e.target.value,
                                  },
                                }))
                              }
                            />
                          </label>
                          <label className="field">
                            <span className="field-label">Carry-Forward (CAD)</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className="input input-sm tabular-nums"
                              value={draft.carryForwardRoom}
                              onChange={(e) =>
                                setContributionDraft((prev) => ({
                                  ...prev,
                                  [accountType]: {
                                    ...prev[accountType],
                                    carryForwardRoom: e.target.value,
                                  },
                                }))
                              }
                            />
                          </label>
                        </div>

                        <div className="contribution-room-footer">
                          {remainingRoom > 0 ? (
                            <button
                              type="button"
                              className="inline-jump-link"
                              onClick={() =>
                                jumpToRebalance(matchingAccountId ?? 'ALL', undefined, remainingRoom)
                              }
                            >
                              Deploy in Rebalancer →
                            </button>
                          ) : (
                            <span />
                          )}
                          <Link
                            to={buildPlannerHref({ focus: 'contributions' })}
                            className="inline-jump-link"
                          >
                            Plan in Planner ↗
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="card-body">
                <div className="activity-log-toolbar">
                  <div className="activity-search-wrap">
                    <Search size={15} className="activity-search-icon" aria-hidden="true" />
                    <input
                      type="text"
                      className="input input-sm activity-search-input"
                      placeholder="Search symbol, description, or account…"
                      aria-label="Search investment activities"
                      value={activitySearch}
                      onChange={(e) => {
                        const val = e.target.value;
                        lastSyncedActivitySearchRef.current = val;
                        setActivitySearch(val);
                        updateUrlParams((next) => {
                          if (val.trim()) next.set('activitySearch', val);
                          else next.delete('activitySearch');
                        });
                      }}
                    />
                  </div>

                  {data.investmentAccounts.length > 1 ? (
                    <select
                      className="select select-sm activity-account-select"
                      aria-label="Filter activities by account"
                      value={effectiveActivityAccountId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        updateUrlParams((next) => {
                          if (nextId === 'ALL') next.delete('activityAccountId');
                          else next.set('activityAccountId', nextId);
                        });
                      }}
                    >
                      <option value="ALL">All Accounts</option>
                      {data.investmentAccounts.map((acct) => (
                        <option key={acct.id} value={acct.id}>
                          {acct.name} ({acct.currency})
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {activityMonth ? (
                    <button
                      type="button"
                      className="holdings-filter-chip"
                      onClick={() =>
                        updateUrlParams((next) => {
                          next.delete('activityMonth');
                        })
                      }
                      title="Clear month filter"
                    >
                      <span>Month: {formatDate(activityMonth, 'month')}</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : null}

                  <div className="activity-filter-pills" role="group" aria-label="Filter activities by type">
                    {(
                      [
                        ['all', 'All'],
                        ['buy', 'Buy'],
                        ['sell', 'Sell'],
                        ['dividend', 'Dividend'],
                        ['interest', 'Interest'],
                        ['split', 'Split'],
                        ['deposit', 'Deposit'],
                        ['withdrawal', 'Withdrawal'],
                        ['fee', 'Fee'],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={`btn btn-sm ${
                          activityTypeFilter === value ? 'btn-secondary' : 'btn-ghost'
                        }`}
                        onClick={() => {
                          updateUrlParams((next) => {
                            if (value === 'all') next.delete('activityType');
                            else next.set('activityType', value);
                          });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredActivities.length === 0 ? (
                  <EmptyState
                    compact
                    title="No matching investment activities"
                    description="Try clearing the search query or selecting a different activity type."
                    action={
                      activitySearch ||
                      activityTypeFilter !== 'all' ||
                      effectiveActivityAccountId !== 'ALL' ||
                      activityMonth ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            lastSyncedActivitySearchRef.current = '';
                            setActivitySearch('');
                            updateUrlParams((next) => {
                              next.delete('activitySearch');
                              next.delete('activityType');
                              next.delete('activityAccountId');
                              next.delete('activityMonth');
                            });
                          }}
                        >
                          Clear filters
                        </button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Type</th>
                          <th>Symbol</th>
                          <th>Account</th>
                          <th>Description</th>
                          <th className="num">Qty</th>
                          <th className="num">Price</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredActivities.map((act) => {
                          const acctName =
                            act.accountName ?? accountMapById.get(act.accountId)?.name ?? 'Account';
                          const ledgerRange =
                            act.type === 'deposit' || act.type === 'withdrawal'
                              ? getMonthRangeForDate(act.date)
                              : null;
                          return (
                            <tr key={act.id}>
                              <td className="tabular-nums">{formatDate(act.date, 'medium')}</td>
                              <td>
                                <button
                                  type="button"
                                  className="activity-type-pill activity-type-pill--btn"
                                  onClick={() =>
                                    updateUrlParams((next) => {
                                      if (activityTypeFilter === act.type) next.delete('activityType');
                                      else next.set('activityType', act.type);
                                    })
                                  }
                                  title={`Filter by ${act.type}`}
                                >
                                  {act.type}
                                </button>
                              </td>
                              <td>
                                {act.symbol ? (
                                  <Link
                                    to={buildStocksHref({ symbol: act.symbol })}
                                    className="holding-ticker holding-ticker-link"
                                  >
                                    {act.symbol}
                                  </Link>
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </td>
                              <td>
                                <span className="activity-account-cell">
                                  <button
                                    type="button"
                                    className="holding-filter-link"
                                    onClick={() =>
                                      updateUrlParams((next) => {
                                        if (effectiveActivityAccountId === act.accountId) {
                                          next.delete('activityAccountId');
                                        } else {
                                          next.set('activityAccountId', act.accountId);
                                        }
                                      })
                                    }
                                    title={`Filter activities in ${acctName}`}
                                  >
                                    {acctName}
                                  </button>
                                  <Link
                                    to={buildAccountsHref({ accountId: act.accountId })}
                                    className="inline-jump-icon"
                                    aria-label={`Open ${acctName} in Accounts`}
                                    title={`Open ${acctName} in Accounts`}
                                  >
                                    <ArrowUpRight size={11} aria-hidden="true" />
                                  </Link>
                                </span>
                              </td>
                              <td className="activity-desc-cell">
                                <span>{act.description}</span>
                                {act.type === 'deposit' || act.type === 'withdrawal' ? (
                                  <>
                                    {' '}
                                    <Link
                                      to={buildTransactionsHref({
                                        accountId: act.accountId,
                                        ...(ledgerRange ?? {}),
                                        includeTransfers: true,
                                      })}
                                      className="inline-jump-link"
                                      title="Match corresponding transfer in Transactions ledger"
                                    >
                                      Match in Ledger ↗
                                    </Link>
                                  </>
                                ) : null}
                              </td>
                              <td className="num tabular-nums">
                                {act.quantity !== null
                                  ? formatNumber(act.quantity, act.quantity % 1 === 0 ? 0 : 4)
                                  : '—'}
                              </td>
                              <td className="num">
                                {act.price !== null ? (
                                  <MoneyText amount={act.price} currency={act.currency} />
                                ) : (
                                  <span className="text-muted">—</span>
                                )}
                              </td>
                              <td className="num">
                                <MoneyText
                                  amount={act.amount}
                                  currency={act.currency}
                                  showCurrencyCode={act.currency === 'USD'}
                                  signed={act.type === 'dividend' || act.type === 'deposit'}
                                  colorize={act.type === 'dividend' || act.type === 'deposit'}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>

          <CanadianTaxCard
            workspace={workspace}
            refreshKey={refreshKey}
            province={province}
            investmentAccounts={data.investmentAccounts}
            taxYear={urlTaxYear}
            onTaxYearChange={(yr) =>
              updateUrlParams((next) => {
                next.set('taxYear', String(yr));
              })
            }
            onJumpToActivity={(opts) => jumpToActivity(opts)}
          />
        </>
      ) : null}

      {/* Add / Edit Holding Modal */}

      <Modal
        open={holdingModalOpen}
        onClose={() => {
          if (!savingHolding) setHoldingModalOpen(false);
        }}
        title={editingHolding ? `Edit ${editingHolding.symbol}` : 'Add Portfolio Holding'}
        subtitle={
          editingHolding
            ? 'Update share count, average cost basis, target weight, or annual dividend per share.'
            : 'Record an equity, ETF, fixed-income, or cash-equivalent position in an investment account.'
        }
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingHolding}
              onClick={() => setHoldingModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="holding-modal-form"
              className="btn btn-primary"
              disabled={savingHolding}
            >
              {savingHolding
                ? 'Saving…'
                : editingHolding
                  ? 'Save Changes'
                  : 'Add Holding'}
            </button>
          </>
        }
      >
        <form id="holding-modal-form" className="holding-form-grid" onSubmit={(e) => void handleSaveHolding(e)}>
          {formError ? (
            <div className="holding-form-full field-error" role="alert">
              {formError}
            </div>
          ) : null}

          {!editingHolding && (data?.investmentAccounts.length ?? 0) === 0 ? (
            <div className="holding-form-full subtle-panel stack-sm">
              <span className="field-label">Create First Investment Account</span>
              <div className="holding-form-grid">
                <div className="field">
                  <label htmlFor="new-acct-name" className="field-label">
                    Account Name
                  </label>
                  <input
                    id="new-acct-name"
                    type="text"
                    className="input"
                    value={holdingForm.newAccountName}
                    onChange={(e) =>
                      setHoldingForm((prev) => ({
                        ...prev,
                        createNewAccount: true,
                        newAccountName: e.target.value,
                      }))
                    }
                    placeholder="NBDB TFSA"
                  />
                </div>
                <div className="field">
                  <label htmlFor="new-acct-subtype" className="field-label">
                    Account Type
                  </label>
                  <select
                    id="new-acct-subtype"
                    className="select"
                    value={holdingForm.newAccountSubtype}
                    onChange={(e) =>
                      setHoldingForm((prev) => ({
                        ...prev,
                        newAccountSubtype: e.target.value as AccountSubtype,
                      }))
                    }
                  >
                    <option value="tfsa">TFSA</option>
                    <option value="rrsp">RRSP</option>
                    <option value="fhsa">FHSA</option>
                    <option value="non_reg">Non-Registered</option>
                    <option value="resp">RESP</option>
                  </select>
                </div>
              </div>
            </div>
          ) : (
            <div className="field holding-form-full">
              <label htmlFor="holding-account" className="field-label">
                Investment Account
              </label>
              <select
                id="holding-account"
                className="select"
                value={holdingForm.accountId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const acct = data?.investmentAccounts.find((a) => a.id === nextId);
                  setHoldingForm((prev) => ({
                    ...prev,
                    accountId: nextId,
                    currency: acct ? acct.currency : prev.currency,
                  }));
                }}
              >
                {(data?.investmentAccounts ?? []).map((acct) => (
                  <option key={acct.id} value={acct.id}>
                    {acct.name} ({getSubtypeLabel(acct.subtype)} · {acct.currency})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="field">
            <label htmlFor="holding-symbol" className="field-label">
              Ticker Symbol
            </label>
            <input
              id="holding-symbol"
              type="text"
              className="input font-mono"
              value={holdingForm.symbol}
              onChange={(e) =>
                setHoldingForm((prev) => ({ ...prev, symbol: e.target.value.toUpperCase() }))
              }
              placeholder="XEQT.TO"
              required
            />
            <span className="field-hint">Use .TO for TSX tickers (e.g. XEQT.TO, VFV.TO)</span>
          </div>

          <div className="field">
            <label htmlFor="holding-currency" className="field-label">
              Currency
            </label>
            <select
              id="holding-currency"
              className="select"
              value={holdingForm.currency}
              onChange={(e) =>
                setHoldingForm((prev) => ({ ...prev, currency: e.target.value as Currency }))
              }
            >
              <option value="CAD">CAD</option>
              <option value="USD">USD</option>
            </select>
          </div>

          <div className="field holding-form-full">
            <label htmlFor="holding-name" className="field-label">
              Security Name
            </label>
            <input
              id="holding-name"
              type="text"
              className="input"
              value={holdingForm.name}
              onChange={(e) => setHoldingForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="iShares Core Equity ETF Portfolio"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="holding-qty" className="field-label">
              Shares Quantity
            </label>
            <input
              id="holding-qty"
              type="number"
              min="0"
              step="any"
              className="input tabular-nums"
              value={holdingForm.quantity}
              onChange={(e) => setHoldingForm((prev) => ({ ...prev, quantity: e.target.value }))}
              placeholder="100"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="holding-cost" className="field-label">
              Average Cost ({holdingForm.currency})
            </label>
            <input
              id="holding-cost"
              type="number"
              min="0"
              step="any"
              className="input tabular-nums"
              value={holdingForm.avgCost}
              onChange={(e) => setHoldingForm((prev) => ({ ...prev, avgCost: e.target.value }))}
              placeholder="34.50"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="holding-asset-class" className="field-label">
              Asset Class
            </label>
            <select
              id="holding-asset-class"
              className="select"
              value={holdingForm.assetClass}
              onChange={(e) =>
                setHoldingForm((prev) => ({
                  ...prev,
                  assetClass: e.target.value as HoldingAssetClass,
                }))
              }
            >
              <option value="equity">Equities</option>
              <option value="fixed_income">Fixed Income</option>
              <option value="cash_equiv">Cash &amp; Equivalents</option>
              <option value="reit">REITs</option>
              <option value="crypto">Crypto</option>
              <option value="other">Other</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="holding-geo" className="field-label">
              Geography
            </label>
            <select
              id="holding-geo"
              className="select"
              value={holdingForm.geography}
              onChange={(e) =>
                setHoldingForm((prev) => ({
                  ...prev,
                  geography: e.target.value as HoldingGeography,
                }))
              }
            >
              <option value="Canada">Canada</option>
              <option value="US">United States</option>
              <option value="International">International</option>
              <option value="Global">Global</option>
            </select>
          </div>

          <div className="field holding-form-full">
            <label htmlFor="holding-sector" className="field-label">
              Sector / Category
            </label>
            <input
              id="holding-sector"
              type="text"
              list="meridian-sector-suggestions"
              className="input"
              value={holdingForm.sector}
              onChange={(e) => setHoldingForm((prev) => ({ ...prev, sector: e.target.value }))}
              placeholder="Broad Market ETF"
            />
            <datalist id="meridian-sector-suggestions">
              {SECTOR_SUGGESTIONS.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>

          <div className="field">
            <label htmlFor="holding-target-weight" className="field-label">
              Target Weight (%)
            </label>
            <input
              id="holding-target-weight"
              type="number"
              min="0"
              max="100"
              step="0.5"
              className="input tabular-nums"
              value={holdingForm.targetWeight}
              onChange={(e) =>
                setHoldingForm((prev) => ({ ...prev, targetWeight: e.target.value }))
              }
            />
          </div>

          <div className="field">
            <label htmlFor="holding-div-per-share" className="field-label">
              Annual Dividend / Share ({holdingForm.currency})
            </label>
            <input
              id="holding-div-per-share"
              type="number"
              min="0"
              step="0.01"
              className="input tabular-nums"
              value={holdingForm.annualDividendPerShare}
              onChange={(e) =>
                setHoldingForm((prev) => ({
                  ...prev,
                  annualDividendPerShare: e.target.value,
                }))
              }
            />
          </div>
        </form>
      </Modal>

      {/* Delete Holding Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingHolding) setDeleteTarget(null);
        }}
        title="Remove Holding"
        subtitle="This removes the position from your local portfolio ledger."
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={deletingHolding}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deletingHolding}
              onClick={() => {
                void handleConfirmDeleteHolding();
              }}
            >
              {deletingHolding ? 'Removing…' : 'Remove Holding'}
            </button>
          </>
        }
      >
        {deleteTarget ? (
          <p style={{ fontSize: '0.9rem', lineHeight: 1.5 }}>
            Remove{' '}
            <strong className="tabular-nums">{deleteTarget.symbol}</strong> ({deleteTarget.name},{' '}
            <MoneyText amount={deleteTarget.marketValueCad} currency="CAD" />) from{' '}
            <strong>{deleteTarget.accountName}</strong>?
          </p>
        ) : null}
      </Modal>
    </div>
  );
}

export default InvestmentsPage;
