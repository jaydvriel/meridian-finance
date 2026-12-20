import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Brush,
  CartesianGrid,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  Landmark,
  Plus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Upload,
} from 'lucide-react';
import type { CreateAccountRequest, DashboardResponse } from '@shared/types/api';
import type { AccountClass, AccountSubtype, ConnectionStatus, Currency } from '@shared/types/finance';
import { ApiError, api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  BUCKET_TOOLTIP_ITEMS,
  EmptyState,
  InfoTooltip,
  KpiCard,
  Modal,
  MoneyText,
  RecommendationsBox,
  StatusBadge,
  type StatusTone,
} from '../components/ui';
import {
  formatCompactCurrency,
  formatCurrency,
  formatDate,
  formatPct,
  getBucketLabel,
} from '../utils/format';
import {
  buildAccountsHref,
  buildBankingHref,
  buildBudgetHref,
  buildInvestmentsHref,
  buildPlannerHref,
  buildStocksHref,
  buildTransactionHref,
  buildTransactionsHref,
  getMonthRangeForDate,
} from '../utils/navigation';
import { buildOverviewRecommendations } from '../utils/recommendations';
import { formatSplitLabel, getBucketTargetPct } from '../utils/budgetSplit';
import './OverviewPage.css';

interface ChartTooltipEntry {
  dataKey?: string | number;
  name?: string;
  value?: number | string;
  color?: string;
}

interface ChartTooltipRenderProps {
  active?: boolean;
  label?: string | number;
  payload?: ReadonlyArray<ChartTooltipEntry>;
}

const DEFAULT_SUBTYPE_BY_CLASS: Record<AccountClass, AccountSubtype> = {
  banking: 'chequing',
  credit: 'credit_card',
  investment: 'tfsa',
  liability: 'loan',
  asset: 'property',
};

const SUBTYPES_BY_CLASS: Record<AccountClass, Array<{ value: AccountSubtype; label: string }>> = {
  banking: [
    { value: 'chequing', label: 'Chequing' },
    { value: 'savings', label: 'Savings / HISA' },
    { value: 'other', label: 'Other Banking' },
  ],
  credit: [
    { value: 'credit_card', label: 'Credit Card' },
    { value: 'loc', label: 'Line of Credit' },
    { value: 'other', label: 'Other Credit' },
  ],
  investment: [
    { value: 'tfsa', label: 'TFSA' },
    { value: 'rrsp', label: 'RRSP' },
    { value: 'fhsa', label: 'FHSA' },
    { value: 'non_reg', label: 'Non-Registered' },
    { value: 'resp', label: 'RESP' },
    { value: 'other', label: 'Other Investment' },
  ],
  liability: [
    { value: 'loan', label: 'Loan' },
    { value: 'mortgage', label: 'Mortgage' },
    { value: 'loc', label: 'Line of Credit' },
    { value: 'other', label: 'Other Liability' },
  ],
  asset: [
    { value: 'property', label: 'Property / Real Estate' },
    { value: 'other', label: 'Other Asset' },
  ],
};

function connectionStatusMeta(status: ConnectionStatus): { tone: StatusTone; label: string } {
  switch (status) {
    case 'connected':
      return { tone: 'positive', label: 'Connected' };
    case 'needs_reauth':
      return { tone: 'warning', label: 'Needs 2FA Re-auth' };
    case 'error':
      return { tone: 'negative', label: 'Sync Error' };
    case 'disconnected':
    default:
      return { tone: 'neutral', label: 'Disconnected' };
  }
}

function NetWorthTooltip({ active, label, payload }: ChartTooltipRenderProps) {
  if (!active || !payload || payload.length === 0) return null;

  const dateLabel = typeof label === 'string' ? formatDate(label, 'medium') : String(label ?? '');

  return (
    <div className="overview-chart-tooltip">
      <div className="overview-tooltip-date">{dateLabel}</div>
      {payload.map((entry) => {
        const numericVal = typeof entry.value === 'number' ? entry.value : Number(entry.value ?? 0);
        return (
          <div key={String(entry.dataKey ?? entry.name)} className="overview-tooltip-row">
            <span className="overview-tooltip-name">
              <span
                className="overview-legend-swatch"
                style={{ backgroundColor: entry.color || 'var(--chart-1)' }}
              />
              <span>{entry.name}</span>
            </span>
            <span className="money-value tabular-nums">
              {formatCurrency(numericVal, 'CAD')}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="stack-lg" aria-busy="true" aria-label="Loading dashboard">
      <div className="card">
        <div className="card-body">
          <div className="overview-hero-grid">
            <div className="stack-sm">
              <div className="skeleton-block overview-skeleton-line" style={{ width: 130 }} />
              <div className="skeleton-block" style={{ height: 46, width: '68%' }} />
              <div className="skeleton-block overview-skeleton-line" style={{ width: '55%' }} />
            </div>
            <div className="skeleton-block" style={{ height: 108, borderRadius: 'var(--radius-md)' }} />
          </div>
        </div>
      </div>

      <div className="kpi-grid">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="kpi-card">
            <div className="skeleton-block overview-skeleton-line" style={{ width: '55%' }} />
            <div className="skeleton-block" style={{ height: 32, width: '75%' }} />
            <div className="skeleton-block overview-skeleton-line" style={{ width: '65%' }} />
          </div>
        ))}
      </div>

      <div className="grid-asymmetric">
        <div className="card">
          <div className="card-body">
            <div className="skeleton-block" style={{ height: 300 }} />
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <div className="skeleton-block" style={{ height: 300 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function OverviewPage() {
  const { workspace, refreshKey, fhsaEligible, budgetSplit, bumpRefresh, notify } = useApp();
  const navigate = useNavigate();
  const gradientPrefix = useId().replace(/:/g, '');

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleNwSeries, setVisibleNwSeries] = useState<{
    netWorthCad: boolean;
    assetsCad: boolean;
    investmentsCad: boolean;
  }>({
    netWorthCad: true,
    assetsCad: true,
    investmentsCad: true,
  });

  // Quick Add Manual Account Modal (for clean empty-state CTA & quick action)
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [formInstitution, setFormInstitution] = useState('National Bank of Canada');
  const [formName, setFormName] = useState('');
  const [formMask, setFormMask] = useState('');
  const [formClass, setFormClass] = useState<AccountClass>('banking');
  const [formSubtype, setFormSubtype] = useState<AccountSubtype>('chequing');
  const [formCurrency, setFormCurrency] = useState<Currency>('CAD');
  const [formBalance, setFormBalance] = useState('');

  const trendFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (trendFlashTimerRef.current !== null) {
        window.clearTimeout(trendFlashTimerRef.current);
      }
    };
  }, []);

  const handleScrollToTrend = useCallback(() => {
    const el = document.getElementById('net-worth-trend');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('highlight-flash');
    void el.offsetWidth;
    el.classList.add('highlight-flash');
    if (trendFlashTimerRef.current !== null) {
      window.clearTimeout(trendFlashTimerRef.current);
    }
    trendFlashTimerRef.current = window.setTimeout(() => {
      el.classList.remove('highlight-flash');
      trendFlashTimerRef.current = null;
    }, 2100);
  }, []);

  const toggleNwSeries = useCallback(
    (key: 'netWorthCad' | 'assetsCad' | 'investmentsCad') => {
      setVisibleNwSeries((prev) => ({ ...prev, [key]: !prev[key] }));
    },
    [],
  );

  const loadDashboard = useCallback(async (isInitial: boolean) => {
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const res = await api.dashboard.get();
      setData(res);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PIN_LOCKED') return;
      setError(err instanceof Error ? err.message : 'Unable to load dashboard overview');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    setError(null);
    if (!data) setLoading(true);
    else setRefreshing(true);

    api.dashboard
      .get()
      .then((res) => {
        if (!active) return;
        setData(res);
        setLoading(false);
        setRefreshing(false);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.code === 'PIN_LOCKED') return;
        setError(err instanceof Error ? err.message : 'Unable to load dashboard overview');
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, workspace]);

  const handleOpenAddModal = () => {
    setFormInstitution('National Bank of Canada');
    setFormName('');
    setFormMask('');
    setFormClass('banking');
    setFormSubtype('chequing');
    setFormCurrency('CAD');
    setFormBalance('');
    setAddModalOpen(true);
  };

  const handleAddAccountSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const numericBalance = Number(formBalance);
    if (!formInstitution.trim() || !formName.trim()) {
      notify('Institution and account name are required.', 'warning');
      return;
    }
    if (!Number.isFinite(numericBalance)) {
      notify('Enter a valid numeric balance.', 'warning');
      return;
    }

    setSavingAccount(true);
    try {
      const payload: CreateAccountRequest = {
        institution: formInstitution.trim(),
        name: formName.trim(),
        mask: formMask.trim() || null,
        accountClass: formClass,
        subtype: formSubtype,
        currency: formCurrency,
        balance: numericBalance,
      };
      const res = await api.accounts.create(payload);
      const createdId = res.account.id;
      notify({
        message: `Added ${payload.name}`,
        tone: 'success',
        actionLabel: payload.accountClass === 'investment' ? 'View in Investments' : 'View Account',
        actionTo:
          payload.accountClass === 'investment'
            ? buildInvestmentsHref({ accountId: createdId })
            : buildAccountsHref({ accountId: createdId }),
      });
      setAddModalOpen(false);
      bumpRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create account', 'error');
    } finally {
      setSavingAccount(false);
    }
  };

  const budgetRemainingCad = useMemo(() => {
    if (!data) return 0;
    return data.budgetSummary.totalBudgetedCad - data.budgetSummary.totalSpentCad;
  }, [data]);

  const sortedRooms = useMemo(() => {
    if (!data) return [];
    const order: Record<string, number> = { tfsa: 0, rrsp: 1, fhsa: 2 };
    return [...data.registeredRooms]
      .filter((r) => fhsaEligible || r.accountType !== 'fhsa')
      .sort((a, b) => (order[a.accountType] ?? 9) - (order[b.accountType] ?? 9));
  }, [data, fhsaEligible]);

  const nwChartWrapRef = useRef<HTMLDivElement | null>(null);
  const nwLastMouseRef = useRef<{ x: number; y: number }>({ x: 40, y: 40 });
  const nwBrushDragRef = useRef(false);
  const [nwDragState, setNwDragState] = useState<{
    active: boolean;
    startDate: string;
    endDate: string;
    mouseX: number;
    mouseY: number;
  } | null>(null);

  useEffect(() => {
    if (!nwDragState?.active) return;
    const handleWindowMouseUp = () => {
      setNwDragState(null);
    };
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [nwDragState?.active]);

  const nwDragSummary = useMemo(() => {
    if (!nwDragState?.active || !data || data.netWorthHistory.length === 0) {
      return null;
    }
    const [fromIso, toIso] =
      nwDragState.startDate <= nwDragState.endDate
        ? [nwDragState.startDate, nwDragState.endDate]
        : [nwDragState.endDate, nwDragState.startDate];

    const fromPt = data.netWorthHistory.find((p) => p.date === fromIso);
    const toPt = data.netWorthHistory.find((p) => p.date === toIso);
    if (!fromPt || !toPt) return null;

    const [fy, fm, fd] = fromIso.split('-').map(Number);
    const [ty, tm, td] = toIso.split('-').map(Number);
    const fromUtc = Date.UTC(fy, fm - 1, fd || 1);
    const toUtc = Date.UTC(ty, tm - 1, td || 1);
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

    const startVal = fromPt.netWorthCad;
    const endVal = toPt.netWorthCad;
    const diffVal = endVal - startVal;
    const denom = Math.abs(startVal);
    const diffPct = denom > 0 ? (diffVal / denom) * 100 : 0;

    return {
      fromIso,
      toIso,
      timeGapLabel,
      startVal,
      endVal,
      diffVal,
      diffPct,
    };
  }, [nwDragState, data]);

  const accountNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (!data) return map;
    for (const acc of data.accountsSummary) {
      map.set(acc.id, acc.name);
    }
    return map;
  }, [data]);

  const splitPercentages = useMemo(() => {
    if (!data) return { assetsPct: 100, liabilitiesPct: 0 };
    const total = data.totalAssetsCad + data.totalLiabilitiesCad;
    if (total <= 0) return { assetsPct: 100, liabilitiesPct: 0 };
    const assetsPct = Math.max(0, Math.min(100, (data.totalAssetsCad / total) * 100));
    const liabilitiesPct = Math.max(0, 100 - assetsPct);
    return { assetsPct, liabilitiesPct };
  }, [data]);

  const cashFlowRange = useMemo(
    () =>
      data?.cashFlowThisMonth.month
        ? getMonthRangeForDate(data.cashFlowThisMonth.month)
        : null,
    [data?.cashFlowThisMonth.month],
  );

  const isLiveEmpty =
    data !== null &&
    data.workspace === 'live' &&
    data.accountsSummary.length === 0 &&
    data.recentTransactions.length === 0;

  return (
    <div className="stack-lg">
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void loadDashboard(false)}
            disabled={refreshing || loading}
          >
            <RefreshCw size={14} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>

          <Link to={buildAccountsHref({ tab: 'import' })} className="btn btn-secondary btn-sm">
            <Upload size={14} />
            <span>Import Statement</span>
          </Link>

          <button type="button" className="btn btn-primary btn-sm" onClick={handleOpenAddModal}>
            <Plus size={14} />
            <span>Add Account</span>
          </button>
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div className="page-header-copy">
          <h1 className="page-title">Overview</h1>
        </div>
      </div>

      {loading && !data ? <OverviewSkeleton /> : null}

      {error && !data ? (
        <div className="card">
          <EmptyState
            icon={<AlertTriangle size={20} />}
            title="Unable to load overview"
            description={error}
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void loadDashboard(true)}
              >
                Try Again
              </button>
            }
          />
        </div>
      ) : null}

      {isLiveEmpty ? (
        <div className="card">
          <EmptyState
            icon={<Landmark size={22} />}
            title="Your live wealth ledger is ready"
            description="No accounts are connected in My Real Data yet. Import an NBC or NBDB statement, connect Plaid / SnapTrade at $0/mo, or add a manual account to begin tracking."
            action={
              <Link to={buildAccountsHref({ tab: 'import' })} className="btn btn-primary">
                <Upload size={15} />
                <span>Import NBC / NBDB Statement</span>
              </Link>
            }
          />
        </div>
      ) : null}

      {data && !isLiveEmpty ? (
        <>
          {/* Hero Net Worth Strip */}
          <section className="card overview-hero-card" aria-label="Net worth summary">
            <div className="card-body">
              <div className="overview-hero-grid">
                <div className="overview-hero-primary">
                  <span className="micro-label">Consolidated Net Worth (CAD)</span>

                  <div className="overview-hero-value-row">
                    <Link
                      to={buildAccountsHref({ tab: 'accounts' })}
                      className="overview-hero-amount overview-hero-amount-link"
                      aria-label="View accounts balance sheet"
                    >
                      <MoneyText amount={data.netWorthCad} currency="CAD" />
                    </Link>

                    <button
                      type="button"
                      onClick={handleScrollToTrend}
                      className={`overview-hero-delta overview-hero-delta-btn ${
                        data.netWorthDelta30dCad > 0
                          ? 'is-positive text-positive'
                          : data.netWorthDelta30dCad < 0
                            ? 'is-negative text-negative'
                            : 'is-neutral text-secondary'
                      }`}
                      title="Jump to Net Worth Trend chart"
                    >
                      {data.netWorthDelta30dCad >= 0 ? (
                        <TrendingUp size={14} />
                      ) : (
                        <TrendingDown size={14} />
                      )}
                      <MoneyText amount={data.netWorthDelta30dCad} currency="CAD" signed />
                      <span>({formatPct(data.netWorthDelta30dPct, true, 1)}) 30d</span>
                    </button>
                  </div>

                  <div className="overview-hero-note">
                    <Link
                      to={buildInvestmentsHref({ currency: 'USD' })}
                      className="overview-hero-meta-link"
                    >
                      Includes <MoneyText amount={data.usdExposureCad} currency="CAD" /> in USD
                      exposure
                    </Link>
                    <Link
                      to={buildAccountsHref({ tab: 'accounts' })}
                      className="overview-hero-meta-link text-muted"
                    >
                      {data.accountsSummary.length} active{' '}
                      {data.accountsSummary.length === 1 ? 'account' : 'accounts'}
                    </Link>
                  </div>
                </div>

                {/* Assets vs Liabilities Split Bar */}
                <div className="overview-balance-split">
                  <div className="row-between">
                    <span className="micro-label">Assets vs Liabilities</span>
                    <Link
                      to={buildAccountsHref({ tab: 'accounts', group: 'liabilities' })}
                      className="overview-hero-meta-link text-muted tabular-nums"
                      style={{ fontSize: '0.75rem' }}
                    >
                      {data.totalAssetsCad > 0
                        ? `${formatPct((data.totalLiabilitiesCad / data.totalAssetsCad) * 100, false, 1)} debt-to-asset`
                        : '0.0% debt-to-asset'}
                    </Link>
                  </div>

                  <div
                    className="overview-split-bar"
                    role="group"
                    aria-label={`Assets ${formatCurrency(data.totalAssetsCad)} vs Liabilities ${formatCurrency(data.totalLiabilitiesCad)}`}
                  >
                    <Link
                      to={buildAccountsHref({ tab: 'accounts', group: 'assets' })}
                      className="overview-split-assets"
                      style={{ width: `${splitPercentages.assetsPct}%` }}
                      aria-label="View asset accounts"
                      title="View asset accounts"
                    />
                    {splitPercentages.liabilitiesPct > 0 ? (
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', group: 'liabilities' })}
                        className="overview-split-liabilities"
                        style={{ width: `${splitPercentages.liabilitiesPct}%` }}
                        aria-label="View liability accounts"
                        title="View liability accounts"
                      />
                    ) : null}
                  </div>

                  <div className="overview-split-metrics">
                    <div className="overview-split-metric">
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', group: 'assets' })}
                        className="overview-split-metric-link"
                      >
                        <span className="overview-split-label">
                          <span className="dot-indicator dot-indicator--positive" />
                          <span>Total Assets</span>
                        </span>
                        <span className="overview-split-figure">
                          <MoneyText amount={data.totalAssetsCad} currency="CAD" />
                        </span>
                      </Link>
                    </div>

                    <div className="overview-split-metric">
                      <Link
                        to={buildAccountsHref({ tab: 'accounts', group: 'liabilities' })}
                        className="overview-split-metric-link"
                      >
                        <span className="overview-split-label">
                          <span className="dot-indicator dot-indicator--negative" />
                          <span>Total Liabilities</span>
                        </span>
                        <span className="overview-split-figure">
                          <MoneyText amount={data.totalLiabilitiesCad} currency="CAD" />
                        </span>
                      </Link>
                      <Link
                        to={buildPlannerHref({ focus: 'debt' })}
                        className="inline-jump-link overview-split-subaction"
                      >
                        <span>Model Paydown</span>
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Wealthsimple-style Quick Actions Pill Strip */}
          <nav className="overview-quick-actions" aria-label="Quick actions">
            <Link
              to={buildTransactionsHref({ add: true })}
              className="overview-quick-action-pill is-primary"
            >
              <span className="overview-quick-action-icon" aria-hidden="true">
                <Plus size={15} />
              </span>
              <span>Add Transaction</span>
            </Link>

            <Link
              to={buildAccountsHref({ tab: 'sync' })}
              className="overview-quick-action-pill"
            >
              <span className="overview-quick-action-icon" aria-hidden="true">
                <RefreshCw size={15} />
              </span>
              <span>Sync Accounts</span>
            </Link>

            <Link
              to={buildStocksHref()}
              className="overview-quick-action-pill"
            >
              <span className="overview-quick-action-icon" aria-hidden="true">
                <TrendingUp size={15} />
              </span>
              <span>Stocks</span>
            </Link>

            <Link
              to={buildPlannerHref()}
              className="overview-quick-action-pill"
            >
              <span className="overview-quick-action-icon" aria-hidden="true">
                <Compass size={15} />
              </span>
              <span>Planner</span>
            </Link>
          </nav>

          {/* 4 KPI Cards */}
          <section className="kpi-grid" aria-label="Key metrics">
            <KpiCard
              label="Liquid Cash (CAD)"
              amount={data.liquidCashCad}
              currency="CAD"
              subtitle="Chequing & HISA"
              to={buildBankingHref()}
            />

            <KpiCard
              label="Total Investments (CAD)"
              amount={data.totalInvestmentsCad}
              currency="CAD"
              subtitle="Holdings & brokerage cash"
              to={buildInvestmentsHref()}
            />

            <KpiCard
              label="Monthly Savings Rate"
              value={
                <span className="tabular-nums">
                  {formatPct(data.cashFlowThisMonth.savingsRatePct, false, 1)}
                </span>
              }
              delta={
                data.cashFlowThisMonth.savingsRatePct >= budgetSplit.savings
                  ? `On ${budgetSplit.savings}% target`
                  : data.cashFlowThisMonth.netSavingsCad >= 0
                    ? 'Net positive'
                    : 'Net deficit'
              }
              deltaTone={
                data.cashFlowThisMonth.netSavingsCad >= 0 ? 'positive' : 'negative'
              }
              subtitle={
                <span>
                  <MoneyText
                    amount={data.cashFlowThisMonth.netSavingsCad}
                    currency="CAD"
                    signed
                    compact
                  />{' '}
                  · {formatDate(data.cashFlowThisMonth.month, 'short')}
                </span>
              }
              to={buildBudgetHref({ month: data.cashFlowThisMonth.month, section: 'split' })}
            />

            <KpiCard
              label="Monthly Budget Remaining"
              value={
                data.budgetSummary.totalBudgetedCad > 0 ? undefined : (
                  <span className="text-secondary">No limits</span>
                )
              }
              amount={
                data.budgetSummary.totalBudgetedCad > 0 ? budgetRemainingCad : undefined
              }
              currency="CAD"
              deltaTone={
                data.budgetSummary.totalBudgetedCad === 0
                  ? 'neutral'
                  : budgetRemainingCad >= 0
                    ? 'positive'
                    : 'negative'
              }
              delta={
                data.budgetSummary.totalBudgetedCad > 0
                  ? `${formatPct(
                      (data.budgetSummary.totalSpentCad / data.budgetSummary.totalBudgetedCad) *
                        100,
                      false,
                      0,
                    )} used`
                  : 'Configure limits'
              }
              subtitle={
                data.budgetSummary.totalBudgetedCad > 0 ? (
                  <span>
                    of <MoneyText amount={data.budgetSummary.totalBudgetedCad} currency="CAD" compact />
                  </span>
                ) : (
                  <span>
                    <MoneyText amount={data.budgetSummary.totalSpentCad} currency="CAD" compact />{' '}
                    spent
                  </span>
                )
              }
              to={buildBudgetHref({ tab: 'categories', month: data.cashFlowThisMonth.month })}
            />
          </section>

          <RecommendationsBox
            storageKey="overview"
            title="Recommended Actions"
            subtitle="Concrete steps tailored to your current balances, cash flow, and CRA room"
            items={buildOverviewRecommendations(
              data,
              { onNavigate: navigate },
              { fhsaEligible, budgetSplit },
            )}
          />

          {/* Chart + Cash-Flow & 50/30/20 Buckets */}
          <section className="grid-asymmetric">
            {/* Net Worth Trend Chart */}
            <div id="net-worth-trend" className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title title-with-info">
                    <span>Net Worth Trend</span>
                    <InfoTooltip
                      ariaLabel="About Net Worth Trend chart"
                      title="Net Worth Trend"
                      description="Tracks your monthly Net Worth (Total Assets minus Liabilities), Total Assets, and Investment Portfolio in CAD."
                    />
                  </h2>
                  <p className="card-subtitle">
                    12-month trajectory across assets, investments, and net worth (CAD)
                  </p>
                </div>

                <div className="overview-nw-header-controls">
                  <Link to={buildPlannerHref()} className="btn btn-ghost btn-sm">
                    <span>Planning Lab</span>
                    <ArrowRight size={14} />
                  </Link>

                  <div className="overview-chart-legend" aria-label="Chart legend">
                    <span
                      className={`overview-legend-group${visibleNwSeries.netWorthCad ? '' : ' is-hidden'}`}
                    >
                      <button
                        type="button"
                        className="overview-legend-item"
                        aria-pressed={visibleNwSeries.netWorthCad}
                        onClick={() => toggleNwSeries('netWorthCad')}
                      >
                        <span
                          className="overview-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-1)' }}
                        />
                        <span>Net Worth</span>
                      </button>
                    </span>

                    <span
                      className={`overview-legend-group${visibleNwSeries.assetsCad ? '' : ' is-hidden'}`}
                    >
                      <button
                        type="button"
                        className="overview-legend-item"
                        aria-pressed={visibleNwSeries.assetsCad}
                        onClick={() => toggleNwSeries('assetsCad')}
                      >
                        <span
                          className="overview-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-2)' }}
                        />
                        <span>Assets</span>
                      </button>
                      <Link
                        to={buildAccountsHref({ tab: 'accounts' })}
                        className="overview-legend-jump"
                        title="Open Accounts"
                        aria-label="Open Assets in Accounts"
                      >
                        ↗
                      </Link>
                    </span>

                    <span
                      className={`overview-legend-group${visibleNwSeries.investmentsCad ? '' : ' is-hidden'}`}
                    >
                      <button
                        type="button"
                        className="overview-legend-item"
                        aria-pressed={visibleNwSeries.investmentsCad}
                        onClick={() => toggleNwSeries('investmentsCad')}
                      >
                        <span
                          className="overview-legend-swatch"
                          style={{ backgroundColor: 'var(--chart-3)' }}
                        />
                        <span>Investments</span>
                      </button>
                      <Link
                        to={buildInvestmentsHref()}
                        className="overview-legend-jump"
                        title="Open Investments"
                        aria-label="Open Investments"
                      >
                        ↗
                      </Link>
                    </span>
                  </div>
                </div>
              </div>

              <div className="card-body">
                {data.netWorthHistory.length <= 1 ? (
                  <EmptyState
                    compact
                    title="Baseline snapshot recorded"
                    description="As snapshots accumulate or statements import across months, your 12-month net worth trajectory will appear here."
                    action={
                      <Link
                        to={buildAccountsHref({ tab: 'import' })}
                        className="btn btn-secondary btn-sm"
                      >
                        <Upload size={14} />
                        <span>Import Statement</span>
                      </Link>
                    }
                  />
                ) : (
                  <div
                    ref={nwChartWrapRef}
                    className="overview-chart-wrap"
                    onMouseDownCapture={(e) => {
                      nwBrushDragRef.current = Boolean(
                        (e.target as Element | null)?.closest?.('.recharts-brush'),
                      );
                    }}
                    onMouseMove={(e) => {
                      if (!nwChartWrapRef.current) return;
                      const rect = nwChartWrapRef.current.getBoundingClientRect();
                      const x = e.clientX - rect.left;
                      const y = e.clientY - rect.top;
                      nwLastMouseRef.current = { x, y };
                      if (!nwDragState?.active) return;
                      setNwDragState((prev) =>
                        prev ? { ...prev, mouseX: x, mouseY: y } : null,
                      );
                    }}
                    onMouseLeave={() => setNwDragState(null)}
                  >
                    {nwDragSummary && nwDragState ? (
                      <div
                        className="overview-drag-popup"
                        style={{
                          left: Math.max(
                            8,
                            Math.min(
                              (nwChartWrapRef.current?.clientWidth ?? 600) - 245,
                              nwDragState.mouseX + 14,
                            ),
                          ),
                          top: Math.max(
                            8,
                            Math.min(
                              (nwChartWrapRef.current?.clientHeight ?? 300) - 115,
                              nwDragState.mouseY - 24,
                            ),
                          ),
                        }}
                      >
                        <div className="overview-drag-popup-dates tabular-nums">
                          {formatDate(nwDragSummary.fromIso, 'short')} →{' '}
                          {formatDate(nwDragSummary.toIso, 'short')}
                        </div>
                        <div className="overview-drag-popup-gap">{nwDragSummary.timeGapLabel}</div>
                        <div className="overview-drag-popup-delta tabular-nums">
                          <span
                            className={
                              nwDragSummary.diffVal > 0
                                ? 'text-positive'
                                : nwDragSummary.diffVal < 0
                                  ? 'text-negative'
                                  : ''
                            }
                          >
                            {nwDragSummary.diffVal >= 0 ? '+' : ''}
                            {formatCurrency(nwDragSummary.diffVal, 'CAD')}
                          </span>
                          <span
                            className={
                              nwDragSummary.diffPct > 0
                                ? 'text-positive'
                                : nwDragSummary.diffPct < 0
                                  ? 'text-negative'
                                  : 'text-muted'
                            }
                          >
                            {formatPct(nwDragSummary.diffPct, true, 2)}
                          </span>
                        </div>
                        <div className="overview-drag-popup-endpoints tabular-nums">
                          <span>{formatCurrency(nwDragSummary.startVal, 'CAD')}</span>
                          <span>→</span>
                          <span>{formatCurrency(nwDragSummary.endVal, 'CAD')}</span>
                        </div>
                      </div>
                    ) : null}

                    <ResponsiveContainer width="100%" height={300}>
                      <AreaChart
                        data={data.netWorthHistory}
                        margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                        onMouseDown={(state) => {
                          if (nwBrushDragRef.current) return;
                          if (!state?.activeLabel) return;
                          const label = String(state.activeLabel);
                          setNwDragState({
                            active: true,
                            startDate: label,
                            endDate: label,
                            mouseX: nwLastMouseRef.current.x,
                            mouseY: nwLastMouseRef.current.y,
                          });
                        }}
                        onMouseMove={(state) => {
                          if (!nwDragState?.active || !state?.activeLabel) return;
                          const nextEnd = String(state.activeLabel);
                          setNwDragState((prev) =>
                            prev ? { ...prev, endDate: nextEnd } : null,
                          );
                        }}
                        onMouseUp={() => setNwDragState(null)}
                      >
                        <defs>
                          <linearGradient
                            id={`${gradientPrefix}-nw`}
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.22} />
                            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                          </linearGradient>
                          <linearGradient
                            id={`${gradientPrefix}-assets`}
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.12} />
                            <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
                          </linearGradient>
                        </defs>

                        <CartesianGrid stroke="var(--chart-grid)" vertical={true} syncWithTicks={true} strokeDasharray="3 4" />

                        <XAxis
                          dataKey="date"
                          tickFormatter={(val: string) => formatDate(val, 'short')}
                          tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          minTickGap={28}
                        />

                        <YAxis
                          tickFormatter={(val: number) => formatCompactCurrency(val, 'CAD')}
                          tick={{
                            className: 'money-value tabular-nums',
                            fill: 'var(--text-muted)',
                            fontSize: 11,
                          }}
                          axisLine={false}
                          tickLine={false}
                          width={64}
                        />

                        {!nwDragState?.active ? (
                          <Tooltip
                            content={(props) => (
                              <NetWorthTooltip
                                active={props.active}
                                label={props.label}
                                payload={props.payload as ReadonlyArray<ChartTooltipEntry>}
                              />
                            )}
                          />
                        ) : null}

                        {nwDragSummary ? (
                          <ReferenceArea
                            x1={nwDragSummary.fromIso}
                            x2={nwDragSummary.toIso}
                            fill={
                              nwDragSummary.diffPct < 0 || nwDragSummary.diffVal < 0
                                ? 'var(--negative)'
                                : 'var(--accent-primary)'
                            }
                            fillOpacity={0.14}
                            stroke={
                              nwDragSummary.diffPct < 0 || nwDragSummary.diffVal < 0
                                ? 'var(--negative)'
                                : 'var(--accent-primary)'
                            }
                            strokeOpacity={0.35}
                          />
                        ) : null}

                        {visibleNwSeries.assetsCad ? (
                          <Area
                            type="monotone"
                            dataKey="assetsCad"
                            name="Total Assets"
                            stroke="var(--chart-2)"
                            strokeWidth={1.75}
                            fill={`url(#${gradientPrefix}-assets)`}
                            dot={false}
                            activeDot={{ r: 4 }}
                            isAnimationActive={false}
                          />
                        ) : null}

                        {visibleNwSeries.investmentsCad ? (
                          <Area
                            type="monotone"
                            dataKey="investmentsCad"
                            name="Investments"
                            stroke="var(--chart-3)"
                            strokeWidth={1.75}
                            fill="none"
                            strokeDasharray="4 3"
                            dot={false}
                            activeDot={{ r: 4 }}
                            isAnimationActive={false}
                          />
                        ) : null}

                        {visibleNwSeries.netWorthCad ? (
                          <Area
                            type="monotone"
                            dataKey="netWorthCad"
                            name="Net Worth"
                            stroke="var(--chart-1)"
                            strokeWidth={2.4}
                            fill={`url(#${gradientPrefix}-nw)`}
                            dot={false}
                            activeDot={{ r: 5 }}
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
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </div>

            {/* Cash-Flow Snapshot & 50/30/20 Buckets */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title title-with-info">
                    <span>Cash Flow &amp; {formatSplitLabel(budgetSplit).replace(/ \/ /g, '/')}</span>
                    <InfoTooltip
                      ariaLabel="Explain allocation buckets"
                      title="Cash Flow Buckets"
                      items={BUCKET_TOOLTIP_ITEMS.slice(0, 3)}
                      align="center"
                    />
                  </h2>
                  <p className="card-subtitle">
                    {formatDate(data.cashFlowThisMonth.month, 'month')} · Transfers excluded
                  </p>
                </div>
                <Link
                  to={buildBudgetHref({ month: data.cashFlowThisMonth.month })}
                  className="btn btn-ghost btn-sm"
                >
                  <span>Budget</span>
                  <ArrowRight size={14} />
                </Link>
              </div>

              <div className="card-body stack-md">
                <div className="overview-cashflow-strip">
                  <Link
                    to={buildTransactionsHref({
                      bucket: 'income',
                      from: cashFlowRange?.from,
                      to: cashFlowRange?.to,
                    })}
                    className="overview-cashflow-cell overview-cashflow-cell--link"
                  >
                    <span className="micro-label">Income</span>
                    <span style={{ fontWeight: 600 }}>
                      <MoneyText
                        amount={data.cashFlowThisMonth.incomeCad}
                        currency="CAD"
                        colorize
                      />
                    </span>
                  </Link>
                  <Link
                    to={buildTransactionsHref({
                      direction: 'outflow',
                      from: cashFlowRange?.from,
                      to: cashFlowRange?.to,
                      includeTransfers: false,
                    })}
                    className="overview-cashflow-cell overview-cashflow-cell--link"
                  >
                    <span className="micro-label">Expenses</span>
                    <span style={{ fontWeight: 600 }}>
                      <MoneyText amount={data.cashFlowThisMonth.expensesCad} currency="CAD" />
                    </span>
                  </Link>
                  <Link
                    to={buildBudgetHref({ month: data.cashFlowThisMonth.month, section: 'split' })}
                    className="overview-cashflow-cell overview-cashflow-cell--link"
                  >
                    <span className="micro-label">Net Savings</span>
                    <span style={{ fontWeight: 600 }}>
                      <MoneyText
                        amount={data.cashFlowThisMonth.netSavingsCad}
                        currency="CAD"
                        signed
                        colorize
                      />
                    </span>
                  </Link>
                </div>

                <div className="stack-sm">
                  {data.budgetSummary.buckets.map((bucket) => {
                    const targetPct = getBucketTargetPct(budgetSplit, bucket.bucket);
                    const isSavings = bucket.bucket === 'savings';
                    const barWidth = Math.min(100, Math.max(0, bucket.actualPct));
                    const isOver = !isSavings && bucket.actualPct > targetPct + 2;
                    const fillClass = isSavings
                      ? bucket.actualPct >= targetPct
                        ? 'is-positive'
                        : 'is-benchmark'
                      : isOver
                        ? 'is-warning'
                        : '';

                    return (
                      <Link
                        key={bucket.bucket}
                        to={buildTransactionsHref({
                          bucket: bucket.bucket,
                          from: cashFlowRange?.from,
                          to: cashFlowRange?.to,
                          includeTransfers: false,
                        })}
                        className="overview-bucket-row overview-bucket-row--link"
                      >
                        <div className="overview-bucket-head">
                          <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                            {getBucketLabel(bucket.bucket)}{' '}
                            <span className="text-muted" style={{ fontWeight: 400 }}>
                              (target {targetPct}%)
                            </span>
                          </span>

                          <span style={{ fontSize: '0.8125rem' }}>
                            <span className="tabular-nums" style={{ fontWeight: 600 }}>
                              {formatPct(bucket.actualPct, false, 1)}
                            </span>
                            <span className="text-muted">
                              {' '}
                              · <MoneyText amount={bucket.spentCad} currency="CAD" compact />
                            </span>
                          </span>
                        </div>

                        <div className="progress-track">
                          <div
                            className={`progress-fill ${fillClass}`}
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </Link>
                    );
                  })}
                </div>

                {data.budgetSummary.topOverspent.length > 0 ? (
                  <div className="overview-overspent-box stack-xs">
                    <div className="row-sm" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                      <AlertTriangle size={14} className="text-warning" />
                      <span>Categories above monthly limit</span>
                    </div>
                    {data.budgetSummary.topOverspent.map((item) => (
                      <Link
                        key={item.category}
                        to={buildTransactionsHref({
                          category: item.category,
                          from: cashFlowRange?.from,
                          to: cashFlowRange?.to,
                          includeTransfers: false,
                        })}
                        className="overview-overspent-row overview-overspent-row--link"
                      >
                        <span>{item.category}</span>
                        <span className="text-negative">
                          <MoneyText amount={item.spentCad} currency="CAD" /> /{' '}
                          <MoneyText amount={item.limitCad} currency="CAD" />
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <Link
                    to={buildBudgetHref({
                      tab: 'categories',
                      month: data.cashFlowThisMonth.month,
                    })}
                    className="subtle-panel text-secondary overview-within-limits-link"
                    style={{ fontSize: '0.8125rem' }}
                  >
                    <span>All budgeted categories are within monthly limits.</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </Link>
                )}
              </div>
            </div>
          </section>

          {/* TFSA / RRSP / FHSA Registered Room Strip */}
          <section className="card" aria-label="Registered contribution room">
            <div className="card-header">
              <div>
                <h2 className="card-title">Registered Contribution Room (CRA)</h2>
                <p className="card-subtitle">
                  YTD contributions vs available TFSA, RRSP, and FHSA room
                </p>
              </div>
              <Link
                to={buildAccountsHref({
                  tab: 'accounts',
                  section: 'rooms',
                  hash: 'registered-rooms',
                })}
                className="btn btn-ghost btn-sm"
              >
                <span>Adjust Room</span>
                <ArrowRight size={14} />
              </Link>
            </div>

            <div className="card-body">
              {sortedRooms.length === 0 ? (
                <EmptyState
                  compact
                  title="No registered limits configured"
                  description="Configure your 2026 TFSA, RRSP, and FHSA contribution room in Accounts."
                  action={
                    <Link
                      to={buildAccountsHref({
                        tab: 'accounts',
                        section: 'rooms',
                        hash: 'registered-rooms',
                      })}
                      className="btn btn-secondary btn-sm"
                    >
                      Configure Room
                    </Link>
                  }
                />
              ) : (
                <div className="grid-3">
                  {sortedRooms.map((room) => {
                    const barTone =
                      room.utilizationPct >= 95
                        ? 'is-positive'
                        : room.utilizationPct >= 75
                          ? 'is-benchmark'
                          : '';
                    return (
                      <Link
                        key={room.id}
                        to={buildInvestmentsHref({
                          tab: 'contribution',
                          accountType: room.accountType,
                        })}
                        className="overview-room-card overview-room-card--link"
                      >
                        <div className="row-between">
                          <span className="micro-label" style={{ color: 'var(--text-primary)' }}>
                            {room.accountType.toUpperCase()} · {room.taxYear}
                          </span>
                          <StatusBadge
                            tone={room.remainingRoom <= 0 ? 'positive' : 'neutral'}
                            label={`${formatPct(room.utilizationPct, false, 0)} used`}
                          />
                        </div>

                        <div>
                          <div className="overview-room-remaining">
                            <MoneyText amount={room.remainingRoom} currency="CAD" />
                          </div>
                          <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                            remaining contribution room
                          </div>
                        </div>

                        <div className="progress-track">
                          <div
                            className={`progress-fill ${barTone}`}
                            style={{ width: `${Math.min(100, Math.max(0, room.utilizationPct))}%` }}
                          />
                        </div>

                        <div
                          className="row-between text-secondary"
                          style={{ fontSize: '0.78rem' }}
                        >
                          <span>
                            YTD <MoneyText amount={room.ytdContributions} currency="CAD" />
                          </span>
                          <span>
                            of <MoneyText amount={room.totalRoom} currency="CAD" />
                          </span>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Recent Activity & Institution Sync Health */}
          <section className="grid-asymmetric">
            {/* Recent Activity (10 latest transactions) */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Recent Activity</h2>
                  <p className="card-subtitle">Latest 10 posted transactions across accounts</p>
                </div>
                <Link to={buildTransactionsHref()} className="btn btn-ghost btn-sm">
                  <span>All Transactions</span>
                  <ArrowRight size={14} />
                </Link>
              </div>

              <div className="card-body-flush">
                {data.recentTransactions.length === 0 ? (
                  <EmptyState
                    compact
                    title="No recent transactions"
                    description="Import an NBC / NBDB CSV or OFX statement to populate your transaction ledger."
                    action={
                      <Link
                        to={buildAccountsHref({ tab: 'import' })}
                        className="btn btn-secondary btn-sm"
                      >
                        Import Statement
                      </Link>
                    }
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Merchant / Account</th>
                          <th>Category</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.recentTransactions.slice(0, 10).map((tx) => {
                          const accName = tx.accountName || accountNameById.get(tx.accountId);
                          const txHref = buildTransactionHref(tx);
                          const txRange = getMonthRangeForDate(tx.date);
                          return (
                            <tr
                              key={tx.id}
                              className="overview-tx-row-link"
                              tabIndex={0}
                              role="link"
                              aria-label={`View transaction ${tx.merchant || tx.description}`}
                              onClick={() => navigate(txHref)}
                              onKeyDown={(e) => {
                                if (
                                  e.target === e.currentTarget &&
                                  (e.key === 'Enter' || e.key === ' ')
                                ) {
                                  e.preventDefault();
                                  navigate(txHref);
                                }
                              }}
                            >
                              <td
                                className="tabular-nums text-secondary"
                                style={{ whiteSpace: 'nowrap', fontSize: '0.8125rem' }}
                              >
                                {formatDate(tx.date, 'short')}
                              </td>
                              <td>
                                <div className="overview-tx-merchant">
                                  {tx.merchant || tx.description}
                                </div>
                                <div className="overview-tx-sub">
                                  <Link
                                    to={buildTransactionsHref({ accountId: tx.accountId })}
                                    className="overview-tx-account-link"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {accName ?? tx.description}
                                  </Link>
                                </div>
                              </td>
                              <td>
                                <StatusBadge
                                  tone={tx.isTransfer ? 'neutral' : tx.amount > 0 ? 'positive' : 'neutral'}
                                  label={tx.isTransfer ? 'Transfer' : tx.category}
                                  to={buildTransactionsHref({
                                    category: tx.category,
                                    from: txRange?.from,
                                    to: txRange?.to,
                                    ...(tx.isTransfer ? { includeTransfers: true } : {}),
                                  })}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </td>
                              <td className="num">
                                <MoneyText
                                  amount={tx.amount}
                                  currency={tx.currency}
                                  signed
                                  colorize={!tx.isTransfer}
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
            </div>

            {/* Institution Sync Health */}
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Institution Sync Health</h2>
                  <p className="card-subtitle">
                    NBC Plaid &amp; NBDB SnapTrade live connector status ($0/mo)
                  </p>
                </div>
                <Link to={buildAccountsHref({ tab: 'sync' })} className="btn btn-ghost btn-sm">
                  <span>Live Sync</span>
                  <ArrowRight size={14} />
                </Link>
              </div>

              <div className="card-body stack-md">
                <div className="row row-wrap">
                  <StatusBadge
                    tone="positive"
                    dot
                    label={`${data.connectionsHealth.connected} Connected`}
                    to={buildAccountsHref({ tab: 'sync', status: 'connected' })}
                  />
                  {data.connectionsHealth.needsReauth > 0 ? (
                    <StatusBadge
                      tone="warning"
                      dot
                      label={`${data.connectionsHealth.needsReauth} Needs 2FA`}
                      to={buildAccountsHref({ tab: 'sync', status: 'needs_reauth' })}
                    />
                  ) : null}
                  {data.connectionsHealth.error > 0 ? (
                    <StatusBadge
                      tone="negative"
                      dot
                      label={`${data.connectionsHealth.error} Error`}
                      to={buildAccountsHref({ tab: 'sync', status: 'error' })}
                    />
                  ) : null}
                </div>

                {data.connectionsHealth.items.length === 0 ? (
                  <EmptyState
                    compact
                    title="No live connections linked"
                    description="Configure Plaid Trial (NBC) or SnapTrade Build (NBDB) in Live Sync, or import statements anytime."
                    action={
                      <Link
                        to={buildAccountsHref({ tab: 'sync' })}
                        className="btn btn-secondary btn-sm"
                      >
                        Configure Sync
                      </Link>
                    }
                  />
                ) : (
                  <div className="list-rows">
                    {data.connectionsHealth.items.map((conn) => {
                      const meta = connectionStatusMeta(conn.status);
                      return (
                        <Link
                          key={conn.id}
                          to={buildAccountsHref({ tab: 'sync', connectionId: conn.id })}
                          className="overview-conn-row overview-conn-row--link"
                        >
                          <div className="stack-xs" style={{ minWidth: 0 }}>
                            <div className="row-sm row-wrap">
                              <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                                {conn.institutionName}
                              </span>
                              <span
                                className="micro-label"
                                style={{ fontSize: '0.68rem', letterSpacing: '0.06em' }}
                              >
                                {conn.provider === 'plaid' ? 'Plaid' : 'SnapTrade'}
                              </span>
                            </div>

                            <div className="text-muted" style={{ fontSize: '0.78rem' }}>
                              {conn.accountCount}{' '}
                              {conn.accountCount === 1 ? 'account' : 'accounts'} · Last synced{' '}
                              {conn.lastSyncAt ? formatDate(conn.lastSyncAt, 'medium') : 'Never'}
                            </div>

                            {conn.lastError ? (
                              <div className="text-negative" style={{ fontSize: '0.78rem' }}>
                                {conn.lastError}
                              </div>
                            ) : null}
                          </div>

                          <StatusBadge tone={meta.tone} dot label={meta.label} />
                        </Link>
                      );
                    })}
                  </div>
                )}

                <div className="subtle-panel row-between row-wrap">
                  <span className="text-secondary" style={{ fontSize: '0.8rem' }}>
                    Plaid Update Mode keeps 2FA fresh without consuming your 10-Item lifetime cap.
                  </span>
                  <Link to={buildAccountsHref({ tab: 'sync' })} className="btn btn-secondary btn-sm">
                    Manage Sync
                  </Link>
                </div>
              </div>
            </div>
          </section>
        </>
      ) : null}

      {/* Quick Add Manual Account Modal */}
      <Modal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        title="Add Manual Account"
        subtitle="Create a local account in your active workspace"
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAddModalOpen(false)}
              disabled={savingAccount}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="overview-add-account-form"
              className="btn btn-primary"
              disabled={savingAccount}
            >
              {savingAccount ? 'Creating…' : 'Create Account'}
            </button>
          </>
        }
      >
        <form
          id="overview-add-account-form"
          onSubmit={handleAddAccountSubmit}
          className="stack-md"
        >
          <div className="grid-2">
            <div className="field">
              <label htmlFor="ov-acc-institution" className="field-label">
                Institution
              </label>
              <input
                id="ov-acc-institution"
                className="input"
                value={formInstitution}
                onChange={(e) => setFormInstitution(e.target.value)}
                placeholder="National Bank of Canada"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="ov-acc-name" className="field-label">
                Account Name
              </label>
              <input
                id="ov-acc-name"
                className="input"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="NBC Chequing / NBDB TFSA"
                required
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="ov-acc-class" className="field-label">
                Account Class
              </label>
              <select
                id="ov-acc-class"
                className="select"
                value={formClass}
                onChange={(e) => {
                  const nextClass = e.target.value as AccountClass;
                  setFormClass(nextClass);
                  setFormSubtype(DEFAULT_SUBTYPE_BY_CLASS[nextClass]);
                }}
              >
                <option value="banking">Banking</option>
                <option value="credit">Credit Card / LOC</option>
                <option value="investment">Investment (NBDB / Brokerage)</option>
                <option value="liability">Loan / Liability</option>
                <option value="asset">Custom Asset</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="ov-acc-subtype" className="field-label">
                Account Subtype
              </label>
              <select
                id="ov-acc-subtype"
                className="select"
                value={formSubtype}
                onChange={(e) => setFormSubtype(e.target.value as AccountSubtype)}
              >
                {SUBTYPES_BY_CLASS[formClass].map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="ov-acc-currency" className="field-label">
                Currency
              </label>
              <select
                id="ov-acc-currency"
                className="select"
                value={formCurrency}
                onChange={(e) => setFormCurrency(e.target.value as Currency)}
              >
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="ov-acc-balance" className="field-label">
                {formClass === 'investment' ? 'Uninvested Cash' : 'Current Balance'}
              </label>
              <input
                id="ov-acc-balance"
                type="number"
                step="0.01"
                className="input tabular-nums"
                value={formBalance}
                onChange={(e) => setFormBalance(e.target.value)}
                placeholder={formClass === 'credit' || formClass === 'liability' ? '-1640.00' : '2500.00'}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="ov-acc-mask" className="field-label">
                Last 4 Digits (Optional)
              </label>
              <input
                id="ov-acc-mask"
                className="input font-mono"
                maxLength={8}
                value={formMask}
                onChange={(e) => setFormMask(e.target.value)}
                placeholder="4821"
              />
            </div>
          </div>

          <p className="field-hint">
            Use negative balances for credit cards and loans (e.g., -1640.00). For investment
            accounts, enter uninvested cash here and add holdings on the Investments page.
          </p>
        </form>
      </Modal>
    </div>
  );
}

export default OverviewPage;
