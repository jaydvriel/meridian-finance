import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw, Search, Star, X } from 'lucide-react';
import {
  ApiError,
  api,
  type StockChartPoint,
  type StockChartRange,
  type StockQuoteResponse,
  type StockRegion,
  type StockSearchResult,
} from '../api/client';
import type { DashboardAccountSummary } from '@shared/types/api';
import {
  DateRangePopover,
  EmptyState,
  InfoTooltip,
  InstitutionLinkButton,
  MoneyText,
  SegmentedControl,
  StatusBadge,
  type SegmentedOption,
} from '../components/ui';
import { useApp } from '../context/AppContext';
import { formatCurrency, formatDate, formatNumber, formatPct } from '../utils/format';
import { resolveInstitutionLinks } from '../utils/institutions';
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

const DEFAULT_WATCHLIST = ['AAPL', 'XEQT.TO', 'VFV.TO', 'MSFT', 'NVDA'];
const WATCHLIST_STORAGE_PREFIX = 'meridian_stock_watchlist_v1_';

function loadWatchlist(workspace: string): string[] {
  try {
    const raw = window.localStorage.getItem(`${WATCHLIST_STORAGE_PREFIX}${workspace}`);
    if (!raw) return DEFAULT_WATCHLIST;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_WATCHLIST;
    const cleaned = parsed
      .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
      .filter(Boolean);
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : DEFAULT_WATCHLIST;
  } catch {
    return DEFAULT_WATCHLIST;
  }
}

function saveWatchlist(workspace: string, items: string[]): void {
  try {
    window.localStorage.setItem(`${WATCHLIST_STORAGE_PREFIX}${workspace}`, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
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
}: {
  active?: boolean;
  payload?: Array<{ payload?: StockChartPoint }>;
  currency: string;
  isIntraday: boolean;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{formatFriendlyPointLabel(pt.date, isIntraday)}</div>
      <div className="chart-tooltip-rows">
        <div className="chart-tooltip-row">
          <span className="chart-tooltip-name">Price</span>
          <span className="chart-tooltip-val tabular-nums">
            {formatPriceWithCurrency(pt.close, currency)}
          </span>
        </div>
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

export function StocksPage() {
  const { workspace, refreshKey, notify } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [investmentAccounts, setInvestmentAccounts] = useState<DashboardAccountSummary[]>([]);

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

  const brokerageLinks = useMemo(
    () => resolveInstitutionLinks(investmentAccounts, 'brokerage'),
    [investmentAccounts],
  );

  const initialSymbol = (searchParams.get('symbol') || 'AAPL').trim().toUpperCase();
  const [activeSymbol, setActiveSymbol] = useState<string>(initialSymbol);
  const [range, setRange] = useState<StockChartRange>('1Y');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');

  // Search state
  const [region, setRegion] = useState<StockRegion>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<StockSearchResult[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  // Quote & chart state
  const [quote, setQuote] = useState<StockQuoteResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Watchlist
  const [watchlist, setWatchlist] = useState<string[]>(() => loadWatchlist(workspace));
  useEffect(() => {
    setWatchlist(loadWatchlist(workspace));
  }, [workspace]);

  const isWatched = watchlist.includes(activeSymbol);
  const toggleWatchlist = () => {
    setWatchlist((prev) => {
      const next = prev.includes(activeSymbol)
        ? prev.filter((s) => s !== activeSymbol)
        : [activeSymbol, ...prev];
      saveWatchlist(workspace, next);
      notify(
        prev.includes(activeSymbol)
          ? `Removed ${activeSymbol} from Watchlist.`
          : `Added ${activeSymbol} to Watchlist.`,
        'info',
      );
      return next;
    });
  };

  // Drag-select state (matching Investments graph)
  const chartWrapRef = useRef<HTMLDivElement | null>(null);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 40, y: 40 });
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

  // Close search dropdown on outside click
  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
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

  const loadQuote = useCallback(
    async (
      symbol: string,
      targetRange: StockChartRange,
      customRange?: { from?: string; to?: string },
      silent = false,
    ) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      setDragState(null);
      try {
        const res = await api.stocks.quote(symbol, targetRange, customRange);
        setQuote(res);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : `Unable to load quote for ${symbol}.`);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    const customRange = customFrom || customTo ? { from: customFrom, to: customTo } : undefined;
    void loadQuote(activeSymbol, range, customRange, quote !== null && quote.symbol === activeSymbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSymbol, range, customFrom, customTo]);

  const selectSymbol = (symbol: string) => {
    const clean = symbol.trim().toUpperCase();
    if (!clean) return;
    setActiveSymbol(clean);
    setSearchOpen(false);
    setSearchQuery('');
    const next = new URLSearchParams(searchParams);
    next.set('symbol', clean);
    setSearchParams(next, { replace: true });
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchResults.length > 0) {
      selectSymbol(searchResults[0].symbol);
    } else if (searchQuery.trim()) {
      selectSymbol(searchQuery.trim());
    }
  };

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
    return {
      fromDate: fromPt.date,
      toDate: toPt.date,
      timeGapLabel: formatFriendlyTimeGap(fromPt.timestamp, toPt.timestamp, quote.isIntraday),
      startVal: fromPt.close,
      endVal: toPt.close,
      diffVal,
      diffPct,
      isGain: diffVal >= 0,
    };
  }, [dragState, quote]);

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
    return computeNiceYAxis(quote.points.map((p) => p.close));
  }, [quote]);

  const { chartPoints, maxVolume, hasVolumeBars } = useMemo(() => {
    if (!quote) return { chartPoints: [] as Array<StockChartPoint & { isUp: boolean }>, maxVolume: 0, hasVolumeBars: false };
    let maxV = 0;
    const pts = quote.points.map((pt, idx) => {
      const prevClose = idx > 0 ? quote.points[idx - 1].close : quote.previousClose || pt.close;
      const vol = pt.volume ?? 0;
      if (vol > maxV) maxV = vol;
      return {
        ...pt,
        volume: pt.volume ?? null,
        isUp: pt.close >= prevClose,
      };
    });
    return { chartPoints: pts, maxVolume: maxV, hasVolumeBars: maxV > 0 };
  }, [quote]);

  // Color switches green/red dynamically based on gain or loss!
  const chartColor = periodChange && !periodChange.isGain ? 'var(--negative)' : 'var(--positive)';
  const chartGradientId =
    periodChange && !periodChange.isGain ? 'meridianStockLossFill' : 'meridianStockGainFill';

  return (
    <div className="page-shell stocks-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Stocks</h1>
          <p className="page-subtitle">
            Search any stock or ETF via Yahoo Finance with interactive range charts.
          </p>
        </div>
        <div className="page-actions">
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
            }}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh Quote'}</span>
          </button>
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
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search stocks or ETFs"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="stocks-search-clear"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchResults([]);
                      setSearchOpen(false);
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
                    searchResults.map((item) => (
                      <button
                        key={`${item.symbol}-${item.exchange}`}
                        type="button"
                        className="stocks-search-option"
                        onClick={() => selectSymbol(item.symbol)}
                      >
                        <div className="stocks-search-option-left">
                          <span className="stocks-search-symbol">{item.symbol}</span>
                          <span className="stocks-search-name">{item.name}</span>
                        </div>
                        <div className="stocks-search-option-right">
                          <StatusBadge
                            tone={item.quoteType === 'ETF' ? 'benchmark' : 'neutral'}
                            label={item.quoteType === 'ETF' ? 'ETF' : 'Stock'}
                          />
                          <span className="stocks-search-exch">{item.exchangeDisplay}</span>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>

            <SegmentedControl
              size="sm"
              ariaLabel="Stock search region"
              options={REGION_OPTIONS}
              value={region}
              onChange={setRegion}
            />
          </div>

          {/* Watchlist Pills */}
          <div className="stocks-watchlist-row">
            <span className="stocks-watchlist-label">Watchlist:</span>
            <div className="stocks-watchlist-pills">
              {watchlist.map((sym) => (
                <button
                  key={sym}
                  type="button"
                  className={`stocks-watch-pill ${sym === activeSymbol ? 'is-active' : ''}`}
                  onClick={() => selectSymbol(sym)}
                >
                  {sym}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Main Quote & Interactive Drag Chart */}
      <section className="card">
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
            </div>
            <p className="card-subtitle">
              {quote?.name ?? 'Loading security details from Yahoo Finance…'}
            </p>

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
                ariaLabel="Custom stock date range"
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
                  onClick={() => void loadQuote(activeSymbol, range)}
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
                <InfoTooltip
                  ariaLabel="About Stock Chart"
                  title="Interactive Yahoo Finance Chart"
                  description="Data is fetched live from Yahoo Finance. Click and drag across any portion of the chart to inspect price change, percentage return, and elapsed time. Green indicates a gain; red indicates a loss."
                  align="right"
                />
              </div>

              <div
                ref={chartWrapRef}
                className="perf-chart-wrap stocks-chart-wrap"
                style={{ cursor: dragState?.active ? 'col-resize' : 'crosshair' }}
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
                  </div>
                ) : null}

                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartPoints}
                    margin={{ top: 10, right: 8, left: 0, bottom: 2 }}
                    onMouseDown={(state) => {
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
                          <StockTooltip currency={quote.currency} isIntraday={quote.isIntraday} />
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
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Key Quote Stats */}
      {quote ? (
        <section className="kpi-grid" aria-label="Security statistics">
          <div className="card kpi-card">
            <div className="card-body">
              <div className="kpi-label">Previous Close</div>
              <div className="kpi-value tabular-nums">
                {quote.currency === 'CAD' || quote.currency === 'USD' ? (
                  <MoneyText amount={quote.previousClose} currency={quote.currency} />
                ) : (
                  formatPriceWithCurrency(quote.previousClose, quote.currency)
                )}
              </div>
            </div>
          </div>

          <div className="card kpi-card">
            <div className="card-body">
              <div className="kpi-label">Day Range</div>
              <div className="kpi-value stocks-range-kpi tabular-nums">
                {quote.dayLow !== null && quote.dayHigh !== null
                  ? `${formatPriceWithCurrency(quote.dayLow, quote.currency)} – ${formatPriceWithCurrency(quote.dayHigh, quote.currency)}`
                  : '—'}
              </div>
            </div>
          </div>

          <div className="card kpi-card">
            <div className="card-body">
              <div className="kpi-label">52-Week Range</div>
              <div className="kpi-value stocks-range-kpi tabular-nums">
                {quote.fiftyTwoWeekLow !== null && quote.fiftyTwoWeekHigh !== null
                  ? `${formatPriceWithCurrency(quote.fiftyTwoWeekLow, quote.currency)} – ${formatPriceWithCurrency(quote.fiftyTwoWeekHigh, quote.currency)}`
                  : '—'}
              </div>
            </div>
          </div>

          <div className="card kpi-card">
            <div className="card-body">
              <div className="kpi-label">Volume</div>
              <div className="kpi-value tabular-nums">{formatVolume(quote.volume)}</div>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
