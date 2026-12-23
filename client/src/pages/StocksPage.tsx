import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Area,
  Bar,
  Brush,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StockPlanPanel } from '../components/stocks/StockPlanPanel';
import { relativeStrengthIndex, simpleMovingAverage } from '@shared/analytics/technicals';
import {
  ArrowUpRight,
  Bell,
  Briefcase,
  ChevronDown,
  ExternalLink,
  Newspaper,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  ApiError,
  api,
  type StockAlertDto,
  type StockBatchQuote,
  type StockChartPoint,
  type StockChartRange,
  type StockDetailsResponse,
  type StockNewsItem,
  type StockPlanDto,
  type StockQuoteResponse,
  type StockRegion,
  type StockSearchResult,
} from '../api/client';
import type { DashboardAccountSummary, InvestmentsOverviewResponse } from '@shared/types/api';
import {
  DateRangePopover,
  EmptyState,
  InfoTooltip,
  InstitutionLinkButton,
  MoneyText,
  PageBackButton,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
} from '../components/ui';
import { useApp } from '../context/AppContext';
import { formatCurrency, formatDate, formatNumber, formatPct } from '../utils/format';
import { resolveInstitutionLinks } from '../utils/institutions';
import { buildInvestmentsHref } from '../utils/navigation';
import {
  CHART_BENCHMARKS,
  alignBenchmarkToStockPoints,
  computeDragBenchmarkReturn,
  type AlignedBenchmarkSeries,
  type ChartBenchmarkDef,
} from '../utils/stockBenchmarks';
import './StocksPage.css';

const REGION_OPTIONS: ReadonlyArray<SegmentedOption<StockRegion>> = [
  { value: 'all', label: 'All' },
  { value: 'ca', label: 'Canada' },
  { value: 'us', label: 'US' },
  { value: 'intl', label: 'Intl' },
];

const TIME_RANGE_OPTIONS: ReadonlyArray<SegmentedOption<StockChartRange>> = [
  { value: '15M', label: '15M' },
  { value: '1H', label: '1H' },
  { value: '1D', label: '1D' },
  { value: '1W', label: '1W' },
  { value: '1M', label: '1M' },
  { value: '3M', label: '3M' },
  { value: '6M', label: '6M' },
  { value: 'YTD', label: 'YTD' },
  { value: '1Y', label: '1Y' },
  { value: 'ALL', label: 'ALL' },
];

const VALID_STOCK_RANGES = new Set<StockChartRange>([
  '15M',
  '1H',
  '1D',
  '1W',
  '1M',
  '3M',
  '6M',
  'YTD',
  '1Y',
  'ALL',
]);

const DEFAULT_WATCHLIST = ['AAPL', 'XEQT.TO', 'VFV.TO', 'MSFT', 'NVDA'];
const WATCHLIST_STORAGE_PREFIX = 'meridian_stock_watchlist_v1_';

type StockTab = 'chart' | 'position' | 'stats' | 'news' | 'plan';

function parseStockTab(raw: string | null): StockTab | null {
  return raw === 'chart' || raw === 'position' || raw === 'stats' || raw === 'news' || raw === 'plan'
    ? raw
    : null;
}

function parseStockRange(raw: string | null): StockChartRange {
  const upper = (raw ?? '').trim().toUpperCase() as StockChartRange;
  return VALID_STOCK_RANGES.has(upper) ? upper : '1Y';
}

function parseStockRegion(raw: string | null): StockRegion {
  return raw === 'ca' || raw === 'us' || raw === 'intl' ? raw : 'all';
}

function parseIsoDateParam(raw: string | null): string {
  const clean = (raw ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : '';
}

const BENCHMARK_SYMBOL_SET = new Set(CHART_BENCHMARKS.map((b) => b.symbol));
const COMPARE_TICKER_REGEX = /^[A-Z0-9._^=-]{1,20}$/;
const CUSTOM_COMPARE_COLORS = [
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#ec4899',
  '#06b6d4',
  '#f97316',
  '#6366f1',
  '#84cc16',
];

function parseBenchmarksParam(rawValue: string, activeSym: string): string[] {
  const raw = rawValue.trim();
  if (!raw) return [];
  const upperActive = activeSym.trim().toUpperCase();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim().toUpperCase();
    if (!clean || clean === upperActive || !COMPARE_TICKER_REGEX.test(clean)) continue;
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

type EnrichedStockChartPoint = StockChartPoint & {
  isUp: boolean;
  stockPct: number | null;
  [key: string]: number | string | boolean | null | undefined;
};

function formatStaleTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function readRawLocalWatchlist(workspace: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(`${WATCHLIST_STORAGE_PREFIX}${workspace}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const cleaned = parsed
      .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
      .filter(Boolean);
    return Array.from(new Set(cleaned));
  } catch {
    return null;
  }
}

function loadWatchlist(workspace: string): string[] {
  const local = readRawLocalWatchlist(workspace);
  return local && local.length > 0 ? local : DEFAULT_WATCHLIST;
}

function saveWatchlist(workspace: string, items: string[]): void {
  try {
    window.localStorage.setItem(`${WATCHLIST_STORAGE_PREFIX}${workspace}`, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function persistWatchlist(workspace: string, items: string[]): void {
  saveWatchlist(workspace, items);
  void api.stocks.saveWatchlist(items).catch(() => {
    // Keep local cache if server sync transiently fails
  });
}

function formatAxisLabel(val: string, isIntraday: boolean): string {
  if (isIntraday) {
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return val;
    return d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  }
  return formatDate(val, 'short');
}

function formatFriendlyPointLabel(val: string, isIntraday: boolean): string {
  if (isIntraday) {
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return val;
    return d.toLocaleString('en-CA', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  return formatDate(val, 'short');
}

function formatFriendlyTimeGap(fromTs: number, toTs: number, isIntraday: boolean): string {
  const diffSec = Math.max(0, toTs - fromTs);
  if (isIntraday && diffSec < 86400 * 2) {
    const totalMins = Math.round(diffSec / 60);
    if (totalMins < 1) return 'Same moment';
    if (totalMins < 60) return `${totalMins} min`;
    const hours = Math.floor(totalMins / 60);
    const remMins = totalMins % 60;
    return remMins > 0
      ? `${hours} hour${hours === 1 ? '' : 's'}, ${remMins} min`
      : `${hours} hour${hours === 1 ? '' : 's'}`;
  }

  const totalDays = Math.max(0, Math.round(diffSec / 86400));
  if (totalDays === 0) return 'Same day';
  if (totalDays === 1) return '1 day';
  if (totalDays < 14) return `${totalDays} days`;
  if (totalDays < 60) {
    const weeks = Math.floor(totalDays / 7);
    const remDays = totalDays % 7;
    return remDays > 0
      ? `${weeks} week${weeks === 1 ? '' : 's'}, ${remDays} day${remDays === 1 ? '' : 's'}`
      : `${weeks} week${weeks === 1 ? '' : 's'}`;
  }
  if (totalDays < 365) {
    const months = Math.floor(totalDays / 30.4375);
    const remDays = Math.round(totalDays - months * 30.4375);
    return remDays > 0
      ? `${months} month${months === 1 ? '' : 's'}, ${remDays} day${remDays === 1 ? '' : 's'}`
      : `${months} month${months === 1 ? '' : 's'}`;
  }
  const years = Math.floor(totalDays / 365.25);
  const remMonths = Math.round((totalDays - years * 365.25) / 30.4375);
  return remMonths > 0
    ? `${years} year${years === 1 ? '' : 's'}, ${remMonths} month${remMonths === 1 ? '' : 's'}`
    : `${years} year${years === 1 ? '' : 's'}`;
}

function formatCompactPrice(val: number, currency: string): string {
  const symbol = currency === 'CAD' || currency === 'USD' ? '$' : `${currency} `;
  if (Math.abs(val) >= 1000) return `${symbol}${formatNumber(val, 0)}`;
  if (Math.abs(val) >= 100) return `${symbol}${formatNumber(val, 1)}`;
  return `${symbol}${formatNumber(val, 2)}`;
}

function formatPriceWithCurrency(val: number, currency: string): string {
  if (currency === 'CAD' || currency === 'USD') {
    return formatCurrency(val, currency);
  }
  return `${formatNumber(val, 2)} ${currency}`;
}

function formatVolume(vol: number | null): string {
  if (vol === null || !Number.isFinite(vol)) return '—';
  if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`;
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return formatNumber(vol, 0);
}

function computeNiceYAxis(values: number[]): { domain: [number, number]; ticks: number[] } {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) {
    return { domain: [0, 100], ticks: [0, 25, 50, 75, 100] };
  }
  const minVal = Math.min(...finite);
  const maxVal = Math.max(...finite);
  const span = Math.max(maxVal - minVal, Math.abs(maxVal) * 0.02, 0.5);
  const pad = span * 0.1;
  const lo = Math.max(0, minVal - pad);
  const hi = maxVal + pad;
  const rawStep = (hi - lo) / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-6))));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const domainMin = Math.max(0, Math.floor(lo / step) * step);
  const domainMax = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = domainMin; v <= domainMax + step * 0.01; v += step) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return { domain: [domainMin, domainMax], ticks };
}

interface DragState {
  active: boolean;
  startDate: string;
  endDate: string;
  mouseX: number;
  mouseY: number;
}

function StockTooltip({
  active,
  payload,
  currency,
  isIntraday,
  symbol,
  stockColor,
  activeBenchmarks,
}: {
  active?: boolean;
  payload?: Array<{ payload?: EnrichedStockChartPoint }>;
  currency: string;
  isIntraday: boolean;
  symbol?: string;
  stockColor?: string;
  activeBenchmarks?: readonly ChartBenchmarkDef[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  const hasBenchmarks = Boolean(activeBenchmarks && activeBenchmarks.length > 0);
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{formatFriendlyPointLabel(pt.date, isIntraday)}</div>
      <div className="chart-tooltip-rows">
        <div className="chart-tooltip-row">
          <span className="chart-tooltip-name">
            {hasBenchmarks ? (
              <span className="chart-tooltip-name-wrap">
                <span
                  className="chart-tooltip-dot"
                  style={{ backgroundColor: stockColor ?? 'var(--positive)' }}
                  aria-hidden="true"
                />
                <span>{symbol ?? 'Price'}</span>
              </span>
            ) : (
              'Price'
            )}
          </span>
          <span className="chart-tooltip-val tabular-nums">
            {formatPriceWithCurrency(pt.close, currency)}
            {hasBenchmarks && pt.stockPct !== null && Number.isFinite(pt.stockPct) ? (
              <span
                className={pt.stockPct >= 0 ? 'text-positive' : 'text-negative'}
                style={{ marginLeft: 6 }}
              >
                ({formatPct(pt.stockPct, true, 2)})
              </span>
            ) : null}
          </span>
        </div>
        {hasBenchmarks
          ? activeBenchmarks!.map((b) => {
              const rawPct = pt[b.pctKey];
              if (typeof rawPct !== 'number' || !Number.isFinite(rawPct)) return null;
              return (
                <div key={b.symbol} className="chart-tooltip-row">
                  <span className="chart-tooltip-name">
                    <span className="chart-tooltip-name-wrap">
                      <span
                        className="chart-tooltip-dot"
                        style={{ backgroundColor: b.color }}
                        aria-hidden="true"
                      />
                      <span>{b.label}</span>
                    </span>
                  </span>
                  <span
                    className={`chart-tooltip-val tabular-nums ${
                      rawPct >= 0 ? 'text-positive' : 'text-negative'
                    }`}
                  >
                    {formatPct(rawPct, true, 2)}
                  </span>
                </div>
              );
            })
          : null}
        {pt.volume != null && Number.isFinite(pt.volume) ? (
          <div className="chart-tooltip-row">
            <span className="chart-tooltip-name">Volume</span>
            <span className="chart-tooltip-val tabular-nums">{formatVolume(pt.volume)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function formatMarketCap(val: number | null): string {
  if (val === null || !Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1e12) return `${(val / 1e12).toFixed(2)}T`;
  if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  return formatNumber(val, 0);
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return formatDate(iso.slice(0, 10));
}

function computeRangePct(value: number, low: number | null, high: number | null): number | null {
  if (low === null || high === null || high <= low || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, ((value - low) / (high - low)) * 100));
}

export function StocksPage() {
  const { workspace, refreshKey, bumpRefresh, notify } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [investmentAccounts, setInvestmentAccounts] = useState<DashboardAccountSummary[]>([]);
  const [investmentsData, setInvestmentsData] = useState<InvestmentsOverviewResponse | null>(null);
  const [plansBySymbol, setPlansBySymbol] = useState<Record<string, StockPlanDto>>({});
  const [alertsBySymbol, setAlertsBySymbol] = useState<Record<string, StockAlertDto[]>>({});

  useEffect(() => {
    let cancelled = false;
    api.accounts
      .list(workspace)
      .then((res) => {
        if (!cancelled) {
          setInvestmentAccounts(
            res.accounts.filter((a) => !a.isHidden && a.accountClass === 'investment'),
          );
        }
      })
      .catch(() => {
        // Non-critical shortcut link; ignore quietly
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    api.investments
      .overview('1Y')
      .then((res) => {
        if (!cancelled) setInvestmentsData(res);
      })
      .catch(() => {
        // Non-critical portfolio context; ignore quietly
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshKey]);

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
        // Non-critical plan/alert context; ignore quietly
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshKey]);

  const brokerageLinks = useMemo(
    () => resolveInstitutionLinks(investmentAccounts, 'brokerage'),
    [investmentAccounts],
  );

  const urlSymbol = (searchParams.get('symbol') || 'AAPL').trim().toUpperCase();
  const urlTab = parseStockTab(searchParams.get('tab'));
  const activeTab: StockTab = urlTab ?? 'chart';
  const range = parseStockRange(searchParams.get('range'));
  const customFrom = parseIsoDateParam(searchParams.get('from'));
  const customTo = parseIsoDateParam(searchParams.get('to'));
  const region = parseStockRegion(searchParams.get('region'));
  const urlQuery = searchParams.get('q') ?? '';
  const benchmarksParam = searchParams.get('benchmarks') ?? '';

  const [activeSymbol, setActiveSymbol] = useState<string>(urlSymbol);

  useEffect(() => {
    if (urlSymbol && urlSymbol !== activeSymbol) {
      setActiveSymbol(urlSymbol);
    }
  }, [urlSymbol, activeSymbol]);

  const selectedBenchmarks = useMemo(
    () => parseBenchmarksParam(benchmarksParam, activeSymbol),
    [benchmarksParam, activeSymbol],
  );
  const availableBenchmarks = useMemo(() => {
    const upperActive = activeSymbol.trim().toUpperCase();
    return CHART_BENCHMARKS.filter((b) => b.symbol !== upperActive);
  }, [activeSymbol]);
  const customBenchmarkDefs = useMemo<ChartBenchmarkDef[]>(() => {
    const upperActive = activeSymbol.trim().toUpperCase();
    return selectedBenchmarks
      .filter((sym) => !BENCHMARK_SYMBOL_SET.has(sym) && sym !== upperActive)
      .map((sym, idx) => ({
        symbol: sym,
        label: sym,
        dataKey: `bench_custom_${idx}`,
        pctKey: `bench_custom_${idx}_pct`,
        color: CUSTOM_COMPARE_COLORS[idx % CUSTOM_COMPARE_COLORS.length],
      }));
  }, [selectedBenchmarks, activeSymbol]);
  const activeBenchmarkDefs = useMemo<ChartBenchmarkDef[]>(
    () => [
      ...availableBenchmarks.filter((b) => selectedBenchmarks.includes(b.symbol)),
      ...customBenchmarkDefs,
    ],
    [availableBenchmarks, selectedBenchmarks, customBenchmarkDefs],
  );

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

  const setActiveTab = useCallback(
    (tab: StockTab) => {
      updateUrlParams((next) => {
        if (tab === 'chart') next.delete('tab');
        else next.set('tab', tab);
      });
    },
    [updateUrlParams],
  );

  const setRangeParam = useCallback(
    (nextRange: StockChartRange, clearCustom = true) => {
      updateUrlParams((next) => {
        if (nextRange === '1Y' && !clearCustom) next.delete('range');
        else if (nextRange === '1Y') next.delete('range');
        else next.set('range', nextRange);
        if (clearCustom) {
          next.delete('from');
          next.delete('to');
        }
      });
    },
    [updateUrlParams],
  );

  const setCustomRangeParams = useCallback(
    (from: string, to: string) => {
      updateUrlParams((next) => {
        if (from) next.set('from', from);
        else next.delete('from');
        if (to) next.set('to', to);
        else next.delete('to');
        if (from || to) {
          next.set('range', 'ALL');
        }
      });
    },
    [updateUrlParams],
  );

  const setRegionParam = useCallback(
    (nextRegion: StockRegion) => {
      updateUrlParams((next) => {
        if (nextRegion === 'all') next.delete('region');
        else next.set('region', nextRegion);
      });
    },
    [updateUrlParams],
  );

  const toggleChartBenchmark = useCallback(
    (sym: string) => {
      updateUrlParams((next) => {
        const cur = parseBenchmarksParam(next.get('benchmarks') ?? '', activeSymbol);
        const nextList = cur.includes(sym) ? cur.filter((s) => s !== sym) : [...cur, sym];
        if (nextList.length === 0) {
          next.delete('benchmarks');
        } else {
          next.set('benchmarks', nextList.join(','));
        }
      }, true);
    },
    [updateUrlParams, activeSymbol],
  );

  const addChartBenchmark = useCallback(
    (rawSym: string) => {
      const clean = rawSym.trim().toUpperCase();
      const upperActive = activeSymbol.trim().toUpperCase();
      if (!clean || clean === upperActive || !COMPARE_TICKER_REGEX.test(clean)) return;
      updateUrlParams((next) => {
        const cur = parseBenchmarksParam(next.get('benchmarks') ?? '', activeSymbol);
        if (cur.includes(clean)) return;
        next.set('benchmarks', [...cur, clean].join(','));
      }, true);
    },
    [updateUrlParams, activeSymbol],
  );

  const clearChartBenchmarks = useCallback(() => {
    updateUrlParams((next) => {
      next.delete('benchmarks');
    }, true);
  }, [updateUrlParams]);

  // Inline chart compare ticker search pill state
  const [compareTickerInput, setCompareTickerInput] = useState<string>('');
  const [compareSearchResults, setCompareSearchResults] = useState<StockSearchResult[]>([]);
  const [compareSearchOpen, setCompareSearchOpen] = useState<boolean>(false);
  const compareSearchBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const q = compareTickerInput.trim();
    if (!q) {
      setCompareSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.stocks
        .search(q, 'all')
        .then((res) => {
          if (!cancelled) setCompareSearchResults(res.results ?? []);
        })
        .catch(() => {
          if (!cancelled) setCompareSearchResults([]);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [compareTickerInput]);

  useEffect(() => {
    if (!compareSearchOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        compareSearchBoxRef.current &&
        !compareSearchBoxRef.current.contains(e.target as Node)
      ) {
        setCompareSearchOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [compareSearchOpen]);

  // Search state
  const [searchQuery, setSearchQuery] = useState<string>(urlQuery);
  const lastSyncedQueryRef = useRef<string>(urlQuery);
  useEffect(() => {
    if (urlQuery !== lastSyncedQueryRef.current) {
      lastSyncedQueryRef.current = urlQuery;
      setSearchQuery(urlQuery);
    }
  }, [urlQuery]);
  const [searchResults, setSearchResults] = useState<StockSearchResult[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const [myStocksOpen, setMyStocksOpen] = useState<boolean>(false);
  const myStocksRef = useRef<HTMLDivElement | null>(null);

  // Quote & chart state
  const [quote, setQuote] = useState<StockQuoteResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [showAvgCostLine, setShowAvgCostLine] = useState<boolean>(true);
  const [showTargetBuyLine, setShowTargetBuyLine] = useState<boolean>(true);
  const [showTargetSellLine, setShowTargetSellLine] = useState<boolean>(true);
  const [showAlertLines, setShowAlertLines] = useState<boolean>(true);
  const [showMa50, setShowMa50] = useState<boolean>(false);
  const [showMa200, setShowMa200] = useState<boolean>(false);
  const [showRsi, setShowRsi] = useState<boolean>(false);
  const [creating52wAlert, setCreating52wAlert] = useState<'near_52w_high' | 'near_52w_low' | null>(null);

  // Inline chart benchmark overlay cache & state
  const benchmarkCacheRef = useRef<Map<string, StockQuoteResponse>>(new Map());
  const [benchmarkQuotes, setBenchmarkQuotes] = useState<Record<string, StockQuoteResponse>>({});
  const [benchmarkLoading, setBenchmarkLoading] = useState<Record<string, boolean>>({});
  const [benchmarkFailed, setBenchmarkFailed] = useState<Record<string, boolean>>({});
  const [benchmarkRefreshNonce, setBenchmarkRefreshNonce] = useState<number>(0);

  // Fundamentals & News state
  const [details, setDetails] = useState<StockDetailsResponse | null>(null);
  const [news, setNews] = useState<StockNewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState<boolean>(false);

  const flashTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const flashPane = useCallback((paneId: string, scroll = true) => {
    const el = document.getElementById(paneId);
    if (!el) return;
    if (scroll) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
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
  }, []);

  const jumpToPane = useCallback(
    (tab: StockTab) => {
      setActiveTab(tab);
      if (typeof window !== 'undefined' && window.innerWidth > 640) {
        window.requestAnimationFrame(() => {
          flashPane(`stock-pane-${tab}`, true);
        });
      }
    },
    [setActiveTab, flashPane],
  );

  // Watchlist & live batch quotes (synced per profile/workspace via server)
  const [watchlist, setWatchlist] = useState<string[]>(() => loadWatchlist(workspace));
  const [watchlistQuotes, setWatchlistQuotes] = useState<Record<string, StockBatchQuote>>({});
  useEffect(() => {
    const localRaw = readRawLocalWatchlist(workspace);
    setWatchlist(localRaw !== null ? localRaw : DEFAULT_WATCHLIST);
    let cancelled = false;
    api.stocks
      .getWatchlist()
      .then((res) => {
        if (cancelled) return;
        if (res.configured && Array.isArray(res.symbols)) {
          setWatchlist(res.symbols);
          saveWatchlist(workspace, res.symbols);
        } else if (localRaw !== null) {
          // Seed server once from this device's existing local watchlist
          void api.stocks.saveWatchlist(localRaw).catch(() => {});
        }
      })
      .catch(() => {
        // Keep local cache if server fetch fails
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, refreshKey]);

  const retryTimersRef = useRef<number[]>([]);
  useEffect(() => {
    return () => {
      for (const timerId of retryTimersRef.current) {
        window.clearTimeout(timerId);
      }
      retryTimersRef.current = [];
    };
  }, [workspace]);

  const loadWatchlistQuotes = useCallback(async (symbols: string[], allowRetry = true) => {
    if (symbols.length === 0) {
      setWatchlistQuotes({});
      return;
    }
    try {
      const res = await api.stocks.batch(symbols);
      const map: Record<string, StockBatchQuote> = {};
      for (const q of res.quotes) {
        map[q.symbol.toUpperCase()] = q;
      }
      if (Object.keys(map).length > 0) {
        setWatchlistQuotes((prev) => ({ ...prev, ...map }));
      }
      if (allowRetry) {
        const missing = symbols.filter((s) => !map[s.toUpperCase()]);
        if (missing.length > 0) {
          const id = window.setTimeout(() => {
            retryTimersRef.current = retryTimersRef.current.filter((t) => t !== id);
            void loadWatchlistQuotes(missing, false);
          }, 1200);
          retryTimersRef.current.push(id);
        }
      }
    } catch {
      if (allowRetry) {
        const id = window.setTimeout(() => {
          retryTimersRef.current = retryTimersRef.current.filter((t) => t !== id);
          void loadWatchlistQuotes(symbols, false);
        }, 1200);
        retryTimersRef.current.push(id);
      }
    }
  }, []);

  useEffect(() => {
    void loadWatchlistQuotes(watchlist);
  }, [watchlist, refreshKey, loadWatchlistQuotes]);

  const isWatched = watchlist.includes(activeSymbol);
  const toggleWatchlistSymbol = (sym: string) => {
    const clean = sym.trim().toUpperCase();
    if (!clean) return;
    const exists = watchlist.includes(clean);
    const next = exists ? watchlist.filter((s) => s !== clean) : [clean, ...watchlist];
    setWatchlist(next);
    persistWatchlist(workspace, next);
    notify(
      exists ? `Removed ${clean} from Watchlist.` : `Added ${clean} to Watchlist.`,
      'info',
    );
  };
  const toggleWatchlist = () => toggleWatchlistSymbol(activeSymbol);

  const removeFromWatchlist = (sym: string) => {
    const next = watchlist.filter((s) => s !== sym);
    setWatchlist(next);
    persistWatchlist(workspace, next);
    notify(`Removed ${sym} from Watchlist.`, 'info');
  };

  const addToWatchlist = (sym: string) => {
    const clean = sym.trim().toUpperCase();
    if (!clean || watchlist.includes(clean)) return;
    const next = [clean, ...watchlist];
    setWatchlist(next);
    persistWatchlist(workspace, next);
    notify(`Added ${clean} to Watchlist.`, 'info');
  };

  // Drag-and-slide reorder state for watchlist pills
  const watchlistStripRef = useRef<HTMLDivElement | null>(null);
  const watchlistSuppressClickRef = useRef(false);
  const watchlistCardRectsRef = useRef<Array<{ symbol: string; left: number; width: number; center: number }>>([]);
  const [watchDrag, setWatchDrag] = useState<{
    symbol: string;
    startIndex: number;
    targetIndex: number;
    startX: number;
    dx: number;
    active: boolean;
  } | null>(null);
  const watchDragRef = useRef(watchDrag);
  watchDragRef.current = watchDrag;

  const startWatchlistDrag = (e: React.PointerEvent<HTMLDivElement>, sym: string, idx: number) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('.stocks-watchlist-remove')) return;
    if (watchlist.length < 2) return;

    const strip = watchlistStripRef.current;
    if (strip) {
      const cardEls = Array.from(strip.querySelectorAll<HTMLElement>('.stocks-watchlist-card'));
      watchlistCardRectsRef.current = cardEls.map((el, i) => {
        const rect = el.getBoundingClientRect();
        return {
          symbol: watchlist[i] ?? '',
          left: rect.left,
          width: rect.width,
          center: rect.left + rect.width / 2,
        };
      });
    }

    watchlistSuppressClickRef.current = false;
    setWatchDrag({
      symbol: sym,
      startIndex: idx,
      targetIndex: idx,
      startX: e.clientX,
      dx: 0,
      active: false,
    });
  };

  const watchlistRef = useRef(watchlist);
  watchlistRef.current = watchlist;

  const isWatchDragging = watchDrag !== null;
  useEffect(() => {
    if (!isWatchDragging) return;

    const onPointerMove = (e: PointerEvent) => {
      const cur = watchDragRef.current;
      if (!cur) return;
      const dx = e.clientX - cur.startX;
      const activated = cur.active || Math.abs(dx) > 6;
      if (!activated) return;

      if (!cur.active) {
        watchlistSuppressClickRef.current = true;
      }

      const rects = watchlistCardRectsRef.current;
      let targetIndex = cur.startIndex;
      if (rects.length === watchlist.length && rects[cur.startIndex]) {
        const draggedCenter = rects[cur.startIndex].center + dx;
        for (let i = 0; i < rects.length; i += 1) {
          if (i === cur.startIndex) continue;
          if (cur.startIndex < i && draggedCenter > rects[i].center) {
            targetIndex = Math.max(targetIndex, i);
          } else if (cur.startIndex > i && draggedCenter < rects[i].center) {
            targetIndex = Math.min(targetIndex, i);
          }
        }
      }

      setWatchDrag((prev) =>
        prev
          ? {
              ...prev,
              dx,
              active: true,
              targetIndex,
            }
          : null,
      );
    };

    const finishDrag = () => {
      const cur = watchDragRef.current;
      if (cur && cur.active && cur.targetIndex !== cur.startIndex) {
        const prev = watchlistRef.current;
        if (
          cur.startIndex >= 0 &&
          cur.startIndex < prev.length &&
          cur.targetIndex >= 0 &&
          cur.targetIndex < prev.length
        ) {
          const next = [...prev];
          const [moved] = next.splice(cur.startIndex, 1);
          next.splice(cur.targetIndex, 0, moved);
          setWatchlist(next);
          persistWatchlist(workspace, next);
        }
      }
      setWatchDrag(null);
      if (cur?.active) {
        window.setTimeout(() => {
          watchlistSuppressClickRef.current = false;
        }, 60);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [isWatchDragging, watchlist.length, workspace]);

  const recommendedWatchlist = useMemo(() => {
    if (!investmentsData || investmentsData.holdings.length === 0) {
      return [] as Array<{ symbol: string; reason: string }>;
    }
    const watchedSet = new Set(watchlist.map((s) => s.toUpperCase()));
    const seen = new Set<string>();
    const recs: Array<{ symbol: string; reason: string }> = [];

    const pushRec = (symbol: string, reason: string) => {
      const clean = symbol.trim().toUpperCase();
      if (!clean || watchedSet.has(clean) || seen.has(clean)) return;
      seen.add(clean);
      recs.push({ symbol: clean, reason });
    };

    const sortedHoldings = [...investmentsData.holdings].sort(
      (a, b) => b.marketValueCad - a.marketValueCad,
    );

    // 1. Direct portfolio holdings not yet watched (largest positions first)
    for (const h of sortedHoldings) {
      pushRec(h.symbol, `In your portfolio (${h.accountName})`);
      if (recs.length >= 6) return recs;
    }

    // 2. Curated peer tickers related to holdings
    const PEER_GROUPS: Array<{ symbols: RegExp; peers: string[] }> = [
      { symbols: /^(XIU|XIC|VCN|ZCN|XEQT|VEQT|ZEQT)\.TO$/, peers: ['XEQT.TO', 'VFV.TO', 'XIU.TO', 'VDY.TO', 'XEI.TO'] },
      { symbols: /^(XGD|ZGD|AEM|ABX|FNV|WPM)\.TO$|^GLD$|^GDX$|^NEM$/, peers: ['GLD', 'XGD.TO', 'FNV.TO', 'AEM.TO', 'WPM.TO'] },
      { symbols: /^(PSA|CASH|CSAV|CBIL|HISA)\.TO$/, peers: ['CASH.TO', 'CBIL.TO', 'ZAG.TO', 'XBB.TO'] },
      { symbols: /^BWET$|^(XEG|CNQ|SU|ENB)\.TO$|^USO$|^XLE$/, peers: ['XEG.TO', 'ENB.TO', 'CNQ.TO', 'XLE'] },
      { symbols: /^(VFV|VOO|SPY|ZSP|IVV|QQQ|AAPL|MSFT|NVDA|GOOGL|AMZN|META|AMD|TSLA)(\.TO)?$/, peers: ['VFV.TO', 'QQQ', 'MSFT', 'AAPL', 'NVDA'] },
      { symbols: /^(RY|TD|BNS|BMO|CM|NA|ZEB)\.TO$/, peers: ['ZEB.TO', 'VDY.TO', 'RY.TO', 'TD.TO'] },
    ];

    for (const h of sortedHoldings) {
      const upper = h.symbol.trim().toUpperCase();
      for (const group of PEER_GROUPS) {
        if (group.symbols.test(upper)) {
          for (const peer of group.peers) {
            pushRec(peer, `Related to ${upper}`);
            if (recs.length >= 6) return recs;
          }
        }
      }
    }

    // 3. Sector / geography fallback
    for (const h of sortedHoldings) {
      const sec = (h.sector || '').toLowerCase();
      if (sec.includes('tech')) pushRec('QQQ', `Related to ${h.sector}`);
      else if (sec.includes('energy')) pushRec('XLE', `Related to ${h.sector}`);
      else if (sec.includes('material') || sec.includes('gold')) pushRec('GLD', `Related to ${h.sector}`);
      else if (sec.includes('financ')) pushRec('ZEB.TO', `Related to ${h.sector}`);
      else if (h.geography === 'Canada') pushRec('XIU.TO', 'Canadian market benchmark');
      else if (h.geography === 'US') pushRec('SPY', 'US market benchmark');
      if (recs.length >= 6) return recs;
    }

    return recs;
  }, [investmentsData, watchlist]);

  // Drag-select state (matching Investments graph)
  const chartWrapRef = useRef<HTMLDivElement | null>(null);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 40, y: 40 });
  const brushDragRef = useRef(false);
  const [touchTooltipHidden, setTouchTooltipHidden] = useState(false);
  const [dragState, setDragState] = useState<DragState | null>(null);

  const clearingHoverRef = useRef(false);
  const clearChartHover = useCallback(() => {
    if (clearingHoverRef.current) return;
    const root = chartWrapRef.current;
    if (!root) return;
    clearingHoverRef.current = true;
    try {
      setTouchTooltipHidden(true);
      const targets = root.querySelectorAll('.recharts-wrapper, .recharts-surface, svg');
      for (const el of targets) {
        el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
      }
    } finally {
      clearingHoverRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!dragState?.active) return;
    const onWindowUp = () => setDragState(null);
    window.addEventListener('mouseup', onWindowUp);
    window.addEventListener('touchend', onWindowUp);
    return () => {
      window.removeEventListener('mouseup', onWindowUp);
      window.removeEventListener('touchend', onWindowUp);
    };
  }, [dragState?.active]);

  // Close search and My Stocks dropdowns on outside click or Escape
  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
      if (myStocksRef.current && !myStocksRef.current.contains(e.target as Node)) {
        setMyStocksOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setMyStocksOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Debounced Yahoo Finance search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await api.stocks.search(q, region);
        if (!cancelled) {
          setSearchResults(res.results);
          setSearchOpen(true);
        }
      } catch (err) {
        if (!cancelled) {
          setSearchResults([]);
          setSearchError(err instanceof ApiError ? err.message : 'Unable to search Yahoo Finance.');
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, region]);

  const quoteSeqRef = useRef(0);
  const loadQuote = useCallback(
    async (
      symbol: string,
      targetRange: StockChartRange,
      customRange?: { from?: string; to?: string },
      silent = false,
    ) => {
      const seq = ++quoteSeqRef.current;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      setDragState(null);
      try {
        const res = await api.stocks.quote(symbol, targetRange, customRange);
        if (seq !== quoteSeqRef.current) return;
        setQuote(res);
      } catch (err) {
        if (seq !== quoteSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : `Unable to load quote for ${symbol}.`);
      } finally {
        if (seq === quoteSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
    void loadQuote(activeSymbol, range, customRange, quote !== null && quote.symbol === activeSymbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSymbol, range, customFrom, customTo]);

  useEffect(() => {
    let cancelled = false;
    if (activeBenchmarkDefs.length === 0) {
      setBenchmarkQuotes({});
      setBenchmarkLoading({});
      setBenchmarkFailed({});
      return;
    }

    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
    const cachedQuotes: Record<string, StockQuoteResponse> = {};
    const initialLoading: Record<string, boolean> = {};
    const toFetch: Array<{ symbol: string; key: string }> = [];

    for (const def of activeBenchmarkDefs) {
      const key = `${def.symbol}|${range}|${customFrom}|${customTo}`;
      const hit = benchmarkCacheRef.current.get(key);
      if (hit) {
        cachedQuotes[def.symbol] = hit;
      } else {
        initialLoading[def.symbol] = true;
        toFetch.push({ symbol: def.symbol, key });
      }
    }

    setBenchmarkQuotes(cachedQuotes);
    setBenchmarkLoading(initialLoading);
    setBenchmarkFailed({});

    if (toFetch.length === 0) {
      return;
    }

    Promise.allSettled(
      toFetch.map((item) => api.stocks.quote(item.symbol, range, customRange)),
    ).then((results) => {
      if (cancelled) return;
      const nextQuotes: Record<string, StockQuoteResponse> = { ...cachedQuotes };
      const nextFailed: Record<string, boolean> = {};
      results.forEach((res, idx) => {
        const target = toFetch[idx];
        if (res.status === 'fulfilled' && res.value.points.length > 0) {
          benchmarkCacheRef.current.set(target.key, res.value);
          nextQuotes[target.symbol] = res.value;
        } else {
          nextFailed[target.symbol] = true;
        }
      });
      setBenchmarkQuotes(nextQuotes);
      setBenchmarkFailed(nextFailed);
      setBenchmarkLoading({});
    });

    return () => {
      cancelled = true;
    };
  }, [activeBenchmarkDefs, range, customFrom, customTo, benchmarkRefreshNonce]);

  useEffect(() => {
    let cancelled = false;
    setDetails(null);
    setNews([]);
    setNewsLoading(true);
    api.stocks
      .details(activeSymbol)
      .then((res) => {
        if (!cancelled) setDetails(res);
      })
      .catch(() => {
        // Non-critical fundamentals
      });
    api.stocks
      .news(activeSymbol)
      .then((res) => {
        if (!cancelled) setNews(res.items);
      })
      .catch(() => {
        if (!cancelled) setNews([]);
      })
      .finally(() => {
        if (!cancelled) setNewsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSymbol]);

  const myHoldingsList = useMemo(() => {
    if (!investmentsData || investmentsData.holdings.length === 0) return [];
    const grouped = new Map<
      string,
      {
        symbol: string;
        name: string;
        currency: string;
        totalShares: number;
        totalCostBasis: number;
        marketValue: number;
        marketValueCad: number;
        unrealizedGain: number;
      }
    >();
    for (const h of investmentsData.holdings) {
      const sym = h.symbol.trim().toUpperCase();
      if (!sym || h.quantity <= 0) continue;
      const existing = grouped.get(sym);
      if (existing) {
        existing.totalShares += h.quantity;
        existing.totalCostBasis += h.costBasis;
        existing.marketValue += h.marketValue;
        existing.marketValueCad += h.marketValueCad;
        existing.unrealizedGain += h.unrealizedGain;
      } else {
        grouped.set(sym, {
          symbol: sym,
          name: h.name || sym,
          currency: h.currency,
          totalShares: h.quantity,
          totalCostBasis: h.costBasis,
          marketValue: h.marketValue,
          marketValueCad: h.marketValueCad,
          unrealizedGain: h.unrealizedGain,
        });
      }
    }
    return Array.from(grouped.values())
      .map((item) => ({
        ...item,
        unrealizedGainPct:
          item.totalCostBasis > 0 ? (item.unrealizedGain / item.totalCostBasis) * 100 : 0,
      }))
      .sort((a, b) => b.marketValueCad - a.marketValueCad);
  }, [investmentsData]);

  const ownedPosition = useMemo(() => {
    if (!investmentsData) return null;
    const matches = investmentsData.holdings.filter(
      (h) => h.symbol.trim().toUpperCase() === activeSymbol.trim().toUpperCase(),
    );
    if (matches.length === 0) return null;
    const totalShares = matches.reduce((sum, h) => sum + h.quantity, 0);
    if (totalShares <= 0) return null;
    const totalCostBasis = matches.reduce((sum, h) => sum + h.costBasis, 0);
    const avgCost = totalCostBasis / totalShares;
    const marketValue = matches.reduce((sum, h) => sum + h.marketValue, 0);
    const marketValueCad = matches.reduce((sum, h) => sum + h.marketValueCad, 0);
    const unrealizedGain = matches.reduce((sum, h) => sum + h.unrealizedGain, 0);
    const unrealizedGainPct = totalCostBasis > 0 ? (unrealizedGain / totalCostBasis) * 100 : 0;
    const weightPct =
      investmentsData.totalPortfolioCad > 0
        ? (marketValueCad / investmentsData.totalPortfolioCad) * 100
        : 0;
    const targetWeightPct = matches.reduce((sum, h) => sum + (h.targetWeight || 0), 0);
    const weightDriftPct = weightPct - targetWeightPct;
    const accountMap = new Map<string, { id: string; name: string }>();
    const accountTypeLabels = new Set<string>();
    const formatSubtype = (raw: string | undefined): string => {
      if (!raw) return '';
      const u = raw.trim().toLowerCase();
      if (u === 'tfsa') return 'TFSA';
      if (u === 'rrsp') return 'RRSP';
      if (u === 'fhsa') return 'FHSA';
      if (u === 'resp') return 'RESP';
      if (u === 'rrif') return 'RRIF';
      if (u === 'non_reg' || u === 'non-reg' || u === 'taxable' || u === 'margin') return 'Non-Reg';
      return raw.toUpperCase();
    };
    for (const h of matches) {
      if (!accountMap.has(h.accountId)) {
        accountMap.set(h.accountId, { id: h.accountId, name: h.accountName });
      }
      const lbl = formatSubtype(h.accountSubtype);
      if (lbl) accountTypeLabels.add(lbl);
    }
    const estAnnualDivCad = matches.reduce((sum, h) => sum + (h.estimatedAnnualDividendCad || 0), 0);
    const upperSym = activeSymbol.trim().toUpperCase();
    const dividendsReceived = (investmentsData.activities ?? [])
      .filter(
        (a) =>
          a.type === 'dividend' &&
          a.symbol?.trim().toUpperCase() === upperSym &&
          a.currency === matches[0].currency,
      )
      .reduce((sum, a) => sum + Math.abs(a.amount || 0), 0);
    const totalReturn = unrealizedGain + dividendsReceived;
    const totalReturnPct = totalCostBasis > 0 ? (totalReturn / totalCostBasis) * 100 : 0;

    return {
      currency: matches[0].currency,
      totalShares,
      totalCostBasis,
      avgCost,
      marketValue,
      marketValueCad,
      unrealizedGain,
      unrealizedGainPct,
      weightPct,
      targetWeightPct,
      weightDriftPct,
      accounts: Array.from(accountMap.values()),
      accountTypes: Array.from(accountTypeLabels),
      estAnnualDivCad,
      dividendsReceived,
      totalReturn,
      totalReturnPct,
    };
  }, [investmentsData, activeSymbol]);

  const activeUpper = activeSymbol.trim().toUpperCase();
  const activePlan = plansBySymbol[activeUpper] ?? null;
  const activeAlerts = useMemo(
    () => alertsBySymbol[activeUpper] ?? [],
    [alertsBySymbol, activeUpper],
  );
  const activePriceAlerts = useMemo(
    () =>
      activeAlerts.filter(
        (a) => !a.triggeredAt && (a.kind === 'above' || a.kind === 'below') && a.threshold > 0,
      ),
    [activeAlerts],
  );

  const avgCostLineValue = useMemo(() => {
    if (!ownedPosition || !quote || !showAvgCostLine) return null;
    if (ownedPosition.currency !== quote.currency) return null;
    return ownedPosition.avgCost > 0 ? ownedPosition.avgCost : null;
  }, [ownedPosition, quote, showAvgCostLine]);

  const targetBuyLineValue = useMemo(() => {
    if (!showTargetBuyLine || !activePlan || activePlan.targetBuy == null || !(activePlan.targetBuy > 0)) {
      return null;
    }
    return activePlan.targetBuy;
  }, [showTargetBuyLine, activePlan]);

  const targetSellLineValue = useMemo(() => {
    if (!showTargetSellLine || !activePlan || activePlan.targetSell == null || !(activePlan.targetSell > 0)) {
      return null;
    }
    return activePlan.targetSell;
  }, [showTargetSellLine, activePlan]);

  const [buyLinePulse, setBuyLinePulse] = useState(false);
  const [sellLinePulse, setSellLinePulse] = useState(false);
  const [alertLinePulse, setAlertLinePulse] = useState(false);
  const prevBuyLineRef = useRef<number | null>(null);
  const prevSellLineRef = useRef<number | null>(null);
  const prevAlertKeyRef = useRef<string>('');
  const prevSymbolPulseRef = useRef<string>(activeUpper);

  useEffect(() => {
    if (prevSymbolPulseRef.current !== activeUpper) {
      prevSymbolPulseRef.current = activeUpper;
      prevBuyLineRef.current = targetBuyLineValue;
      prevSellLineRef.current = targetSellLineValue;
      prevAlertKeyRef.current = showAlertLines
        ? activePriceAlerts.map((a) => `${a.id}:${a.threshold}`).join(',')
        : '';
      setBuyLinePulse(false);
      setSellLinePulse(false);
      setAlertLinePulse(false);
      return;
    }

    let buyTimer: number | undefined;
    if (targetBuyLineValue !== null && targetBuyLineValue !== prevBuyLineRef.current) {
      setBuyLinePulse(true);
      buyTimer = window.setTimeout(() => setBuyLinePulse(false), 900);
    }
    prevBuyLineRef.current = targetBuyLineValue;

    let sellTimer: number | undefined;
    if (targetSellLineValue !== null && targetSellLineValue !== prevSellLineRef.current) {
      setSellLinePulse(true);
      sellTimer = window.setTimeout(() => setSellLinePulse(false), 900);
    }
    prevSellLineRef.current = targetSellLineValue;

    const nextAlertKey = showAlertLines
      ? activePriceAlerts.map((a) => `${a.id}:${a.threshold}`).join(',')
      : '';
    let alertTimer: number | undefined;
    if (nextAlertKey && nextAlertKey !== prevAlertKeyRef.current) {
      setAlertLinePulse(true);
      alertTimer = window.setTimeout(() => setAlertLinePulse(false), 900);
    }
    prevAlertKeyRef.current = nextAlertKey;

    return () => {
      if (buyTimer !== undefined) window.clearTimeout(buyTimer);
      if (sellTimer !== undefined) window.clearTimeout(sellTimer);
      if (alertTimer !== undefined) window.clearTimeout(alertTimer);
    };
  }, [activeUpper, targetBuyLineValue, targetSellLineValue, showAlertLines, activePriceAlerts]);

  const handlePlanChange = useCallback((saved: StockPlanDto) => {
    const sym = saved.symbol.trim().toUpperCase();
    setPlansBySymbol((prev) => ({ ...prev, [sym]: saved }));
  }, []);

  const [quickAlertBusy, setQuickAlertBusy] = useState(false);

  const hasTargetBuyAlert = useMemo(() => {
    const buy = activePlan?.targetBuy;
    if (buy == null || !(buy > 0)) return false;
    return activePriceAlerts.some(
      (a) => a.kind === 'below' && Math.abs(a.threshold - buy) < 0.001,
    );
  }, [activePlan?.targetBuy, activePriceAlerts]);

  const hasTargetSellAlert = useMemo(() => {
    const sell = activePlan?.targetSell;
    if (sell == null || !(sell > 0)) return false;
    return activePriceAlerts.some(
      (a) => a.kind === 'above' && Math.abs(a.threshold - sell) < 0.001,
    );
  }, [activePlan?.targetSell, activePriceAlerts]);

  const handleQuickTargetAlert = useCallback(async () => {
    if (!quote || !activePlan || quickAlertBusy) return;
    const buy = activePlan.targetBuy != null && activePlan.targetBuy > 0 ? activePlan.targetBuy : null;
    const sell = activePlan.targetSell != null && activePlan.targetSell > 0 ? activePlan.targetSell : null;
    const targetKind: 'below' | 'above' | null =
      buy !== null && !hasTargetBuyAlert
        ? 'below'
        : sell !== null && !hasTargetSellAlert
          ? 'above'
          : null;
    const threshold = targetKind === 'below' ? buy : targetKind === 'above' ? sell : null;
    if (!targetKind || threshold === null) {
      setShowAlertLines(true);
      setAlertLinePulse(true);
      window.setTimeout(() => setAlertLinePulse(false), 900);
      return;
    }

    setQuickAlertBusy(true);
    try {
      const created = await api.stocks.createAlert({
        symbol: activeUpper,
        kind: targetKind,
        threshold,
      });
      setAlertsBySymbol((prev) => ({
        ...prev,
        [activeUpper]: [created, ...(prev[activeUpper] ?? [])],
      }));
      setShowAlertLines(true);
      if (targetKind === 'below') setShowTargetBuyLine(true);
      else setShowTargetSellLine(true);
      setAlertLinePulse(true);
      window.setTimeout(() => setAlertLinePulse(false), 900);
      bumpRefresh();
      notify(
        `Alert armed: ${activeUpper} ${targetKind} ${formatPriceWithCurrency(threshold, quote.currency)}`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create alert', 'error');
    } finally {
      setQuickAlertBusy(false);
    }
  }, [
    quote,
    activePlan,
    quickAlertBusy,
    hasTargetBuyAlert,
    hasTargetSellAlert,
    activeUpper,
    bumpRefresh,
    notify,
  ]);

  const handleAlertsChange = useCallback(
    (nextAlerts: StockAlertDto[]) => {
      const sym = activeSymbol.trim().toUpperCase();
      setAlertsBySymbol((prev) => ({ ...prev, [sym]: nextAlerts }));
    },
    [activeSymbol],
  );

  const lastDesktopTabKeyRef = useRef<string>('');
  useEffect(() => {
    if (!urlTab || urlTab === 'chart') {
      lastDesktopTabKeyRef.current = '';
      return;
    }
    if (typeof window === 'undefined' || window.innerWidth <= 640) return;
    if (urlTab === 'position' && !ownedPosition) return;
    if (urlTab === 'stats' && !quote) return;
    const key = `${activeSymbol}:${urlTab}`;
    if (lastDesktopTabKeyRef.current === key) return;
    const el = document.getElementById(`stock-pane-${urlTab}`);
    if (!el) return;
    const timer = window.setTimeout(() => {
      lastDesktopTabKeyRef.current = key;
      flashPane(`stock-pane-${urlTab}`, true);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [urlTab, activeSymbol, ownedPosition, quote, flashPane]);

  const selectSymbol = (symbol: string) => {
    const clean = symbol.trim().toUpperCase();
    if (!clean) return;
    setActiveSymbol(clean);
    setSearchOpen(false);
    setSearchQuery('');
    lastSyncedQueryRef.current = '';
    updateUrlParams((next) => {
      next.set('symbol', clean);
      next.delete('q');
      next.delete('tab');
    }, false);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchResults.length > 0) {
      selectSymbol(searchResults[0].symbol);
    } else if (searchQuery.trim()) {
      selectSymbol(searchQuery.trim());
    }
  };

  const handleQuick52wAlert = async (alertKind: 'near_52w_high' | 'near_52w_low') => {
    const exists = activeAlerts.some((a) => !a.triggeredAt && a.kind === alertKind);
    if (exists) {
      jumpToPane('plan');
      return;
    }
    setCreating52wAlert(alertKind);
    try {
      const created = await api.stocks.createAlert({
        symbol: activeSymbol,
        kind: alertKind,
        threshold: 1,
      });
      setAlertsBySymbol((prev) => {
        const sym = activeSymbol.trim().toUpperCase();
        return { ...prev, [sym]: [created, ...(prev[sym] ?? [])] };
      });
      bumpRefresh();
      notify(
        `Alert set: ${activeSymbol} ${alertKind === 'near_52w_high' ? 'near 52W high' : 'near 52W low'}`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create 52-week alert', 'error');
    } finally {
      setCreating52wAlert(null);
    }
  };

  const alignedBenchmarks = useMemo(() => {
    if (!quote || quote.points.length === 0 || activeBenchmarkDefs.length === 0) {
      return {} as Record<string, AlignedBenchmarkSeries>;
    }
    const out: Record<string, AlignedBenchmarkSeries> = {};
    for (const def of activeBenchmarkDefs) {
      const bq = benchmarkQuotes[def.symbol];
      if (bq && bq.points.length > 0) {
        out[def.symbol] = alignBenchmarkToStockPoints(quote.points, bq.points, {
          isIntraday: quote.isIntraday,
          range,
        });
      }
    }
    return out;
  }, [quote, activeBenchmarkDefs, benchmarkQuotes, range]);

  // Drag summary
  const dragSummary = useMemo(() => {
    if (!dragState?.active || !quote || quote.points.length === 0) return null;
    const fromIdx = quote.points.findIndex((p) => p.date === dragState.startDate);
    const toIdx = quote.points.findIndex((p) => p.date === dragState.endDate);
    if (fromIdx < 0 || toIdx < 0) return null;
    const [aIdx, bIdx] = fromIdx <= toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
    const fromPt = quote.points[aIdx];
    const toPt = quote.points[bIdx];
    const diffVal = toPt.close - fromPt.close;
    const diffPct = fromPt.close > 0 ? (diffVal / fromPt.close) * 100 : 0;
    const benchmarks = activeBenchmarkDefs
      .map((def) => {
        const pct = computeDragBenchmarkReturn(alignedBenchmarks[def.symbol], aIdx, bIdx);
        return pct === null
          ? null
          : { symbol: def.symbol, label: def.label, color: def.color, pct };
      })
      .filter(
        (item): item is { symbol: string; label: string; color: string; pct: number } =>
          item !== null,
      );
    return {
      fromDate: fromPt.date,
      toDate: toPt.date,
      timeGapLabel: formatFriendlyTimeGap(fromPt.timestamp, toPt.timestamp, quote.isIntraday),
      startVal: fromPt.close,
      endVal: toPt.close,
      diffVal,
      diffPct,
      isGain: diffVal >= 0,
      benchmarks,
    };
  }, [dragState, quote, activeBenchmarkDefs, alignedBenchmarks]);

  // Period change summary (over currently visible range, or daily change for 1D)
  const periodChange = useMemo(() => {
    if (!quote || quote.points.length === 0) return null;
    if (dragSummary) {
      return {
        diffVal: dragSummary.diffVal,
        diffPct: dragSummary.diffPct,
        label: dragSummary.timeGapLabel,
        isGain: dragSummary.isGain,
      };
    }
    if (range === '1D' && !customFrom && !customTo) {
      return {
        diffVal: quote.change,
        diffPct: quote.changePct,
        label: 'Today',
        isGain: quote.change >= 0,
      };
    }
    const first = quote.points[0];
    const last = quote.points[quote.points.length - 1];
    const diffVal = last.close - first.close;
    const diffPct = first.close > 0 ? (diffVal / first.close) * 100 : 0;
    const rangeLabel =
      customFrom || customTo
        ? formatFriendlyTimeGap(first.timestamp, last.timestamp, quote.isIntraday)
        : range === '15M'
          ? 'Last 15m'
          : range === '1H'
            ? 'Last 1h'
            : range === 'ALL'
              ? 'All time'
              : range;
    return {
      diffVal,
      diffPct,
      label: rangeLabel,
      isGain: diffVal >= 0,
    };
  }, [quote, dragSummary, range, customFrom, customTo]);

  const yAxis = useMemo(() => {
    if (!quote) return { domain: [0, 100] as [number, number], ticks: [0, 25, 50, 75, 100] };
    const values = quote.points.map((p) => p.close);
    const minClose = values.length > 0 ? Math.min(...values) : quote.price;
    const maxClose = values.length > 0 ? Math.max(...values) : quote.price;
    const pushIfReasonable = (v: number | null) => {
      if (v !== null && Number.isFinite(v) && v >= minClose * 0.4 && v <= maxClose * 2.2) {
        values.push(v);
      }
    };
    if (avgCostLineValue !== null) {
      values.push(avgCostLineValue);
    }
    pushIfReasonable(targetBuyLineValue);
    pushIfReasonable(targetSellLineValue);
    if (showAlertLines) {
      for (const a of activePriceAlerts) {
        pushIfReasonable(a.threshold);
      }
    }
    for (const def of activeBenchmarkDefs) {
      const aligned = alignedBenchmarks[def.symbol];
      if (!aligned) continue;
      for (const pt of aligned.points) {
        if (pt && Number.isFinite(pt.rebasedPrice)) {
          values.push(pt.rebasedPrice);
        }
      }
    }
    return computeNiceYAxis(values);
  }, [
    quote,
    avgCostLineValue,
    targetBuyLineValue,
    targetSellLineValue,
    showAlertLines,
    activePriceAlerts,
    activeBenchmarkDefs,
    alignedBenchmarks,
  ]);

  const fundamentalItems = useMemo(() => {
    if (!quote) return [] as Array<{ label: string; value: string; href?: string; title?: string }>;
    const isOwned = Boolean(ownedPosition);
    const items: Array<{ label: string; value: string; href?: string; title?: string }> = [
      {
        label: 'Previous Close',
        value: formatPriceWithCurrency(quote.previousClose, quote.currency),
      },
      {
        label: 'Volume',
        value: formatVolume(quote.volume),
      },
    ];
    if (details?.averageVolume !== null && details?.averageVolume !== undefined) {
      items.push({ label: 'Avg Volume (3M)', value: formatVolume(details.averageVolume) });
    }
    if (details?.fiftyDayAverage !== null && details?.fiftyDayAverage !== undefined) {
      items.push({
        label: '50-Day Avg',
        value: formatPriceWithCurrency(details.fiftyDayAverage, quote.currency),
      });
    }
    if (details?.twoHundredDayAverage !== null && details?.twoHundredDayAverage !== undefined) {
      items.push({
        label: '200-Day Avg',
        value: formatPriceWithCurrency(details.twoHundredDayAverage, quote.currency),
      });
    }
    if (details?.marketCap !== null && details?.marketCap !== undefined) {
      items.push({ label: 'Market Cap', value: formatMarketCap(details.marketCap) });
    }
    if (details?.trailingPE !== null && details?.trailingPE !== undefined) {
      items.push({ label: 'Trailing P/E', value: formatNumber(details.trailingPE, 2) });
    }
    if (details?.forwardPE !== null && details?.forwardPE !== undefined) {
      items.push({ label: 'Forward P/E', value: formatNumber(details.forwardPE, 2) });
    }
    if (details?.eps !== null && details?.eps !== undefined) {
      items.push({
        label: 'EPS (TTM)',
        value: formatPriceWithCurrency(details.eps, quote.currency),
      });
    }
    const divHref = isOwned ? buildInvestmentsHref({ tab: 'dividends' }) : undefined;
    if (details?.dividendYield !== null && details?.dividendYield !== undefined) {
      items.push({
        label: 'Dividend Yield',
        value: `${details.dividendYield.toFixed(2)}%`,
        href: divHref,
        title: divHref ? 'Open Dividend Tracker in Investments' : undefined,
      });
    }
    if (details?.dividendRate !== null && details?.dividendRate !== undefined) {
      items.push({
        label: 'Annual Dividend',
        value: formatPriceWithCurrency(details.dividendRate, quote.currency),
        href: divHref,
        title: divHref ? 'Open Dividend Tracker in Investments' : undefined,
      });
    }
    if (details?.exDividendDate) {
      items.push({
        label: 'Ex-Dividend Date',
        value: formatDate(details.exDividendDate),
        href: divHref,
        title: divHref ? 'Open Dividend Tracker in Investments' : undefined,
      });
    }
    if (details?.beta !== null && details?.beta !== undefined) {
      items.push({ label: 'Beta', value: formatNumber(details.beta, 2) });
    }
    if (details?.earningsDate) {
      items.push({ label: 'Next Earnings', value: formatDate(details.earningsDate) });
    }
    if (details?.beta5Y !== null && details?.beta5Y !== undefined) {
      items.push({ label: 'Beta (5Y)', value: formatNumber(details.beta5Y, 2) });
    }
    if (details?.payoutRatio !== null && details?.payoutRatio !== undefined) {
      items.push({ label: 'Payout Ratio', value: `${details.payoutRatio.toFixed(1)}%` });
    }
    if (details?.priceToBook !== null && details?.priceToBook !== undefined) {
      items.push({ label: 'P/B', value: formatNumber(details.priceToBook, 2) });
    }
    if (details?.sector) {
      items.push({
        label: 'Sector',
        value: details.industry ? `${details.sector} · ${details.industry}` : details.sector,
        href: isOwned
          ? buildInvestmentsHref({ angle: 'sector', slice: details.sector })
          : undefined,
        title: isOwned ? `View ${details.sector} allocation in Investments` : undefined,
      });
    }
    return items;
  }, [quote, details, ownedPosition]);

  const { chartPoints, maxVolume, hasVolumeBars, latestRsi } = useMemo(() => {
    if (!quote || quote.points.length === 0) {
      return {
        chartPoints: [] as EnrichedStockChartPoint[],
        maxVolume: 0,
        hasVolumeBars: false,
        latestRsi: null as number | null,
      };
    }
    const closes = quote.points.map((p) => p.close);
    const ma50Series = simpleMovingAverage(closes, 50);
    const ma200Series = simpleMovingAverage(closes, 200);
    const rsiSeries = relativeStrengthIndex(closes, 14);
    let maxV = 0;
    const firstClose = quote.points[0].close;
    const pts = quote.points.map((pt, idx) => {
      const prevClose = idx > 0 ? quote.points[idx - 1].close : quote.previousClose || pt.close;
      const vol = pt.volume ?? 0;
      if (vol > maxV) maxV = vol;
      const stockPct = firstClose > 0 ? ((pt.close - firstClose) / firstClose) * 100 : null;
      const row: EnrichedStockChartPoint = {
        ...pt,
        volume: pt.volume ?? null,
        isUp: pt.close >= prevClose,
        stockPct,
        ma50: ma50Series[idx],
        ma200: ma200Series[idx],
        rsi: rsiSeries[idx],
      };
      for (const def of activeBenchmarkDefs) {
        const alignedPt = alignedBenchmarks[def.symbol]?.points[idx] ?? null;
        if (alignedPt) {
          row[def.dataKey] = alignedPt.rebasedPrice;
          row[def.pctKey] = alignedPt.pct;
        }
      }
      return row;
    });
    const lastRsi = [...rsiSeries].reverse().find((v): v is number => v !== null) ?? null;
    return { chartPoints: pts, maxVolume: maxV, hasVolumeBars: maxV > 0, latestRsi: lastRsi };
  }, [quote, activeBenchmarkDefs, alignedBenchmarks]);

  // Color switches green/red dynamically based on gain or loss!
  const chartColor = periodChange && !periodChange.isGain ? 'var(--negative)' : 'var(--positive)';
  const chartGradientId =
    periodChange && !periodChange.isGain ? 'meridianStockLossFill' : 'meridianStockGainFill';

  return (
    <div className="page-shell stocks-page">
      <div className="page-floating-actions-bar">
        <div className="page-glass-pill">
          <InstitutionLinkButton
            size="sm"
            links={brokerageLinks}
            fallbackLabel="Open Brokerage"
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={refreshing}
            onClick={() => {
              const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
              void loadQuote(activeSymbol, range, customRange, true);
              void loadWatchlistQuotes(watchlist);
              if (activeBenchmarkDefs.length > 0) {
                for (const def of activeBenchmarkDefs) {
                  benchmarkCacheRef.current.delete(
                    `${def.symbol}|${range}|${customFrom}|${customTo}`,
                  );
                }
                setBenchmarkRefreshNonce((n) => n + 1);
              }
            }}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh Quote'}</span>
          </button>
        </div>
      </div>

      <div className="page-header page-header--glass">
        <div>
          <div className="page-title-row">
            <PageBackButton fallback="/investments" />
            <h1 className="page-title">Stocks</h1>
          </div>
          <p className="page-subtitle">
            Search any stock or ETF via Yahoo Finance with interactive range charts.
          </p>
        </div>
      </div>

      {/* Search & Region Filter */}
      <section className="card">
        <div className="card-body stocks-search-bar-body">
          <div className="stocks-search-row">
            <div className="stocks-search-wrap" ref={searchBoxRef}>
              <form onSubmit={handleSearchSubmit} className="stocks-search-form">
                <Search size={16} className="stocks-search-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="input stocks-search-input"
                  placeholder="Search ticker or company (e.g. AAPL, XEQT.TO, VFV.TO, MSFT)…"
                  value={searchQuery}
                  onFocus={() => {
                    if (searchResults.length > 0) setSearchOpen(true);
                  }}
                  onChange={(e) => {
                    const nextQ = e.target.value;
                    lastSyncedQueryRef.current = nextQ;
                    setSearchQuery(nextQ);
                    updateUrlParams((next) => {
                      if (nextQ.trim()) next.set('q', nextQ);
                      else next.delete('q');
                    });
                  }}
                  aria-label="Search stocks or ETFs"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="stocks-search-clear"
                    onClick={() => {
                      lastSyncedQueryRef.current = '';
                      setSearchQuery('');
                      setSearchResults([]);
                      setSearchOpen(false);
                      updateUrlParams((next) => {
                        next.delete('q');
                      });
                    }}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                ) : null}
              </form>

              {searchOpen && (searchResults.length > 0 || searching || searchError) ? (
                <div className="stocks-search-dropdown" role="listbox" aria-label="Search results">
                  {searching ? (
                    <div className="stocks-search-empty text-muted">Searching Yahoo Finance…</div>
                  ) : searchError ? (
                    <div className="stocks-search-empty text-negative">{searchError}</div>
                  ) : (
                    searchResults.map((item) => {
                      const watched = watchlist.includes(item.symbol.toUpperCase());
                      return (
                        <div
                          key={`${item.symbol}-${item.exchange}`}
                          className="stocks-search-option"
                          role="option"
                          aria-selected={item.symbol.toUpperCase() === activeSymbol}
                        >
                          <button
                            type="button"
                            className="stocks-search-option-main"
                            onClick={() => selectSymbol(item.symbol)}
                          >
                            <div className="stocks-search-option-left">
                              <span className="stocks-search-symbol">{item.symbol}</span>
                              <span className="stocks-search-name">{item.name}</span>
                            </div>
                            <div className="stocks-search-option-right">
                              <StatusBadge
                                tone={
                                  item.quoteType === 'INDEX'
                                    ? 'warning'
                                    : item.quoteType === 'ETF'
                                      ? 'benchmark'
                                      : 'neutral'
                                }
                                label={
                                  item.quoteType === 'INDEX'
                                    ? 'Index'
                                    : item.quoteType === 'ETF'
                                      ? 'ETF'
                                      : 'Stock'
                                }
                              />
                              <span className="stocks-search-exch">{item.exchangeDisplay}</span>
                            </div>
                          </button>
                          <button
                            type="button"
                            className={`stocks-search-star${watched ? ' is-watched' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleWatchlistSymbol(item.symbol);
                            }}
                            aria-label={
                              watched
                                ? `Remove ${item.symbol} from watchlist`
                                : `Add ${item.symbol} to watchlist`
                            }
                            aria-pressed={watched}
                            title={watched ? 'Remove from watchlist' : 'Add to watchlist'}
                          >
                            <Star size={15} fill={watched ? 'currentColor' : 'none'} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>

            {myHoldingsList.length > 0 ? (
              <div className="stocks-my-wrap" ref={myStocksRef}>
                <button
                  type="button"
                  className={`btn btn-secondary btn-sm stocks-my-trigger${
                    myStocksOpen ? ' is-open' : ''
                  }${ownedPosition ? ' has-active' : ''}`}
                  onClick={() => setMyStocksOpen((prev) => !prev)}
                  aria-haspopup="listbox"
                  aria-expanded={myStocksOpen}
                  aria-label="My Stocks dropdown"
                >
                  <Briefcase size={14} aria-hidden="true" />
                  <span>My Stocks</span>
                  <span className="stocks-my-count tabular-nums">{myHoldingsList.length}</span>
                  <ChevronDown
                    size={14}
                    className={`stocks-my-chevron${myStocksOpen ? ' is-open' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                {myStocksOpen ? (
                  <div className="stocks-my-dropdown" role="listbox" aria-label="My current holdings">
                    {myHoldingsList.map((item) => {
                      const isActive = item.symbol === activeSymbol;
                      const isGain = item.unrealizedGain > 0;
                      const isLoss = item.unrealizedGain < 0;
                      return (
                        <button
                          key={item.symbol}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className={`stocks-my-option${isActive ? ' is-active' : ''}`}
                          onClick={() => {
                            selectSymbol(item.symbol);
                            setMyStocksOpen(false);
                          }}
                        >
                          <div className="stocks-my-option-left">
                            <div className="stocks-my-symbol-line">
                              <span className="stocks-my-symbol">{item.symbol}</span>
                              <span className="stocks-my-shares tabular-nums">
                                {formatNumber(item.totalShares, item.totalShares % 1 === 0 ? 0 : 4)} sh
                              </span>
                            </div>
                            <span className="stocks-my-name">{item.name}</span>
                          </div>
                          <div className="stocks-my-option-right">
                            <span className="stocks-my-value tabular-nums">
                              {formatPriceWithCurrency(item.marketValue, item.currency)}
                            </span>
                            <span
                              className={`stocks-my-pct tabular-nums ${
                                isGain ? 'is-gain' : isLoss ? 'is-loss' : 'text-muted'
                              }`}
                            >
                              {formatPct(item.unrealizedGainPct, true, 2)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                    <Link
                      to={buildInvestmentsHref()}
                      className="stocks-my-footer"
                      onClick={() => setMyStocksOpen(false)}
                    >
                      <span>Manage all in Investments</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : null}

            <SegmentedControl
              size="sm"
              ariaLabel="Stock search region"
              options={REGION_OPTIONS}
              value={region}
              onChange={setRegionParam}
            />
          </div>

          {/* Live Watchlist Mini-Cards */}
          {watchlist.length > 0 ? (
            <div className="stocks-watchlist-row">
              <span className="stocks-watchlist-label">Watchlist</span>
              <div
                ref={watchlistStripRef}
                className={`stocks-watchlist-strip${watchDrag?.active ? ' is-reordering' : ''}`}
                role="list"
                aria-label="Saved watchlist"
              >
                {watchlist.map((sym, idx) => {
                  const upperSym = sym.toUpperCase();
                  const heldMatch = investmentsData?.holdings.find(
                    (h) => h.symbol.trim().toUpperCase() === upperSym,
                  );
                  const watchPlan = plansBySymbol[upperSym];
                  const watchAlerts = alertsBySymbol[upperSym] ?? [];
                  const hasPlanTargets = Boolean(
                    watchPlan && (watchPlan.targetBuy != null || watchPlan.targetSell != null),
                  );
                  const firedCount = watchAlerts.filter((a) => Boolean(a.triggeredAt)).length;
                  const activeCount = watchAlerts.filter((a) => !a.triggeredAt).length;
                  const snap =
                    watchlistQuotes[upperSym] ??
                    (quote && quote.symbol.toUpperCase() === upperSym
                      ? {
                          price: quote.price,
                          currency: quote.currency,
                          change: quote.change,
                          changePct: quote.changePct,
                        }
                      : heldMatch
                        ? {
                            price: heldMatch.currentPrice,
                            currency: heldMatch.currency,
                            change: heldMatch.currentPrice - heldMatch.previousClose,
                            changePct: heldMatch.dayChangePct,
                          }
                        : undefined);
                  const isActive = sym === activeSymbol;
                  const isGain = snap ? snap.change >= 0 : true;
                  const isDraggingThis = Boolean(watchDrag?.active && watchDrag.startIndex === idx);
                  let shiftX = 0;
                  if (watchDrag?.active && !isDraggingThis) {
                    const draggedWidth = watchlistCardRectsRef.current[watchDrag.startIndex]?.width ?? 132;
                    const slotStep = draggedWidth + 8;
                    if (
                      watchDrag.startIndex < watchDrag.targetIndex &&
                      idx > watchDrag.startIndex &&
                      idx <= watchDrag.targetIndex
                    ) {
                      shiftX = -slotStep;
                    } else if (
                      watchDrag.startIndex > watchDrag.targetIndex &&
                      idx >= watchDrag.targetIndex &&
                      idx < watchDrag.startIndex
                    ) {
                      shiftX = slotStep;
                    }
                  }
                  const cardStyle: React.CSSProperties | undefined = isDraggingThis
                    ? { transform: `translate3d(${watchDrag!.dx}px, 0, 0) scale(1.04)` }
                    : shiftX !== 0
                      ? { transform: `translate3d(${shiftX}px, 0, 0)` }
                      : undefined;
                  return (
                    <div
                      key={sym}
                      role="listitem"
                      style={cardStyle}
                      onPointerDown={(e) => startWatchlistDrag(e, sym, idx)}
                      className={`stocks-watchlist-card${isActive ? ' is-active' : ''}${
                        isDraggingThis ? ' is-dragging' : ''
                      }${watchDrag?.active && !isDraggingThis ? ' is-shaking' : ''}`}
                    >
                      <div className="stocks-watchlist-card-inner">
                        <button
                          type="button"
                          className="stocks-watchlist-card-btn"
                          onClick={() => {
                            if (watchlistSuppressClickRef.current) return;
                            selectSymbol(sym);
                          }}
                          aria-current={isActive ? 'true' : undefined}
                        >
                          <div className="stocks-watchlist-card-top">
                            <span className="stocks-watchlist-symbol">{sym}</span>
                            {snap ? (
                              <span
                                className={`stocks-watchlist-pct tabular-nums ${
                                  isGain ? 'is-gain' : 'is-loss'
                                }`}
                              >
                                {formatPct(snap.changePct, true, 2)}
                              </span>
                            ) : null}
                          </div>
                          {snap ? (
                            <span className="stocks-watchlist-price tabular-nums">
                              {formatPriceWithCurrency(snap.price, snap.currency)}
                            </span>
                          ) : (
                            <span className="stocks-watchlist-price text-muted">—</span>
                          )}
                          {heldMatch || hasPlanTargets || firedCount > 0 || activeCount > 0 ? (
                            <div className="stocks-watchlist-badges">
                              {heldMatch ? (
                                <span className="stocks-watch-badge is-owned">Owned</span>
                              ) : null}
                              {hasPlanTargets ? (
                                <span className="stocks-watch-badge is-plan">Plan</span>
                              ) : null}
                              {firedCount > 0 ? (
                                <span className="stocks-watch-badge is-fired">
                                  Alert{firedCount > 1 ? ` (${firedCount})` : '!'}
                                </span>
                              ) : activeCount > 0 ? (
                                <span className="stocks-watch-badge is-alert">
                                  <Bell size={9} aria-hidden="true" />
                                  <span>{activeCount}</span>
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          className="stocks-watchlist-remove"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFromWatchlist(sym);
                          }}
                          aria-label={`Remove ${sym} from watchlist`}
                          title={`Remove ${sym}`}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Recommended Watchlist Pills (based on portfolio) */}
          {recommendedWatchlist.length > 0 ? (
            <div className="stocks-watchlist-row stocks-rec-row">
              <span className="stocks-watchlist-label">Suggested</span>
              <div className="stocks-rec-pills" role="list" aria-label="Recommended stocks for watchlist">
                {recommendedWatchlist.map((rec) => (
                  <div
                    key={rec.symbol}
                    role="listitem"
                    className="stocks-rec-pill"
                    title={rec.reason}
                  >
                    <button
                      type="button"
                      className="stocks-rec-pill-label"
                      onClick={() => selectSymbol(rec.symbol)}
                      title={`Preview ${rec.symbol} (${rec.reason})`}
                    >
                      {rec.symbol}
                    </button>
                    <button
                      type="button"
                      className="stocks-rec-pill-add"
                      onClick={() => addToWatchlist(rec.symbol)}
                      aria-label={`Add ${rec.symbol} to watchlist`}
                      title={`Add ${rec.symbol} to watchlist`}
                    >
                      <Plus size={11} strokeWidth={2.5} aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* Mobile section tabs (desktop shows every section stacked) */}
      <div className="stocks-tabs" role="tablist" aria-label="Stock sections">
        {(
          [
            ['chart', 'Chart'],
            ...(ownedPosition ? ([['position', 'Position']] as Array<[StockTab, string]>) : []),
            ['stats', 'Stats'],
            ['news', 'News'],
            ['plan', 'My Plan'],
          ] as Array<[StockTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`stocks-tab${activeTab === id ? ' is-active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Main Quote & Interactive Drag Chart */}
      <section
        id="stock-pane-chart"
        className={`card stocks-pane${activeTab === 'chart' || (activeTab === 'position' && !ownedPosition) ? ' is-active-pane' : ''}`}
      >
        <div className="card-header stocks-chart-header">
          <div>
            <div className="stocks-symbol-row">
              <h2 className="card-title stocks-symbol-title">
                {quote?.symbol ?? activeSymbol}
              </h2>
              {quote ? (
                <>
                  <StatusBadge
                    tone={quote.instrumentType === 'ETF' ? 'benchmark' : 'neutral'}
                    label={quote.instrumentType === 'ETF' ? 'ETF' : 'Stock'}
                  />
                  <StatusBadge tone="neutral" label={`${quote.exchangeName} · ${quote.currency}`} />
                </>
              ) : null}
              <button
                type="button"
                className={`btn btn-ghost btn-sm stocks-star-btn ${isWatched ? 'is-watched' : ''}`}
                onClick={toggleWatchlist}
                aria-label={isWatched ? `Remove ${activeSymbol} from watchlist` : `Save ${activeSymbol} to watchlist`}
                title={isWatched ? 'Remove from watchlist' : 'Add to watchlist'}
              >
                <Star size={15} fill={isWatched ? 'currentColor' : 'none'} />
                <span>{isWatched ? 'Watching' : 'Watch'}</span>
              </button>
              <Link
                to={buildInvestmentsHref({
                  action: 'add',
                  symbol: activeSymbol,
                  name: quote?.name,
                  currency: quote?.currency,
                  price: quote?.price,
                  sector: details?.sector ?? undefined,
                })}
                className="btn btn-ghost btn-sm stocks-add-holding-btn"
                title={
                  ownedPosition
                    ? `Add more shares of ${activeSymbol} in Investments`
                    : `Add ${activeSymbol} holding in Investments`
                }
              >
                <Plus size={14} />
                <span>{ownedPosition ? 'Add Shares' : 'Add Holding'}</span>
              </Link>
            </div>
            <p className="card-subtitle">
              {quote?.name ?? 'Loading security details from Yahoo Finance…'}
            </p>
            {quote?.stale ? (
              <button
                type="button"
                className="stocks-stale-chip stocks-stale-chip--btn"
                disabled={refreshing}
                onClick={() => {
                  const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
                  void loadQuote(activeSymbol, range, customRange, true);
                }}
                title="Yahoo Finance was unreachable when this cached quote was saved. Click to retry."
              >
                <RefreshCw size={11} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
                <span>Stale · as of {formatStaleTime(quote.asOf)} · Retry</span>
              </button>
            ) : null}

            {quote && periodChange ? (
              <div className="stocks-price-hero">
                <span className="stocks-price-value tabular-nums">
                  {formatPriceWithCurrency(
                    dragSummary ? dragSummary.endVal : quote.price,
                    quote.currency,
                  )}
                </span>
                <span
                  className={`stocks-change-pill tabular-nums ${
                    periodChange.isGain ? 'is-gain' : 'is-loss'
                  }`}
                >
                  {periodChange.diffVal >= 0 ? '+' : ''}
                  {formatPriceWithCurrency(periodChange.diffVal, quote.currency)} (
                  {formatPct(periodChange.diffPct, true, 2)})
                </span>
                <span className="stocks-change-range text-muted">{periodChange.label}</span>
                {range !== '1D' || customFrom || customTo || dragSummary ? (
                  <>
                    <span
                      className={`stocks-change-pill tabular-nums ${
                        quote.change >= 0 ? 'is-gain' : 'is-loss'
                      }`}
                      title="Today's change vs. previous close"
                    >
                      {quote.change >= 0 ? '+' : ''}
                      {formatPriceWithCurrency(quote.change, quote.currency)} (
                      {formatPct(quote.changePct, true, 2)})
                    </span>
                    <span className="stocks-change-range text-muted">Today</span>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="chart-controls-stack">
            <div className="chart-range-row">
              <SegmentedControl
                size="sm"
                className="timeline-pill-scroll"
                ariaLabel="Stock chart time range"
                options={TIME_RANGE_OPTIONS}
                value={customFrom || customTo ? ('' as StockChartRange) : range}
                onChange={(nextRange) => setRangeParam(nextRange, true)}
              />
              <DateRangePopover
                variant="primary"
                fromDate={customFrom}
                toDate={customTo}
                ariaLabel="Custom stock date range"
                onChangeRange={setCustomRangeParams}
              />
            </div>
          </div>
        </div>

        <div className="card-body">
          {loading && !quote ? (
            <div className="stocks-chart-loading text-muted">Loading chart from Yahoo Finance…</div>
          ) : error ? (
            <EmptyState
              compact
              title="Unable to load quote"
              description={error}
              action={
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
                    void loadQuote(activeSymbol, range, customRange);
                  }}
                >
                  Retry
                </button>
              }
            />
          ) : !quote || quote.points.length === 0 ? (
            <EmptyState
              compact
              title="No chart history for this range"
              description="Try picking a wider time range or searching another ticker."
            />
          ) : (
            <>
              <div className="stocks-chart-hint-row">
                <span className="text-muted" style={{ fontSize: '0.8125rem' }}>
                  Click and drag on the chart to measure gain or loss over any window
                </span>
                <div className="stocks-chart-hint-actions">
                  {ownedPosition && ownedPosition.currency === quote.currency ? (
                    <>
                      <button
                        type="button"
                        className="stocks-holding-pill stocks-holding-pill--btn tabular-nums"
                        onClick={() => jumpToPane('position')}
                        title="Jump to Your Position"
                      >
                        Shares: {formatNumber(ownedPosition.totalShares, ownedPosition.totalShares % 1 === 0 ? 0 : 4)}
                      </button>
                      <button
                        type="button"
                        className="stocks-holding-pill stocks-holding-pill--btn tabular-nums"
                        onClick={() => jumpToPane('position')}
                        title="Jump to Your Position"
                      >
                        Invested: {formatPriceWithCurrency(ownedPosition.totalCostBasis, ownedPosition.currency)}
                      </button>
                      <button
                        type="button"
                        className={`stocks-holding-pill stocks-holding-pill--btn tabular-nums ${
                          ownedPosition.unrealizedGain > 0
                            ? 'is-gain'
                            : ownedPosition.unrealizedGain < 0
                              ? 'is-loss'
                              : ''
                        }`}
                        onClick={() => jumpToPane('position')}
                        title="Jump to Your Position"
                      >
                        P/L: {ownedPosition.unrealizedGain > 0 ? '+' : ''}
                        {formatPriceWithCurrency(ownedPosition.unrealizedGain, ownedPosition.currency)} (
                        {formatPct(ownedPosition.unrealizedGainPct, true, 2)})
                      </button>
                      <button
                        type="button"
                        className={`stocks-avg-toggle${showAvgCostLine ? ' is-active' : ''} ${
                          Math.abs(quote.price - ownedPosition.avgCost) < 0.005
                            ? 'is-even'
                            : quote.price > ownedPosition.avgCost
                              ? 'is-above'
                              : 'is-below'
                        }`}
                        onClick={() => setShowAvgCostLine((prev) => !prev)}
                        aria-pressed={showAvgCostLine}
                      >
                        Avg Cost: {formatPriceWithCurrency(ownedPosition.avgCost, ownedPosition.currency)}
                      </button>
                    </>
                  ) : null}
                  {activePlan?.targetBuy != null && activePlan.targetBuy > 0 ? (
                    <button
                      type="button"
                      className={`stocks-avg-toggle stocks-target-toggle is-buy${showTargetBuyLine ? ' is-active' : ''}${buyLinePulse ? ' is-pulsing' : ''}`}
                      onClick={() => setShowTargetBuyLine((prev) => !prev)}
                      aria-pressed={showTargetBuyLine}
                    >
                      Buy Target: {formatPriceWithCurrency(activePlan.targetBuy, quote.currency)}
                    </button>
                  ) : null}
                  {activePlan?.targetSell != null && activePlan.targetSell > 0 ? (
                    <button
                      type="button"
                      className={`stocks-avg-toggle stocks-target-toggle is-sell${showTargetSellLine ? ' is-active' : ''}${sellLinePulse ? ' is-pulsing' : ''}`}
                      onClick={() => setShowTargetSellLine((prev) => !prev)}
                      aria-pressed={showTargetSellLine}
                    >
                      Sell Target: {formatPriceWithCurrency(activePlan.targetSell, quote.currency)}
                    </button>
                  ) : null}
                  {(activePlan?.targetBuy != null && activePlan.targetBuy > 0) ||
                  (activePlan?.targetSell != null && activePlan.targetSell > 0) ? (
                    <button
                      type="button"
                      className={`stocks-chart-create-alert-btn${
                        (activePlan?.targetBuy == null || !(activePlan.targetBuy > 0) || hasTargetBuyAlert) &&
                        (activePlan?.targetSell == null || !(activePlan.targetSell > 0) || hasTargetSellAlert)
                          ? ' is-armed'
                          : ''
                      }${alertLinePulse ? ' is-pulsing' : ''}`}
                      onClick={() => {
                        void handleQuickTargetAlert();
                      }}
                      disabled={quickAlertBusy}
                      title="Arm a price alert from your target price and snap reference line onto chart"
                    >
                      <Bell size={13} aria-hidden="true" />
                      <span>
                        {quickAlertBusy
                          ? 'Arming…'
                          : (activePlan?.targetBuy == null ||
                                !(activePlan.targetBuy > 0) ||
                                hasTargetBuyAlert) &&
                              (activePlan?.targetSell == null ||
                                !(activePlan.targetSell > 0) ||
                                hasTargetSellAlert)
                            ? 'Alert On'
                            : 'Create Alert'}
                      </span>
                    </button>
                  ) : null}
                  {activePriceAlerts.length > 0 ? (
                    <button
                      type="button"
                      className={`stocks-avg-toggle stocks-target-toggle is-alert${showAlertLines ? ' is-active' : ''}${alertLinePulse ? ' is-pulsing' : ''}`}
                      onClick={() => setShowAlertLines((prev) => !prev)}
                      aria-pressed={showAlertLines}
                    >
                      Alerts ({activePriceAlerts.length})
                    </button>
                  ) : null}
                  <InfoTooltip
                    ariaLabel="About Stock Chart"
                    title="Interactive Yahoo Finance Chart"
                    description="Data is fetched live from Yahoo Finance. Click and drag across any portion of the chart to inspect price change, percentage return, and elapsed time. Green indicates a gain; red indicates a loss."
                    align="right"
                  />
                </div>
              </div>

              <div className="stocks-indicator-bar" role="group" aria-label="Technical indicators">
                <span className="stocks-benchmark-label">Indicators</span>
                <div className="stocks-benchmark-pills">
                  <button
                    type="button"
                    className={`stocks-benchmark-toggle${showMa50 ? ' is-active' : ''}`}
                    style={{ '--bench-color': '#3b82f6' } as CSSProperties}
                    aria-pressed={showMa50}
                    onClick={() => setShowMa50((v) => !v)}
                  >
                    <span className="stocks-benchmark-dot" aria-hidden="true" />
                    <span>MA50</span>
                  </button>
                  <button
                    type="button"
                    className={`stocks-benchmark-toggle${showMa200 ? ' is-active' : ''}`}
                    style={{ '--bench-color': '#a855f7' } as CSSProperties}
                    aria-pressed={showMa200}
                    onClick={() => setShowMa200((v) => !v)}
                  >
                    <span className="stocks-benchmark-dot" aria-hidden="true" />
                    <span>MA200</span>
                  </button>
                  <button
                    type="button"
                    className={`stocks-benchmark-toggle${showRsi ? ' is-active' : ''}`}
                    style={{ '--bench-color': '#f59e0b' } as CSSProperties}
                    aria-pressed={showRsi}
                    onClick={() => setShowRsi((v) => !v)}
                  >
                    <span className="stocks-benchmark-dot" aria-hidden="true" />
                    <span>
                      RSI(14){latestRsi !== null ? ` · ${latestRsi.toFixed(0)}` : ''}
                    </span>
                  </button>
                </div>
              </div>

              {availableBenchmarks.length > 0 ? (
                <div
                  className="stocks-benchmark-bar"
                  role="group"
                  aria-label="Compare chart with market benchmarks or tickers"
                >
                  <span className="stocks-benchmark-label">Compare</span>
                  <div className="stocks-benchmark-pills">
                    {availableBenchmarks.map((b) => {
                      const active = selectedBenchmarks.includes(b.symbol);
                      const isLoading = Boolean(benchmarkLoading[b.symbol]);
                      const hasFailed = Boolean(benchmarkFailed[b.symbol]);
                      const series = alignedBenchmarks[b.symbol];
                      const periodRet = series?.periodReturnPct ?? null;
                      return (
                        <button
                          key={b.symbol}
                          type="button"
                          className={`stocks-benchmark-toggle${active ? ' is-active' : ''}`}
                          style={{ '--bench-color': b.color } as CSSProperties}
                          aria-pressed={active}
                          onClick={() => toggleChartBenchmark(b.symbol)}
                        >
                          <span className="stocks-benchmark-dot" aria-hidden="true" />
                          <span>{b.label}</span>
                          {active ? (
                            <span
                              className={`stocks-benchmark-pct tabular-nums ${
                                !isLoading && !hasFailed && periodRet !== null
                                  ? periodRet > 0
                                    ? 'text-positive'
                                    : periodRet < 0
                                      ? 'text-negative'
                                      : 'text-muted'
                                  : 'text-muted'
                              }`}
                            >
                              {isLoading
                                ? '…'
                                : hasFailed || periodRet === null
                                  ? 'N/A'
                                  : formatPct(periodRet, true, 1)}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                    {customBenchmarkDefs.map((b) => {
                      const isLoading = Boolean(benchmarkLoading[b.symbol]);
                      const hasFailed = Boolean(benchmarkFailed[b.symbol]);
                      const series = alignedBenchmarks[b.symbol];
                      const periodRet = series?.periodReturnPct ?? null;
                      return (
                        <button
                          key={b.symbol}
                          type="button"
                          className="stocks-benchmark-toggle is-active"
                          style={{ '--bench-color': b.color } as CSSProperties}
                          aria-pressed="true"
                          title={`Remove ${b.symbol} from chart`}
                          onClick={() => toggleChartBenchmark(b.symbol)}
                        >
                          <span className="stocks-benchmark-dot" aria-hidden="true" />
                          <span>{b.label}</span>
                          <span
                            className={`stocks-benchmark-pct tabular-nums ${
                              !isLoading && !hasFailed && periodRet !== null
                                ? periodRet > 0
                                  ? 'text-positive'
                                  : periodRet < 0
                                    ? 'text-negative'
                                    : 'text-muted'
                                : 'text-muted'
                            }`}
                          >
                            {isLoading
                              ? '…'
                              : hasFailed || periodRet === null
                                ? 'N/A'
                                : formatPct(periodRet, true, 1)}
                          </span>
                          <X size={12} className="stocks-benchmark-remove-icon" aria-hidden="true" />
                        </button>
                      );
                    })}
                    <div className="stocks-benchmark-search-wrap" ref={compareSearchBoxRef}>
                      <form
                        className="stocks-benchmark-search-pill"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const firstMatch = compareSearchResults[0]?.symbol;
                          const typed = compareTickerInput.trim().toUpperCase();
                          const target = COMPARE_TICKER_REGEX.test(typed) ? typed : firstMatch;
                          if (target) {
                            addChartBenchmark(target);
                            setCompareTickerInput('');
                            setCompareSearchOpen(false);
                          }
                        }}
                      >
                        <Search size={12} className="stocks-benchmark-search-icon" aria-hidden="true" />
                        <input
                          type="text"
                          className="stocks-benchmark-search-input"
                          placeholder="Add ticker"
                          aria-label="Search ticker to compare on chart"
                          value={compareTickerInput}
                          onFocus={() => setCompareSearchOpen(true)}
                          onChange={(e) => {
                            setCompareTickerInput(e.target.value);
                            setCompareSearchOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setCompareSearchOpen(false);
                            }
                          }}
                        />
                        {compareTickerInput.trim() ? (
                          <button
                            type="submit"
                            className="stocks-benchmark-search-add"
                            aria-label="Add ticker to compare"
                            title="Add ticker"
                          >
                            <Plus size={12} />
                          </button>
                        ) : null}
                      </form>
                      {compareSearchOpen &&
                      compareTickerInput.trim() &&
                      compareSearchResults.length > 0 ? (
                        <div
                          className="stocks-benchmark-search-dropdown"
                          role="listbox"
                          aria-label="Compare ticker suggestions"
                        >
                          {compareSearchResults
                            .filter((item) => item.symbol !== activeSymbol.toUpperCase())
                            .slice(0, 6)
                            .map((item) => (
                              <button
                                key={item.symbol}
                                type="button"
                                role="option"
                                className="stocks-benchmark-search-option"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  addChartBenchmark(item.symbol);
                                  setCompareTickerInput('');
                                  setCompareSearchOpen(false);
                                }}
                              >
                                <span className="stocks-benchmark-search-sym">{item.symbol}</span>
                                <span className="stocks-benchmark-search-name">{item.name}</span>
                              </button>
                            ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {activeBenchmarkDefs.length > 0 ? (
                    <div className="stocks-benchmark-actions">
                      <span className="stocks-benchmark-note">Rebased to start</span>
                      <button
                        type="button"
                        className="stocks-benchmark-clear"
                        onClick={clearChartBenchmarks}
                      >
                        Clear
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div
                ref={chartWrapRef}
                className="perf-chart-wrap stocks-chart-wrap"
                style={{ cursor: dragState?.active ? 'col-resize' : 'crosshair' }}
                onMouseDownCapture={(e) => {
                  brushDragRef.current = Boolean(
                    (e.target as Element | null)?.closest?.('.recharts-brush'),
                  );
                }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left;
                  const y = e.clientY - rect.top;
                  lastMousePosRef.current = { x, y };
                  if (touchTooltipHidden) setTouchTooltipHidden(false);
                  if (dragState?.active) {
                    setDragState((prev) => (prev ? { ...prev, mouseX: x, mouseY: y } : null));
                  }
                }}
                onMouseLeave={() => {
                  setDragState(null);
                }}
                onTouchStart={(e) => {
                  if (e.touches.length === 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  lastMousePosRef.current = {
                    x: e.touches[0].clientX - rect.left,
                    y: e.touches[0].clientY - rect.top,
                  };
                  setTouchTooltipHidden(false);
                }}
                onTouchEnd={() => {
                  setDragState(null);
                  clearChartHover();
                }}
                onTouchCancel={() => {
                  setDragState(null);
                  clearChartHover();
                }}
              >
                {dragSummary && dragState ? (
                  <div
                    className="perf-drag-popup"
                    style={{
                      left: Math.min(
                        Math.max(12, dragState.mouseX + 14),
                        Math.max(12, (chartWrapRef.current?.clientWidth ?? 500) - 245),
                      ),
                      top: Math.max(8, dragState.mouseY - 24),
                    }}
                  >
                    <div className="perf-drag-popup-dates tabular-nums">
                      {formatFriendlyPointLabel(dragSummary.fromDate, quote.isIntraday)} →{' '}
                      {formatFriendlyPointLabel(dragSummary.toDate, quote.isIntraday)}
                    </div>
                    <div className="perf-drag-popup-gap">{dragSummary.timeGapLabel}</div>
                    <div className="perf-drag-popup-delta tabular-nums">
                      <span className={dragSummary.isGain ? 'text-positive' : 'text-negative'}>
                        {dragSummary.diffVal >= 0 ? '+' : ''}
                        {formatPriceWithCurrency(dragSummary.diffVal, quote.currency)}
                      </span>
                      <span className={dragSummary.isGain ? 'text-positive' : 'text-negative'}>
                        {formatPct(dragSummary.diffPct, true, 2)}
                      </span>
                    </div>
                    <div className="perf-drag-popup-endpoints tabular-nums">
                      <span>{formatPriceWithCurrency(dragSummary.startVal, quote.currency)}</span>
                      <span>→</span>
                      <span>{formatPriceWithCurrency(dragSummary.endVal, quote.currency)}</span>
                    </div>
                    {dragSummary.benchmarks.length > 0 ? (
                      <div className="perf-drag-popup-benchmarks">
                        {dragSummary.benchmarks.map((b) => (
                          <div key={b.symbol} className="perf-drag-popup-bench-row">
                            <span className="perf-drag-popup-bench-label">
                              <span
                                className="chart-tooltip-dot"
                                style={{ backgroundColor: b.color }}
                                aria-hidden="true"
                              />
                              <span>{b.label}</span>
                            </span>
                            <span
                              className={`tabular-nums ${
                                b.pct > 0 ? 'text-positive' : b.pct < 0 ? 'text-negative' : 'text-muted'
                              }`}
                            >
                              {formatPct(b.pct, true, 2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartPoints}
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
                      setDragState((prev) => (prev ? { ...prev, endDate: nextEnd } : null));
                    }}
                    onMouseUp={() => setDragState(null)}
                  >
                    <defs>
                      <linearGradient id={chartGradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={chartColor} stopOpacity={0.22} />
                        <stop offset="100%" stopColor={chartColor} stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      stroke="var(--chart-grid)"
                      vertical={true}
                      syncWithTicks={true}
                      strokeDasharray="3 4"
                    />
                    <XAxis
                      dataKey="date"
                      tickFormatter={(val: string) => formatAxisLabel(val, quote.isIntraday)}
                      stroke="var(--text-muted)"
                      tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                      tickLine={false}
                      axisLine={{ stroke: 'var(--border-hairline)' }}
                      minTickGap={34}
                    />
                    <YAxis
                      yAxisId="price"
                      tickFormatter={(val: number) => formatCompactPrice(val, quote.currency)}
                      stroke="var(--text-muted)"
                      tick={{
                        className: 'money-value tabular-nums',
                        fill: 'var(--text-muted)',
                        fontSize: 11,
                      }}
                      tickLine={false}
                      axisLine={false}
                      width={58}
                      domain={yAxis.domain}
                      ticks={yAxis.ticks}
                    />
                    {hasVolumeBars ? (
                      <YAxis
                        yAxisId="volume"
                        orientation="right"
                        hide
                        domain={[0, maxVolume * 4.5]}
                      />
                    ) : null}
                    {!dragState?.active ? (
                      <Tooltip
                        active={touchTooltipHidden ? false : undefined}
                        content={
                          <StockTooltip
                            currency={quote.currency}
                            isIntraday={quote.isIntraday}
                            symbol={quote.symbol}
                            stockColor={chartColor}
                            activeBenchmarks={activeBenchmarkDefs}
                          />
                        }
                      />
                    ) : null}
                    {dragSummary ? (
                      <ReferenceArea
                        yAxisId="price"
                        x1={dragSummary.fromDate}
                        x2={dragSummary.toDate}
                        fill={dragSummary.isGain ? 'var(--positive)' : 'var(--negative)'}
                        fillOpacity={0.14}
                        stroke={dragSummary.isGain ? 'var(--positive)' : 'var(--negative)'}
                        strokeOpacity={0.4}
                      />
                    ) : null}
                    {hasVolumeBars ? (
                      <Bar
                        yAxisId="volume"
                        dataKey="volume"
                        name="Volume"
                        isAnimationActive={false}
                        maxBarSize={14}
                      >
                        {chartPoints.map((pt) => (
                          <Cell
                            key={`vol-${pt.timestamp}`}
                            fill={pt.isUp ? 'var(--positive)' : 'var(--negative)'}
                            fillOpacity={0.28}
                          />
                        ))}
                      </Bar>
                    ) : null}
                    <Area
                      yAxisId="price"
                      type="monotone"
                      dataKey="close"
                      name={quote.symbol}
                      stroke={chartColor}
                      strokeWidth={2.25}
                      fill={`url(#${chartGradientId})`}
                      dot={quote.points.length <= 2}
                      activeDot={{
                        r: 4,
                        fill: chartColor,
                        stroke: 'var(--bg-surface)',
                        strokeWidth: 2,
                      }}
                      isAnimationActive={false}
                    />
                    {activeBenchmarkDefs.map((b) =>
                      alignedBenchmarks[b.symbol] ? (
                        <Line
                          key={b.symbol}
                          yAxisId="price"
                          type="monotone"
                          dataKey={b.dataKey}
                          name={b.label}
                          stroke={b.color}
                          strokeWidth={1.85}
                          dot={false}
                          activeDot={{
                            r: 3.5,
                            fill: b.color,
                            stroke: 'var(--bg-surface)',
                            strokeWidth: 1.5,
                          }}
                          connectNulls
                          isAnimationActive={false}
                        />
                      ) : null,
                    )}
                    {avgCostLineValue !== null ? (
                      <ReferenceLine
                        yAxisId="price"
                        y={avgCostLineValue}
                        stroke="var(--accent-primary)"
                        strokeDasharray="5 4"
                        strokeWidth={1.5}
                        label={{
                          value: `Avg Cost ${formatPriceWithCurrency(avgCostLineValue, quote.currency)}`,
                          position: 'insideTopRight',
                          fill: 'var(--accent-primary)',
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      />
                    ) : null}
                    {targetBuyLineValue !== null ? (
                      <ReferenceLine
                        yAxisId="price"
                        y={targetBuyLineValue}
                        stroke="var(--positive)"
                        strokeDasharray="4 4"
                        strokeWidth={buyLinePulse ? 2.4 : 1.5}
                        label={{
                          value: `Buy ${formatPriceWithCurrency(targetBuyLineValue, quote.currency)}`,
                          position: 'insideBottomRight',
                          fill: 'var(--positive)',
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      />
                    ) : null}
                    {targetSellLineValue !== null ? (
                      <ReferenceLine
                        yAxisId="price"
                        y={targetSellLineValue}
                        stroke="var(--warning)"
                        strokeDasharray="4 4"
                        strokeWidth={sellLinePulse ? 2.4 : 1.5}
                        label={{
                          value: `Sell ${formatPriceWithCurrency(targetSellLineValue, quote.currency)}`,
                          position: 'insideTopLeft',
                          fill: 'var(--warning)',
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      />
                    ) : null}
                    {showAlertLines
                      ? activePriceAlerts.map((al) => (
                          <ReferenceLine
                            key={al.id}
                            yAxisId="price"
                            y={al.threshold}
                            stroke="var(--benchmark)"
                            strokeDasharray="2 3"
                            strokeWidth={alertLinePulse ? 2.2 : 1.35}
                            label={{
                              value: `Alert ${al.kind === 'above' ? '>' : '<'} ${formatPriceWithCurrency(al.threshold, quote.currency)}`,
                              position: 'insideBottomLeft',
                              fill: 'var(--benchmark)',
                              fontSize: 10,
                              fontWeight: 600,
                            }}
                          />
                        ))
                      : null}
                    {showMa50 ? (
                      <Line
                        yAxisId="price"
                        type="monotone"
                        dataKey="ma50"
                        name="MA50"
                        stroke="#3b82f6"
                        strokeWidth={1.5}
                        dot={false}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    ) : null}
                    {showMa200 ? (
                      <Line
                        yAxisId="price"
                        type="monotone"
                        dataKey="ma200"
                        name="MA200"
                        stroke="#a855f7"
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                        dot={false}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    ) : null}
                    <Brush
                      dataKey="date"
                      height={22}
                      travellerWidth={8}
                      stroke="var(--accent-primary)"
                      fill="var(--bg-subtle)"
                      tickFormatter={(val: string) => formatAxisLabel(val, quote.isIntraday)}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {showRsi ? (
                <div className="stocks-rsi-panel" aria-label="RSI 14 technical indicator">
                  <div className="stocks-rsi-header">
                    <span className="stocks-rsi-title">RSI (14)</span>
                    <span className="stocks-rsi-meta tabular-nums">
                      {latestRsi !== null
                        ? `${latestRsi.toFixed(1)} · ${
                            latestRsi >= 70
                              ? 'Overbought (≥70)'
                              : latestRsi <= 30
                                ? 'Oversold (≤30)'
                                : 'Neutral'
                          }`
                        : 'Need at least 15 data points'}
                    </span>
                  </div>
                  <div className="stocks-rsi-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={chartPoints}
                        margin={{ top: 4, right: 8, left: 0, bottom: 2 }}
                      >
                        <CartesianGrid stroke="var(--chart-grid)" vertical={false} strokeDasharray="3 4" />
                        <XAxis dataKey="date" hide />
                        <YAxis
                          domain={[0, 100]}
                          ticks={[30, 70]}
                          width={58}
                          tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <ReferenceLine y={70} stroke="var(--negative)" strokeDasharray="3 3" strokeOpacity={0.6} />
                        <ReferenceLine y={30} stroke="var(--positive)" strokeDasharray="3 3" strokeOpacity={0.6} />
                        <Line
                          type="monotone"
                          dataKey="rsi"
                          name="RSI(14)"
                          stroke="#f59e0b"
                          strokeWidth={1.6}
                          dot={false}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>

      {/* Portfolio Position Card (only when owned) */}
      {ownedPosition ? (
        <section
          id="stock-pane-position"
          className={`card stocks-position-card stocks-pane${activeTab === 'position' ? ' is-active-pane' : ''}`}
          aria-label="Your portfolio position"
        >
          <div className="card-header stocks-section-header">
            <div className="stocks-section-title-row">
              <Briefcase size={16} className="stocks-section-icon" aria-hidden="true" />
              <h2 className="card-title">Your Position</h2>
              <div className="stocks-position-accounts">
                {ownedPosition.accountTypes.map((typeLabel) => (
                  <StatusBadge key={typeLabel} tone="benchmark" label={typeLabel} />
                ))}
                {ownedPosition.accounts.map((acc) => (
                  <StatusBadge
                    key={acc.id}
                    tone="neutral"
                    label={acc.name}
                    to={buildInvestmentsHref({ accountId: acc.id, symbol: activeSymbol })}
                    title={`View ${activeSymbol} in ${acc.name}`}
                  />
                ))}
              </div>
            </div>
            <Link
              to={buildInvestmentsHref({ symbol: activeSymbol })}
              className="btn btn-secondary btn-sm"
            >
              Manage in Investments
            </Link>
          </div>
          <div className="card-body">
            <div className="stocks-position-grid">
              <Link
                to={buildInvestmentsHref({ symbol: activeSymbol })}
                className="stocks-stat-cell stocks-stat-cell--link"
                title={`View ${activeSymbol} holdings in Investments`}
              >
                <span className="stocks-stat-label">Shares</span>
                <span className="stocks-stat-value tabular-nums">
                  {formatNumber(ownedPosition.totalShares, ownedPosition.totalShares % 1 === 0 ? 0 : 4)}
                </span>
              </Link>
              <Link
                to={buildInvestmentsHref({ tab: 'activity', activitySearch: activeSymbol })}
                className="stocks-stat-cell stocks-stat-cell--link"
                title={`View ${activeSymbol} trade activity in Investments`}
              >
                <span className="stocks-stat-label">Avg Cost</span>
                <span className="stocks-stat-value tabular-nums">
                  {ownedPosition.currency === 'CAD' || ownedPosition.currency === 'USD' ? (
                    <MoneyText amount={ownedPosition.avgCost} currency={ownedPosition.currency} />
                  ) : (
                    formatPriceWithCurrency(ownedPosition.avgCost, ownedPosition.currency)
                  )}
                </span>
              </Link>
              <Link
                to={buildInvestmentsHref({ symbol: activeSymbol })}
                className="stocks-stat-cell stocks-stat-cell--link"
                title={`Inspect ${activeSymbol} market value in Investments`}
              >
                <span className="stocks-stat-label">Market Value</span>
                <span className="stocks-stat-value tabular-nums">
                  {ownedPosition.currency === 'CAD' || ownedPosition.currency === 'USD' ? (
                    <MoneyText amount={ownedPosition.marketValue} currency={ownedPosition.currency} />
                  ) : (
                    formatPriceWithCurrency(ownedPosition.marketValue, ownedPosition.currency)
                  )}
                </span>
              </Link>
              <Link
                to={buildInvestmentsHref({ tab: 'activity', activitySearch: activeSymbol })}
                className="stocks-stat-cell stocks-stat-cell--link"
                title={`View ${activeSymbol} gain & activity history`}
              >
                <span className="stocks-stat-label">Unrealized G/L</span>
                <span
                  className={`stocks-stat-value tabular-nums ${
                    ownedPosition.unrealizedGain >= 0 ? 'text-positive' : 'text-negative'
                  }`}
                >
                  {ownedPosition.unrealizedGain >= 0 ? '+' : ''}
                  {formatPriceWithCurrency(ownedPosition.unrealizedGain, ownedPosition.currency)} (
                  {formatPct(ownedPosition.unrealizedGainPct, true, 2)})
                </span>
              </Link>
              <Link
                to={buildInvestmentsHref({ section: 'rebalance', symbol: activeSymbol })}
                className="stocks-stat-cell stocks-stat-cell--link"
                title={`Rebalance ${activeSymbol} target weight`}
              >
                <span className="stocks-stat-label">Portfolio Weight</span>
                <span className="stocks-stat-value tabular-nums">
                  {ownedPosition.weightPct.toFixed(1)}%
                </span>
                {ownedPosition.targetWeightPct > 0 ? (
                  <span className="stocks-stat-sub tabular-nums">
                    Target {ownedPosition.targetWeightPct.toFixed(1)}% ·{' '}
                    {formatPct(ownedPosition.weightDriftPct, true, 1)} drift
                  </span>
                ) : null}
              </Link>
              {ownedPosition.estAnnualDivCad > 0 || details?.dividendRate || details?.exDividendDate ? (
                <div className="stocks-stat-cell">
                  <span className="stocks-stat-label">Est. Annual Dividend</span>
                  <span className="stocks-stat-value tabular-nums">
                    {ownedPosition.estAnnualDivCad > 0 ? (
                      <MoneyText amount={ownedPosition.estAnnualDivCad} currency="CAD" />
                    ) : details?.dividendRate ? (
                      formatPriceWithCurrency(
                        details.dividendRate * ownedPosition.totalShares,
                        quote?.currency ?? ownedPosition.currency,
                      )
                    ) : (
                      '—'
                    )}
                  </span>
                  {details?.exDividendDate ? (
                    <span className="stocks-stat-sub tabular-nums">
                      Next Ex-Div {formatDate(details.exDividendDate)}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {ownedPosition.dividendsReceived > 0 ? (
                <div className="stocks-stat-cell">
                  <span className="stocks-stat-label">Total Return (incl. Div)</span>
                  <span
                    className={`stocks-stat-value tabular-nums ${
                      ownedPosition.totalReturn >= 0 ? 'text-positive' : 'text-negative'
                    }`}
                  >
                    {ownedPosition.totalReturn >= 0 ? '+' : ''}
                    {formatPriceWithCurrency(ownedPosition.totalReturn, ownedPosition.currency)} (
                    {formatPct(ownedPosition.totalReturnPct, true, 2)})
                  </span>
                  <span className="stocks-stat-sub tabular-nums">
                    Incl. {formatPriceWithCurrency(ownedPosition.dividendsReceived, ownedPosition.currency)} dividends
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* Key Stats & Fundamentals */}
      {quote ? (
        <section
          id="stock-pane-stats"
          className={`card stocks-pane${activeTab === 'stats' ? ' is-active-pane' : ''}`}
          aria-label="Key stats and fundamentals"
        >
          <div className="card-header stocks-section-header">
            <div>
              <h2 className="card-title">Key Stats &amp; Fundamentals</h2>
              <p className="card-subtitle">Daily ranges, moving averages, and available valuation metrics.</p>
            </div>
          </div>
          <div className="card-body stocks-stats-body">
            {/* Visual Day & 52-Week Range Slider Bars */}
            <div className="stocks-range-bars">
              {(() => {
                const dayPct = computeRangePct(quote.price, quote.dayLow, quote.dayHigh);
                const week52Pct = computeRangePct(
                  quote.price,
                  quote.fiftyTwoWeekLow,
                  quote.fiftyTwoWeekHigh,
                );
                const pctFromHigh =
                  quote.fiftyTwoWeekHigh && quote.fiftyTwoWeekHigh > 0
                    ? ((quote.price - quote.fiftyTwoWeekHigh) / quote.fiftyTwoWeekHigh) * 100
                    : null;
                const hasNear52wLow = activeAlerts.some(
                  (a) => !a.triggeredAt && a.kind === 'near_52w_low',
                );
                const hasNear52wHigh = activeAlerts.some(
                  (a) => !a.triggeredAt && a.kind === 'near_52w_high',
                );
                return (
                  <>
                    <div className="stocks-range-bar-card">
                      <div className="stocks-range-bar-header">
                        <span className="stocks-stat-label">Day Range</span>
                        <span className="stocks-range-bar-meta tabular-nums">
                          {quote.dayLow !== null && quote.dayHigh !== null
                            ? `${formatPriceWithCurrency(quote.dayLow, quote.currency)} – ${formatPriceWithCurrency(quote.dayHigh, quote.currency)}`
                            : '—'}
                        </span>
                      </div>
                      <div className="stocks-range-track">
                        <div
                          className="stocks-range-fill"
                          style={{ width: `${dayPct ?? 0}%` }}
                        />
                        {dayPct !== null ? (
                          <span
                            className="stocks-range-marker"
                            style={{ left: `${dayPct}%` }}
                            title={`Current: ${formatPriceWithCurrency(quote.price, quote.currency)}`}
                          />
                        ) : null}
                      </div>
                    </div>

                    <div className="stocks-range-bar-card">
                      <div className="stocks-range-bar-header">
                        <span className="stocks-stat-label">52-Week Range</span>
                        <span className="stocks-range-bar-meta tabular-nums">
                          {quote.fiftyTwoWeekLow !== null && quote.fiftyTwoWeekHigh !== null
                            ? `${formatPriceWithCurrency(quote.fiftyTwoWeekLow, quote.currency)} – ${formatPriceWithCurrency(quote.fiftyTwoWeekHigh, quote.currency)}`
                            : '—'}
                          {pctFromHigh !== null ? (
                            <span className="text-muted"> ({pctFromHigh.toFixed(1)}% vs high)</span>
                          ) : null}
                        </span>
                      </div>
                      <div className="stocks-range-track">
                        <div
                          className="stocks-range-fill"
                          style={{ width: `${week52Pct ?? 0}%` }}
                        />
                        {week52Pct !== null ? (
                          <span
                            className="stocks-range-marker"
                            style={{ left: `${week52Pct}%` }}
                            title={`Current: ${formatPriceWithCurrency(quote.price, quote.currency)}`}
                          />
                        ) : null}
                      </div>
                      {quote.fiftyTwoWeekLow !== null && quote.fiftyTwoWeekHigh !== null ? (
                        <div className="stocks-52w-actions">
                          <button
                            type="button"
                            className={`inline-jump-link${hasNear52wLow ? ' is-active' : ''}`}
                            disabled={creating52wAlert === 'near_52w_low'}
                            onClick={() => void handleQuick52wAlert('near_52w_low')}
                          >
                            <Bell size={11} aria-hidden="true" />
                            <span>
                              {hasNear52wLow ? '52W Low Alert On' : 'Alert near 52W Low'}
                            </span>
                          </button>
                          <button
                            type="button"
                            className={`inline-jump-link${hasNear52wHigh ? ' is-active' : ''}`}
                            disabled={creating52wAlert === 'near_52w_high'}
                            onClick={() => void handleQuick52wAlert('near_52w_high')}
                          >
                            <Bell size={11} aria-hidden="true" />
                            <span>
                              {hasNear52wHigh ? '52W High Alert On' : 'Alert near 52W High'}
                            </span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Clean 2-Column Fundamentals Grid */}
            <div className="stocks-fundamentals-grid">
              {fundamentalItems.map((item) =>
                item.href ? (
                  <Link
                    key={item.label}
                    to={item.href}
                    className="stocks-fundamental-row stocks-fundamental-row--link"
                    title={item.title}
                  >
                    <span className="stocks-fundamental-label">{item.label}</span>
                    <span className="stocks-fundamental-value tabular-nums">
                      {item.value} <ArrowUpRight size={12} className="stocks-fundamental-arrow" aria-hidden="true" />
                    </span>
                  </Link>
                ) : (
                  <div key={item.label} className="stocks-fundamental-row">
                    <span className="stocks-fundamental-label">{item.label}</span>
                    <span className="stocks-fundamental-value tabular-nums">{item.value}</span>
                  </div>
                ),
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* My Plan + Alerts */}
      <section
        id="stock-pane-plan"
        className={`card stocks-pane${activeTab === 'plan' ? ' is-active-pane' : ''}`}
        aria-label="My plan and alerts"
      >
        <div className="card-header stocks-section-header">
          <h2 className="card-title">My Plan · {activeSymbol}</h2>
        </div>
        <StockPlanPanel
          symbol={activeSymbol}
          price={quote?.price ?? null}
          currency={quote?.currency}
          securityName={quote?.name}
          sector={details?.sector}
          isOwned={Boolean(ownedPosition)}
          onPlanChange={handlePlanChange}
          onAlertsChange={handleAlertsChange}
        />
      </section>

      {/* Latest News Headlines */}
      <section
        id="stock-pane-news"
        className={`card stocks-pane${activeTab === 'news' ? ' is-active-pane' : ''}`}
        aria-label="Latest news"
      >
        <div className="card-header stocks-section-header">
          <div className="stocks-section-title-row">
            <Newspaper size={16} className="stocks-section-icon" aria-hidden="true" />
            <h2 className="card-title">Latest News</h2>
          </div>
        </div>
        <div className="card-body">
          {newsLoading ? (
            <div className="text-muted" style={{ fontSize: 'var(--text-sm)' }}>
              Loading headlines for {activeSymbol}…
            </div>
          ) : news.length === 0 ? (
            <EmptyState
              compact
              title="No recent headlines"
              description={`No recent Yahoo Finance news stories found for ${activeSymbol}.`}
            />
          ) : (
            <ul className="stocks-news-list">
              {news.map((item) => (
                <li key={item.link} className="stocks-news-item">
                  <a
                    href={item.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="stocks-news-link"
                  >
                    <div className="stocks-news-content">
                      <span className="stocks-news-title">{item.title}</span>
                      <span className="stocks-news-meta">
                        <span>{item.publisher}</span>
                        {item.publishedAt ? <span>· {formatRelativeTime(item.publishedAt)}</span> : null}
                      </span>
                    </div>
                    <ExternalLink size={14} className="stocks-news-ext" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
