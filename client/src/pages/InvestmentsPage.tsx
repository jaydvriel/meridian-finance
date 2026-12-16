import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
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
  Calculator,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Trash2,
  TrendingUp,
  Upload,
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
  RebalanceCalculateResponse,
} from '@shared/types/api';
import type {
  AccountSubtype,
  Currency,
  EnrichedHolding,
  HoldingAssetClass,
  HoldingGeography,
  MarketQuote,
  TimeRange,
} from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import {
  DateRangePopover,
  EmptyState,
  InfoTooltip,
  InstitutionLinkButton,
  KpiCard,
  Modal,
  MoneyText,
  SegmentedControl,
  StatusBadge,
  PageBackButton,
  type SegmentedOption,
  type StatusTone,
} from '../components/ui';
import { CanadianTaxCard } from '../components/CanadianTaxCard';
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
import './InvestmentsPage.css';

type PerformanceMode = 'value' | 'benchmark';
type AllocationAngle = 'account' | 'currency' | 'asset' | 'sector' | 'holdings';
type RebalanceMode = 'buy_only' | 'full';
type HoldingsSortKey =
  | 'symbol'
  | 'quantity'
  | 'avgCost'
  | 'currentPrice'
  | 'marketValueCad'
  | 'unrealizedGainCad'
  | 'actualWeight';
type SortDirection = 'asc' | 'desc';
type LowerTab = 'dividends' | 'contribution' | 'activity';
type ActivityTypeFilter = 'all' | 'buy' | 'sell' | 'dividend' | 'deposit' | 'withdrawal' | 'fee';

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

const ALLOCATION_OPTIONS: ReadonlyArray<SegmentedOption<AllocationAngle>> = [
  { value: 'account', label: 'Account' },
  { value: 'currency', label: 'Currency' },
  { value: 'asset', label: 'Asset' },
  { value: 'sector', label: 'Sector' },
  { value: 'holdings', label: 'Holdings' },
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

function AllocationTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload as
    | { label?: string; detail?: string; valueCad?: number; pct?: number }
    | undefined;
  if (!item || typeof item.valueCad !== 'number') return null;

  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{item.label}</div>
      {item.detail ? (
        <div
          className="text-muted"
          style={{ fontSize: '0.75rem', marginTop: -4, marginBottom: 6 }}
        >
          {item.detail}
        </div>
      ) : null}
      <div className="chart-tooltip-rows">
        <div className="chart-tooltip-row">
          <span className="chart-tooltip-name">Value</span>
          <span className="chart-tooltip-val">
            <MoneyText amount={item.valueCad} currency="CAD" />
          </span>
        </div>
        <div className="chart-tooltip-row">
          <span className="chart-tooltip-name">Share</span>
          <span className="chart-tooltip-val tabular-nums">
            {formatPct(item.pct ?? 0, false, 1)}
          </span>
        </div>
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
  const { workspace, refreshKey, refreshAll, notify } = useApp();

  const [range, setRange] = useState<TimeRange>('1Y');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [perfMode, setPerfMode] = useState<PerformanceMode>('value');
  const [showSp500, setShowSp500] = useState<boolean>(true);
  const [showTsx, setShowTsx] = useState<boolean>(true);
  const [allocationAngle, setAllocationAngle] = useState<AllocationAngle>('account');
  const [expandedSliceKey, setExpandedSliceKey] = useState<string | null>(null);
  const [accountFilter, setAccountFilter] = useState<string>('ALL');

  const [data, setData] = useState<InvestmentsOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchingRange, setFetchingRange] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshingQuotes, setRefreshingQuotes] = useState<boolean>(false);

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
  const [contributionInput, setContributionInput] = useState<string>('1000');
  const [rebalanceMode, setRebalanceMode] = useState<RebalanceMode>('buy_only');
  const [rebalanceAccountId, setRebalanceAccountId] = useState<string>('ALL');
  const [draftTargetWeights, setDraftTargetWeights] = useState<Record<string, string>>({});
  const [weightsDirty, setWeightsDirty] = useState<boolean>(false);
  const [savingWeights, setSavingWeights] = useState<boolean>(false);
  const [calculatingTrades, setCalculatingTrades] = useState<boolean>(false);
  const [serverRebalancePlan, setServerRebalancePlan] =
    useState<RebalanceCalculateResponse | null>(null);

  // Holdings table sorting & inline target edit state
  const [holdingsSort, setHoldingsSort] = useState<{ key: HoldingsSortKey; dir: SortDirection }>({
    key: 'marketValueCad',
    dir: 'desc',
  });
  const [inlineTargetId, setInlineTargetId] = useState<string | null>(null);
  const [inlineTargetValue, setInlineTargetValue] = useState<string>('');
  const [savingInlineTarget, setSavingInlineTarget] = useState<boolean>(false);

  // Lower tabbed section state
  const [lowerTab, setLowerTab] = useState<LowerTab>('dividends');
  const [contributionRoom, setContributionRoom] = useState<ContributionRoomResponse | null>(null);
  const [contributionDraft, setContributionDraft] = useState<
    Record<'tfsa' | 'rrsp' | 'fhsa', { annualLimit: string; carryForwardRoom: string }>
  >({
    tfsa: { annualLimit: '7000', carryForwardRoom: '0' },
    rrsp: { annualLimit: '0', carryForwardRoom: '0' },
    fhsa: { annualLimit: '8000', carryForwardRoom: '0' },
  });
  const [savingContributionRoom, setSavingContributionRoom] = useState<boolean>(false);
  const [activitySearch, setActivitySearch] = useState<string>('');
  const [activityTypeFilter, setActivityTypeFilter] = useState<ActivityTypeFilter>('all');

  const overviewSeqRef = useRef(0);
  const loadOverview = useCallback(
    async (
      targetRange: TimeRange,
      isInitialOrWorkspaceSwitch: boolean,
      customRange?: { from?: string; to?: string },
    ) => {
      const seq = ++overviewSeqRef.current;
      if (isInitialOrWorkspaceSwitch) {
        setLoading(true);
      } else {
        setFetchingRange(true);
      }
      setError(null);

      try {
        const overview = await api.investments.overview(targetRange, customRange);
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
    [],
  );

  const loadContributionRoom = useCallback(async () => {
    try {
      const resp = await api.investments.getContributionRoom();
      setContributionRoom(resp);
      const nextDraft: Record<
        'tfsa' | 'rrsp' | 'fhsa',
        { annualLimit: string; carryForwardRoom: string }
      > = {
        tfsa: { annualLimit: '7000', carryForwardRoom: '0' },
        rrsp: { annualLimit: '0', carryForwardRoom: '0' },
        fhsa: { annualLimit: '8000', carryForwardRoom: '0' },
      };
      for (const b of resp.buckets) {
        nextDraft[b.accountType] = {
          annualLimit: String(b.annualLimit),
          carryForwardRoom: String(b.carryForwardRoom),
        };
      }
      setContributionDraft(nextDraft);
    } catch {
      // Non-blocking: lower tab gracefully shows fallback if unavailable
    }
  }, []);

  useEffect(() => {
    setAccountFilter('ALL');
    setRebalanceAccountId('ALL');
  }, [workspace]);

  useEffect(() => {
    if (
      data &&
      accountFilter !== 'ALL' &&
      !data.investmentAccounts.some((a) => a.id === accountFilter)
    ) {
      setAccountFilter('ALL');
    }
    if (
      data &&
      rebalanceAccountId !== 'ALL' &&
      !data.investmentAccounts.some((a) => a.id === rebalanceAccountId)
    ) {
      setRebalanceAccountId('ALL');
    }
  }, [data, accountFilter, rebalanceAccountId]);

  useEffect(() => {
    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
    void loadOverview(range, data === null, customRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customFrom, customTo, refreshKey, workspace]);

  useEffect(() => {
    void loadContributionRoom();
  }, [loadContributionRoom, refreshKey, workspace]);

  const rebalanceScopedHoldings = useMemo(() => {
    if (!data) return [];
    if (rebalanceAccountId === 'ALL') return data.holdings;
    return data.holdings.filter((h) => h.accountId === rebalanceAccountId);
  }, [data, rebalanceAccountId]);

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

    const topGainer =
      movers
        .filter((m) => m.dayChangeCad > 0.005)
        .sort((a, b) => b.dayChangeCad - a.dayChangeCad)[0] ?? null;
    const topDrag =
      movers
        .filter((m) => m.dayChangeCad < -0.005)
        .sort((a, b) => a.dayChangeCad - b.dayChangeCad)[0] ?? null;

    return { topGainer, topDrag };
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

  const filteredActivities = useMemo(() => {
    if (!data) return [];
    const q = activitySearch.trim().toLowerCase();
    return data.activities.filter((act) => {
      if (activityTypeFilter !== 'all' && act.type !== activityTypeFilter) return false;
      if (!q) return true;
      const hay = `${act.symbol ?? ''} ${act.description} ${act.type}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data, activitySearch, activityTypeFilter]);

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

  const effectiveAccountFilter = useMemo(() => {
    if (!data || accountFilter === 'ALL') return 'ALL';
    return data.investmentAccounts.some((a) => a.id === accountFilter) ? accountFilter : 'ALL';
  }, [data, accountFilter]);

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

  const filteredHoldings = useMemo(() => {
    if (!data) return [];
    const base =
      effectiveAccountFilter === 'ALL'
        ? data.holdings
        : data.holdings.filter((h) => h.accountId === effectiveAccountFilter);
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
        case 'marketValueCad':
          return (a.marketValueCad - b.marketValueCad) * mult;
        case 'unrealizedGainCad':
          return (a.unrealizedGainCad - b.unrealizedGainCad) * mult;
        case 'actualWeight':
          return (a.actualWeight - b.actualWeight) * mult;
      }
    });
  }, [data, effectiveAccountFilter, holdingsSort]);

  const filteredCashAccounts = useMemo(() => {
    if (!data) return [];
    if (effectiveAccountFilter === 'ALL') return data.investmentAccounts;
    return data.investmentAccounts.filter((a) => a.id === effectiveAccountFilter);
  }, [data, effectiveAccountFilter]);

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

  useEffect(() => {
    if (!dragState?.active) return;
    const handleWindowMouseUp = () => {
      setDragState(null);
    };
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [dragState?.active]);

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

  const openAddHoldingModal = () => {
    const accounts = data?.investmentAccounts ?? [];
    setEditingHolding(null);
    setFormError(null);
    setHoldingForm({
      ...DEFAULT_HOLDING_FORM,
      accountId: accounts[0]?.id ?? '',
      createNewAccount: accounts.length === 0,
      currency: accounts[0]?.currency ?? 'CAD',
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
      await refreshAll();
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
      await refreshAll();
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
      try {
        const calc = await api.investments.calculateRebalance({
          contributionCad: parsedContributionCad,
          allowSells: rebalanceMode === 'full',
          accountId: rebalanceAccountId === 'ALL' ? null : rebalanceAccountId,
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
      notify('Updated holding target weight', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update target weight', 'error');
    } finally {
      setSavingInlineTarget(false);
    }
  };

  const handleSaveContributionRoom = async () => {
    setSavingContributionRoom(true);
    try {
      const buckets: Array<{
        accountType: 'tfsa' | 'rrsp' | 'fhsa';
        annualLimit: number;
        carryForwardRoom: number;
      }> = (['tfsa', 'rrsp', 'fhsa'] as const).map((accountType) => ({
        accountType,
        annualLimit: Math.max(0, Number(contributionDraft[accountType].annualLimit) || 0),
        carryForwardRoom: Math.max(0, Number(contributionDraft[accountType].carryForwardRoom) || 0),
      }));
      const saved = await api.investments.saveContributionRoom({
        taxYear: contributionRoom?.taxYear,
        buckets,
      });
      setContributionRoom(saved);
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
        accountId: rebalanceAccountId === 'ALL' ? null : rebalanceAccountId,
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

          <InstitutionLinkButton
            links={resolveInstitutionLinks(data?.investmentAccounts ?? [], 'brokerage')}
            fallbackLabel="Open Brokerage"
            size="sm"
          />

          <button type="button" className="btn btn-primary btn-sm" onClick={openAddHoldingModal}>
            <Plus size={15} />
            <span>Add Holding</span>
          </button>
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <div className="page-title-row">
            <PageBackButton />
            <h1 className="page-title">Investments</h1>
          </div>
          <p className="page-subtitle">
            Portfolio holdings, S&amp;P 500 &amp; TSX benchmark performance, dividend yield, and rebalancing.
          </p>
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
                  void loadOverview(range, true);
                }}
              >
                Retry
              </button>
            }
          />
        </div>
      ) : data && !hasHoldings && !hasCashOrAccounts ? (
        <div className="card">
          <EmptyState
            icon={<TrendingUp size={22} />}
            title={
              workspace === 'live'
                ? 'Your live investment ledger has no holdings yet'
                : 'No holdings in this workspace'
            }
            description="Import your National Bank Direct Brokerage (NBDB) 15-column activity CSV, connect SnapTrade for live holdings sync, or enter a position manually."
            action={
              <div className="investments-empty-actions">
                <Link to="/accounts?tab=import" className="btn btn-primary">
                  <Upload size={15} />
                  <span>Import NBDB CSV</span>
                </Link>
                <Link to="/accounts?tab=sync" className="btn btn-secondary">
                  <RefreshCw size={15} />
                  <span>Sync SnapTrade</span>
                </Link>
                <button type="button" className="btn btn-secondary" onClick={openAddHoldingModal}>
                  <Plus size={15} />
                  <span>Add Manual Holding</span>
                </button>
              </div>
            }
          />
        </div>
      ) : data ? (
        <>
          {/* Today's Portfolio Change Strip */}
          <section className="portfolio-insights-strip" aria-label="Today's portfolio change">
            <div className="insight-pill-card">
              <span className="insight-label">Today&apos;s Change</span>
              <span className="insight-value tabular-nums">
                <MoneyText amount={data.dayChangeCad} currency="CAD" signed colorize />
                <span
                  className={`insight-sub-delta ${
                    data.dayChangePct > 0
                      ? 'text-positive'
                      : data.dayChangePct < 0
                        ? 'text-negative'
                        : 'text-muted'
                  }`}
                >
                  ({formatPct(data.dayChangePct, true, 2)})
                </span>
              </span>
            </div>

            <div className="insight-pill-card">
              <span className="insight-label">Portfolio Value</span>
              <span className="insight-value tabular-nums">
                <MoneyText amount={data.totalPortfolioCad} currency="CAD" />
              </span>
            </div>

            {todaySummary?.topGainer ? (
              <Link
                to={`/stocks?symbol=${encodeURIComponent(todaySummary.topGainer.symbol)}`}
                className="insight-pill-card insight-pill-link"
              >
                <span className="insight-label">Top Gainer Today</span>
                <span className="insight-value tabular-nums text-positive">
                  <span>{todaySummary.topGainer.symbol}</span>
                  <MoneyText
                    amount={todaySummary.topGainer.dayChangeCad}
                    currency="CAD"
                    signed
                  />
                  <span className="insight-sub-delta">
                    ({formatPct(todaySummary.topGainer.dayChangePct, true, 1)})
                  </span>
                </span>
              </Link>
            ) : (
              <div className="insight-pill-card">
                <span className="insight-label">Top Gainer Today</span>
                <span className="insight-value text-muted">—</span>
              </div>
            )}

            {todaySummary?.topDrag ? (
              <Link
                to={`/stocks?symbol=${encodeURIComponent(todaySummary.topDrag.symbol)}`}
                className="insight-pill-card insight-pill-link"
              >
                <span className="insight-label">Biggest Drag Today</span>
                <span className="insight-value tabular-nums text-negative">
                  <span>{todaySummary.topDrag.symbol}</span>
                  <MoneyText
                    amount={todaySummary.topDrag.dayChangeCad}
                    currency="CAD"
                    signed
                  />
                  <span className="insight-sub-delta">
                    ({formatPct(todaySummary.topDrag.dayChangePct, true, 1)})
                  </span>
                </span>
              </Link>
            ) : (
              <div className="insight-pill-card">
                <span className="insight-label">Biggest Drag Today</span>
                <span className="insight-value text-muted">—</span>
              </div>
            )}
          </section>

          {/* Performance Chart & Multi-Angle Allocation */}
          <section className="investments-top-grid">
            <div className="card">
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
                    onChange={setPerfMode}
                  />
                  <div className="chart-range-row">
                    <SegmentedControl
                      size="sm"
                      className="timeline-pill-scroll"
                      ariaLabel="Performance time range"
                      options={TIME_RANGE_OPTIONS}
                      value={customFrom || customTo ? ('' as TimeRange) : range}
                      onChange={(nextRange) => {
                        setCustomFrom('');
                        setCustomTo('');
                        setRange(nextRange);
                      }}
                    />
                    <DateRangePopover
                      variant="primary"
                      fromDate={customFrom}
                      toDate={customTo}
                      ariaLabel="Custom portfolio date range"
                      onChangeRange={(from, to) => {
                        setCustomFrom(from);
                        setCustomTo(to);
                        if (from || to) {
                          setRange('ALL');
                        }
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
                              <span className="perf-stat">
                                <span className="perf-stat-label">Deposited:</span>
                                <span className="perf-stat-value">
                                  <MoneyText amount={performanceStats.latestContribCad} currency="CAD" />
                                </span>
                              </span>
                              <span className="perf-stat">
                                <span className="perf-stat-label">Market Gain:</span>
                                <span className="perf-stat-value">
                                  <MoneyText
                                    amount={performanceStats.marketGainCad}
                                    currency="CAD"
                                    signed
                                    colorize
                                  />
                                </span>
                              </span>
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
                                <span className="perf-stat">
                                  <span className="perf-stat-label">S&amp;P 500:</span>
                                  <span className="perf-stat-value tabular-nums text-benchmark">
                                    {formatPct(performanceStats.sp500ReturnPct, true, 2)}
                                  </span>
                                </span>
                              ) : null}
                              {showTsx && performanceStats.tsxReturnPct !== null ? (
                                <span className="perf-stat">
                                  <span className="perf-stat-label">TSX:</span>
                                  <span className="perf-stat-value tabular-nums text-warning">
                                    {formatPct(performanceStats.tsxReturnPct, true, 2)}
                                  </span>
                                </span>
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
                      onMouseLeave={() => setDragState(null)}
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
                            onMouseUp={() => setDragState(null)}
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
                            onMouseUp={() => setDragState(null)}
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
            <div className="card">
              <div className="card-header">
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
              </div>

              <div className="card-body allocation-card-body">
                <div className="allocation-tabs-wrap">
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Allocation breakdown angle"
                    options={ALLOCATION_OPTIONS}
                    value={allocationAngle}
                    onChange={(nextAngle) => {
                      setAllocationAngle(nextAngle);
                      setExpandedSliceKey(null);
                    }}
                  />
                </div>

                {allocationSlices.length === 0 ? (
                  <EmptyState
                    compact
                    title="No allocation data"
                    description="Add holdings or cash in an investment account to view portfolio weights."
                  />
                ) : (
                  <>
                    <div className="allocation-donut-stage">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={allocationSlices}
                            dataKey="valueCad"
                            nameKey="label"
                            cx="50%"
                            cy="50%"
                            innerRadius={56}
                            outerRadius={82}
                            paddingAngle={2}
                            stroke="var(--bg-surface)"
                            strokeWidth={2}
                            isAnimationActive={false}
                          >
                            {allocationSlices.map((slice, idx) => (
                              <Cell key={slice.key} fill={getChartColor(idx)} />
                            ))}
                          </Pie>
                          <Tooltip content={<AllocationTooltip />} />
                        </PieChart>
                      </ResponsiveContainer>
                      <div className="allocation-donut-center">
                        <span className="allocation-center-label">Total</span>
                        <span className="allocation-center-value">
                          <MoneyText amount={data.totalPortfolioCad} currency="CAD" compact />
                        </span>
                      </div>
                    </div>

                    <div className="allocation-list">
                      {allocationSlices.map((slice, idx) => {
                        const isExpanded = expandedSliceKey === slice.key;
                        const items = allocationItemsByKey.get(slice.key) ?? [];
                        return (
                          <div key={slice.key} className="allocation-item">
                            <button
                              type="button"
                              className={`allocation-row${isExpanded ? ' is-expanded' : ''}`}
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedSliceKey((prev) =>
                                  prev === slice.key ? null : slice.key,
                                )
                              }
                            >
                              <div className="allocation-label-cell">
                                <span
                                  className="series-swatch"
                                  style={{ backgroundColor: getChartColor(idx) }}
                                />
                                <span
                                  className="allocation-label-text"
                                  title={
                                    slice.detail ? `${slice.label} — ${slice.detail}` : slice.label
                                  }
                                >
                                  {slice.label}
                                </span>
                                {isExpanded ? (
                                  <ChevronDown
                                    size={14}
                                    className="allocation-chevron"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <ChevronRight
                                    size={14}
                                    className="allocation-chevron"
                                    aria-hidden="true"
                                  />
                                )}
                              </div>
                              <span className="allocation-pct tabular-nums">
                                {formatPct(slice.pct, false, 1)}
                              </span>
                              <span className="allocation-val">
                                <MoneyText amount={slice.valueCad} currency="CAD" />
                              </span>
                            </button>

                            {isExpanded ? (
                              <div className="allocation-dropdown">
                                {items.length === 0 ? (
                                  <div className="allocation-dropdown-empty">
                                    No holdings in this category
                                  </div>
                                ) : (
                                  items.map((item) => (
                                    <div key={item.id} className="allocation-dropdown-row">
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
                                    </div>
                                  ))
                                )}
                              </div>
                            ) : null}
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
              subtitle={
                <span>
                  Incl. <MoneyText amount={data.totalCashCad} currency="CAD" /> uninvested cash
                </span>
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
              subtitle={
                <span>
                  1 USD = <span className="tabular-nums">{data.fxRate.toFixed(4)}</span> CAD
                </span>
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
              subtitle={
                <span>
                  Cost basis <MoneyText amount={data.totalCostBasisCad} currency="CAD" />
                </span>
              }
            />

            <KpiCard
              label="Forward Annual Dividends"
              amount={data.estimatedAnnualDividendCad}
              currency="CAD"
              delta={`${formatPct(data.portfolioYieldPct, false, 2)} yield`}
              deltaTone={data.estimatedAnnualDividendCad > 0 ? 'positive' : 'neutral'}
              subtitle={
                <span>
                  <MoneyText amount={data.estimatedAnnualDividendCad / 12} currency="CAD" /> / mo est.
                </span>
              }
            />
          </section>

          {/* Empty holdings banner when investment accounts/cash exist in live mode */}
          {!hasHoldings ? (
            <div className="card">
              <EmptyState
                compact
                icon={<TrendingUp size={20} />}
                title="No securities held yet"
                description="Your investment accounts are set up. Import an NBDB CSV, sync via SnapTrade, or add a holding manually to unlock benchmark tracking and rebalancing."
                action={
                  <div className="investments-empty-actions">
                    <Link to="/accounts?tab=import" className="btn btn-primary btn-sm">
                      Import NBDB CSV
                    </Link>
                    <Link to="/accounts?tab=sync" className="btn btn-secondary btn-sm">
                      Sync SnapTrade
                    </Link>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={openAddHoldingModal}
                    >
                      Add Manual Holding
                    </button>
                  </div>
                }
              />
            </div>
          ) : null}

          {/* Holdings & Uninvested Cash Table */}
          <section className="card">
            <div className="card-header chart-card-header">
              <div>
                <h2 className="card-title">Holdings &amp; Uninvested Cash</h2>
                <p className="card-subtitle">
                  <span>
                    {data.holdings.length} {data.holdings.length === 1 ? 'position' : 'positions'} across{' '}
                    {data.investmentAccounts.length}{' '}
                    {data.investmentAccounts.length === 1 ? 'account' : 'accounts'} ·{' '}
                    <MoneyText amount={data.totalCashCad} currency="CAD" /> uninvested cash
                  </span>
                </p>
              </div>

              <div className="holdings-header-tools">
                {data.investmentAccounts.length > 1 ? (
                  <select
                    className="select select-sm holdings-account-select"
                    aria-label="Filter by investment account"
                    value={effectiveAccountFilter}
                    onChange={(e) => setAccountFilter(e.target.value)}
                  >
                    <option value="ALL">All Investment Accounts</option>
                    {data.investmentAccounts.map((acct) => (
                      <option key={acct.id} value={acct.id}>
                        {acct.name} ({acct.currency})
                      </option>
                    ))}
                  </select>
                ) : null}

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={openAddHoldingModal}
                >
                  <Plus size={14} />
                  <span>Add Holding</span>
                </button>
              </div>
            </div>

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
                    <th>Security &amp; Account</th>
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
                    <th className="num">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHoldings.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-secondary" style={{ padding: 24 }}>
                        No holdings in this account view.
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
                                    to={`/stocks?symbol=${encodeURIComponent(h.symbol)}`}
                                    className="holding-ticker holding-ticker-link"
                                    onClick={(e) => e.stopPropagation()}
                                    title={`Open ${h.symbol} in Stocks`}
                                  >
                                    {h.symbol}
                                  </Link>
                                </span>
                                <span className="holding-meta-line">
                                  {getAssetClassLabel(h.assetClass)} · {h.sector}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div className="holding-name-cell">
                                <span className="holding-name">{h.name}</span>
                                <span className="holding-sub">
                                  {h.accountName} · {h.currency}
                                </span>
                              </div>
                            </td>
                            <td className="num">
                              {formatNumber(h.quantity, h.quantity % 1 === 0 ? 0 : 4)}
                            </td>
                            <td className="num">
                              <MoneyText amount={h.avgCost} currency={h.currency} />
                            </td>
                            <td className="num">
                              <div className="holding-stack-num">
                                <MoneyText amount={h.currentPrice} currency={h.currency} />
                                <span className={`holding-sub-num tabular-nums ${dayTone}`}>
                                  {formatPct(h.dayChangePct, true, 2)}
                                </span>
                              </div>
                            </td>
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
                            <td className="num">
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
                            </td>
                          </tr>
                          {isExpanded ? (
                            <tr className="holding-detail-row">
                              <td colSpan={9}>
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
                      <tr className="cash-section-divider-row">
                        <td colSpan={9}>Uninvested Cash Balances</td>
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
                            <td>
                              <div className="holding-name-cell">
                                <span className="holding-name">{acct.name}</span>
                                <span className="holding-sub">
                                  {getSubtypeLabel(acct.subtype)} · {acct.currency} cash
                                </span>
                              </div>
                            </td>
                            <td className="num text-muted">—</td>
                            <td className="num text-muted">—</td>
                            <td className="num text-muted">
                              {acct.currency === 'USD'
                                ? `FX ${data.fxRate.toFixed(4)}`
                                : '1.00'}
                            </td>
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
                            <td className="num text-muted">—</td>
                            <td className="num">
                              <span className="tabular-nums text-secondary">
                                {formatPct(weightPct, false, 1)}
                              </span>
                            </td>
                            <td className="num text-muted">—</td>
                          </tr>
                        );
                      })}
                    </>
                  ) : null}

                  <tr className="portfolio-total-row">
                    <td colSpan={5}>
                      {effectiveAccountFilter === 'ALL'
                        ? 'Total Portfolio (Holdings + Cash)'
                        : 'Filtered Account Total'}
                    </td>
                    <td className="num">
                      <MoneyText
                        amount={
                          effectiveAccountFilter === 'ALL'
                            ? data.totalPortfolioCad
                            : filteredHoldings.reduce((s, h) => s + h.marketValueCad, 0) +
                              filteredCashAccounts.reduce((s, a) => s + a.cashBalanceCad, 0)
                        }
                        currency="CAD"
                      />
                    </td>
                    <td className="num">
                      <MoneyText
                        amount={filteredHoldings.reduce((s, h) => s + h.unrealizedGainCad, 0)}
                        currency="CAD"
                        signed
                        colorize
                      />
                    </td>
                    <td className="num tabular-nums">
                      {effectiveAccountFilter === 'ALL'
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
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list">
              {filteredHoldings.length === 0 ? (
                <div className="text-center text-secondary" style={{ padding: 20 }}>
                  No holdings in this account view.
                </div>
              ) : (
                filteredHoldings.map((h) => {
                  const glTone =
                    h.unrealizedGainCad > 0
                      ? 'text-positive'
                      : h.unrealizedGainCad < 0
                        ? 'text-negative'
                        : 'text-muted';
                  return (
                    <div key={h.id} className="mobile-list-row">
                      <div className="mobile-list-top">
                        <div className="mobile-list-main">
                          <div className="mobile-list-title">
                            <span className="holding-ticker">{h.symbol}</span>{' '}
                            <span style={{ fontWeight: 500 }}>{h.name}</span>
                          </div>
                          <div className="mobile-list-subtitle">
                            {h.accountName} · {formatNumber(h.quantity, h.quantity % 1 === 0 ? 0 : 4)} sh @{' '}
                            <MoneyText amount={h.currentPrice} currency={h.currency} />
                          </div>
                        </div>
                        <div className="mobile-list-amount">
                          <div style={{ fontWeight: 600 }}>
                            <MoneyText amount={h.marketValueCad} currency="CAD" />
                          </div>
                          <div className={`tabular-nums ${glTone}`} style={{ fontSize: '0.75rem' }}>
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
                          <span>{getAssetClassLabel(h.assetClass)}</span>
                          <span>·</span>
                          <span>Weight {formatPct(h.actualWeight, false, 1)}</span>
                          {h.targetWeight > 0 ? (
                            <>
                              <span>·</span>
                              <span>Target {formatPct(h.targetWeight, false, 1)}</span>
                            </>
                          ) : null}
                        </div>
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
                      </div>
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
                        <span style={{ fontWeight: 500 }}>{acct.name}</span>
                      </div>
                      <div className="mobile-list-subtitle">
                        {getSubtypeLabel(acct.subtype)} · {acct.currency} uninvested cash
                      </div>
                    </div>
                    <div className="mobile-list-amount">
                      <div style={{ fontWeight: 600 }}>
                        <MoneyText amount={acct.cashBalanceCad} currency="CAD" />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Target Allocation & Rebalancing Calculator */}
          {hasHoldings && liveRebalancePlan ? (
            <section className="card">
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
                      value={rebalanceAccountId}
                      onChange={(e) => {
                        setRebalanceAccountId(e.target.value);
                        setServerRebalancePlan(null);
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
                      <div className="input-group">
                        <span className="input-group-addon">$</span>
                        <input
                          id="rebalance-cash-input"
                          type="number"
                          min="0"
                          step="50"
                          className="input input-sm tabular-nums"
                          value={contributionInput}
                          onChange={(e) => {
                            setContributionInput(e.target.value);
                            setServerRebalancePlan(null);
                          }}
                        />
                        <span className="input-group-addon">CAD</span>
                      </div>
                    </div>

                    <div className="rebalance-presets">
                      {[500, 1000, 2500].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={`btn btn-sm ${
                            Number(contributionInput) === preset ? 'btn-secondary' : 'btn-ghost'
                          }`}
                          onClick={() => {
                            setContributionInput(String(preset));
                            setServerRebalancePlan(null);
                          }}
                        >
                          <MoneyText amount={preset} currency="CAD" decimals={0} />
                        </button>
                      ))}
                      {data.totalCashCad > 0 ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setContributionInput(String(Math.round(data.totalCashCad)));
                            setServerRebalancePlan(null);
                          }}
                        >
                          <span>
                            Use Cash (<MoneyText amount={data.totalCashCad} currency="CAD" decimals={0} />)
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
                        onChange={(next) => {
                          setRebalanceMode(next);
                          setServerRebalancePlan(null);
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

                        return (
                          <tr key={s.symbol}>
                            <td>
                              <div className="holding-symbol-cell">
                                <span className="holding-ticker">{s.symbol}</span>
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
                              <div className="target-weight-input-wrap">
                                <div className="input-group">
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="0.5"
                                    aria-label={`Target weight percentage for ${s.symbol}`}
                                    className="input input-sm target-weight-input"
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
                            </td>
                            <td className={`num tabular-nums ${isTargetSumValid ? driftClass : 'text-muted'}`}>
                              {isTargetSumValid ? formatPct(s.driftPct, true, 1) : '—'}
                            </td>
                            <td>
                              {isTargetSumValid ? (
                                <StatusBadge tone={badgeTone} label={s.action.toUpperCase()} />
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td className="num">
                              {!isTargetSumValid || s.action === 'hold' ? (
                                <span className="text-muted">—</span>
                              ) : (
                                <MoneyText amount={s.amountCad} currency="CAD" />
                              )}
                            </td>
                            <td className="num tabular-nums">
                              {!isTargetSumValid || s.action === 'hold' ? (
                                <span className="text-muted">—</span>
                              ) : (
                                `${formatNumber(s.estimatedShares, 2)} sh`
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
          <section className="card">
            <div className="card-header investments-lower-header">
              <div className="investments-lower-tabs" role="tablist" aria-label="Portfolio details tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'dividends'}
                  className={`lower-tab-btn${lowerTab === 'dividends' ? ' is-active' : ''}`}
                  onClick={() => setLowerTab('dividends')}
                >
                  Dividend Tracker
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'contribution'}
                  className={`lower-tab-btn${lowerTab === 'contribution' ? ' is-active' : ''}`}
                  onClick={() => setLowerTab('contribution')}
                >
                  Contribution Room
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lowerTab === 'activity'}
                  className={`lower-tab-btn${lowerTab === 'activity' ? ' is-active' : ''}`}
                  onClick={() => setLowerTab('activity')}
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
                    <div className="dividend-stat-box">
                      <span className="micro-label">YTD Dividends</span>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.ytdDividendsCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">Recorded distributions YTD</span>
                    </div>

                    <div className="dividend-stat-box">
                      <span className="micro-label">Trailing 12 Months</span>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.trailing12mDividendsCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">
                        <MoneyText amount={dividendSummary.trailing12mDividendsCad / 12} currency="CAD" /> / mo avg
                      </span>
                    </div>

                    <div className="dividend-stat-box">
                      <span className="micro-label">Forward Annual Est.</span>
                      <div className="dividend-stat-value">
                        <MoneyText amount={dividendSummary.estimatedAnnualDividendCad} currency="CAD" />
                      </div>
                      <span className="dividend-stat-note">
                        <MoneyText amount={dividendSummary.estimatedAnnualDividendCad / 12} currency="CAD" /> / mo run-rate
                      </span>
                    </div>

                    <div className="dividend-stat-box">
                      <span className="micro-label">Forward Yield</span>
                      <div className="dividend-stat-value tabular-nums">
                        {formatPct(dividendSummary.portfolioYieldPct, false, 2)}
                      </div>
                      <span className="dividend-stat-note">On invested market value</span>
                    </div>
                  </div>

                  {dividendHoldings.length > 0 ? (
                    <div className="dividend-holdings-wrap">
                      <div className="micro-label" style={{ marginBottom: 8 }}>
                        Per-Holding Dividend Yield &amp; Annual Payout
                      </div>
                      <div className="table-wrap">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Symbol</th>
                              <th className="num">Annual / Share</th>
                              <th className="num">Yield</th>
                              <th className="num">Est. Annual (CAD)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dividendHoldings.map((h) => (
                              <tr key={h.id}>
                                <td>
                                  <Link
                                    to={`/stocks?symbol=${encodeURIComponent(h.symbol)}`}
                                    className="holding-ticker holding-ticker-link"
                                  >
                                    {h.symbol}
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
                          <div key={act.id} className="list-row">
                            <div className="stack-xs">
                              <span style={{ fontWeight: 500, fontSize: '0.84375rem' }}>
                                {act.symbol ?? 'Dividend'} · {formatDate(act.date, 'medium')}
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
                      {dividendSummary.monthlyDividends.length} months tracked
                    </span>
                  </div>

                  {dividendSummary.monthlyDividends.length === 0 ? (
                    <EmptyState
                      compact
                      title="No dividend distributions recorded yet"
                      description="Import brokerage activity CSVs or sync SnapTrade to plot historical monthly dividend cashflows."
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
                <p className="card-subtitle" style={{ marginBottom: 16 }}>
                  {contributionRoom?.taxYear ?? 2026} Canadian registered account limits. YTD contributions are
                  auto-summed from deposit entries in your TFSA, RRSP, and FHSA activity logs.
                </p>
                <div className="contribution-room-grid">
                  {(['tfsa', 'rrsp', 'fhsa'] as const).map((accountType) => {
                    const bucket = contributionRoom?.buckets.find((b) => b.accountType === accountType);
                    const draft = contributionDraft[accountType];
                    const annualLimit = Math.max(0, Number(draft.annualLimit) || 0);
                    const carryForward = Math.max(0, Number(draft.carryForwardRoom) || 0);
                    const totalRoom = annualLimit + carryForward;
                    const ytdContributed = bucket?.ytdContributed ?? 0;
                    const remainingRoom = totalRoom - ytdContributed;
                    const utilPct =
                      totalRoom > 0 ? Math.min(100, (ytdContributed / totalRoom) * 100) : 0;
                    const isOver = remainingRoom < 0;
                    const label = accountType.toUpperCase();

                    return (
                      <div key={accountType} className="contribution-room-card">
                        <div className="row-between">
                          <span className="contribution-room-title">{label}</span>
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
                          <div className="contribution-stat-row">
                            <span>YTD Contributed</span>
                            <MoneyText amount={ytdContributed} currency="CAD" />
                          </div>
                          <div className="contribution-stat-row">
                            <span>Total Room</span>
                            <MoneyText amount={totalRoom} currency="CAD" />
                          </div>
                        </div>

                        <div className="contribution-room-inputs">
                          <label className="field">
                            <span className="field-label">{contributionRoom?.taxYear ?? 2026} Limit (CAD)</span>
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
                      placeholder="Search symbol or description…"
                      aria-label="Search investment activities"
                      value={activitySearch}
                      onChange={(e) => setActivitySearch(e.target.value)}
                    />
                  </div>

                  <div className="activity-filter-pills" role="group" aria-label="Filter activities by type">
                    {(
                      [
                        ['all', 'All'],
                        ['buy', 'Buy'],
                        ['sell', 'Sell'],
                        ['dividend', 'Dividend'],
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
                        onClick={() => setActivityTypeFilter(value)}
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
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Type</th>
                          <th>Symbol</th>
                          <th>Description</th>
                          <th className="num">Qty</th>
                          <th className="num">Price</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredActivities.map((act) => (
                          <tr key={act.id}>
                            <td className="tabular-nums">{formatDate(act.date, 'medium')}</td>
                            <td>
                              <span className="activity-type-pill">{act.type}</span>
                            </td>
                            <td>
                              {act.symbol ? (
                                <Link
                                  to={`/stocks?symbol=${encodeURIComponent(act.symbol)}`}
                                  className="holding-ticker holding-ticker-link"
                                >
                                  {act.symbol}
                                </Link>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td className="activity-desc-cell">{act.description}</td>
                            <td className="num tabular-nums">
                              {act.quantity !== null ? formatNumber(act.quantity, act.quantity % 1 === 0 ? 0 : 4) : '—'}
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
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      ) : null}

      {/* Add / Edit Holding Modal */}
      <CanadianTaxCard workspace={workspace} />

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
