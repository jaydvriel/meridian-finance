import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Brush,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Plus, X } from 'lucide-react';
import { api, type StockChartRange, type StockCompareResponse } from '../../api/client';
import { buildStocksHref } from '../../utils/navigation';

const BENCHMARKS = [
  { value: '^GSPC', label: 'S&P 500' },
  { value: '^GSPTSE', label: 'TSX' },
  { value: 'XEQT.TO', label: 'XEQT' },
] as const;

const COMPARE_PALETTE = [
  '#f59e0b', // amber
  '#10b981', // emerald
  '#a855f7', // violet
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#f97316', // orange
  '#6366f1', // indigo
  '#84cc16', // lime
];

const BENCHMARK_LABEL_MAP: Record<string, string> = Object.fromEntries(
  BENCHMARKS.map((b) => [b.value, b.label]),
);

const TICKER_REGEX = /^[A-Z0-9._^=-]{1,20}$/;

function getSeriesLabel(sym: string): string {
  return BENCHMARK_LABEL_MAP[sym] ?? sym;
}

function splitTargets(targets: string[], activeSym: string): {
  benchmarks: string[];
  customs: string[];
} {
  const upperActive = activeSym.trim().toUpperCase();
  const benchmarks: string[] = [];
  const customs: string[] = [];
  for (const raw of targets) {
    const clean = raw.trim().toUpperCase();
    if (!clean || clean === upperActive || !TICKER_REGEX.test(clean)) continue;
    if (BENCHMARK_LABEL_MAP[clean]) {
      if (!benchmarks.includes(clean)) benchmarks.push(clean);
    } else if (!customs.includes(clean)) {
      customs.push(clean);
    }
  }
  return { benchmarks, customs };
}

function resolveCompareFetchRange(
  range: StockChartRange,
  customFrom?: string,
  customTo?: string,
): StockChartRange {
  if (!customFrom && !customTo) return range;
  if (customFrom) {
    const startMs = Date.parse(`${customFrom}T00:00:00Z`);
    if (Number.isFinite(startMs)) {
      const daysAgo = (Date.now() - startMs) / 86400000;
      if (daysAgo <= 5) return '1W';
      if (daysAgo <= 360) return '1Y';
    }
  }
  return 'ALL';
}

export interface StockCompareCardProps {
  symbol: string;
  range: StockChartRange;
  customFrom?: string;
  customTo?: string;
  watchlist?: string[];
  ownedSymbols?: string[];
  initialCompare?: string[];
  onCompareChange?: (targets: string[]) => void;
}

export function StockCompareCard({
  symbol,
  range,
  customFrom,
  customTo,
  watchlist,
  ownedSymbols,
  initialCompare,
  onCompareChange,
}: StockCompareCardProps) {
  const initialSplit = useMemo(
    () =>
      initialCompare !== undefined
        ? splitTargets(initialCompare, symbol)
        : { benchmarks: ['^GSPC'], customs: [] },
    // Only used for lazy initial mount; subsequent URL sync happens in useEffect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [selectedBenchmarks, setSelectedBenchmarks] = useState<string[]>(initialSplit.benchmarks);
  const [customTickers, setCustomTickers] = useState<string[]>(initialSplit.customs);
  const [customInput, setCustomInput] = useState('');
  const [seriesMap, setSeriesMap] = useState<Record<string, StockCompareResponse>>({});
  const [failedSymbols, setFailedSymbols] = useState<string[]>([]);

  const activeTargets = useMemo(() => {
    const upperActive = symbol.trim().toUpperCase();
    const out: string[] = [];
    for (const b of selectedBenchmarks) {
      if (b !== upperActive && !out.includes(b)) out.push(b);
    }
    for (const t of customTickers) {
      if (t !== upperActive && !out.includes(t)) out.push(t);
    }
    return out;
  }, [selectedBenchmarks, customTickers, symbol]);

  const activeKey = activeTargets.join(',');
  const initialKey = useMemo(() => {
    if (initialCompare === undefined) return null;
    const split = splitTargets(initialCompare, symbol);
    return [...split.benchmarks, ...split.customs].join(',');
  }, [initialCompare, symbol]);
  const lastInitialKeyRef = useRef<string | null>(initialKey);

  useEffect(() => {
    if (initialCompare === undefined || initialKey === null) return;
    if (initialKey === lastInitialKeyRef.current) return;
    lastInitialKeyRef.current = initialKey;
    if (initialKey === activeKey) return;
    const split = splitTargets(initialCompare, symbol);
    setSelectedBenchmarks(split.benchmarks);
    setCustomTickers(split.customs);
  }, [initialCompare, initialKey, activeKey, symbol]);

  const emitChange = useCallback(
    (nextBenchmarks: string[], nextCustoms: string[]) => {
      if (!onCompareChange) return;
      const upperActive = symbol.trim().toUpperCase();
      const merged: string[] = [];
      for (const b of nextBenchmarks) {
        if (b !== upperActive && !merged.includes(b)) merged.push(b);
      }
      for (const t of nextCustoms) {
        if (t !== upperActive && !merged.includes(t)) merged.push(t);
      }
      lastInitialKeyRef.current = merged.join(',');
      onCompareChange(merged);
    },
    [onCompareChange, symbol],
  );

  const fetchRange = useMemo(
    () => resolveCompareFetchRange(range, customFrom, customTo),
    [range, customFrom, customTo],
  );

  useEffect(() => {
    let cancelled = false;
    if (activeTargets.length === 0) {
      setSeriesMap({});
      setFailedSymbols([]);
      return;
    }

    setFailedSymbols([]);
    Promise.allSettled(
      activeTargets.map((target) => api.stocks.compare(symbol, target, fetchRange)),
    ).then((results) => {
      if (cancelled) return;
      const nextMap: Record<string, StockCompareResponse> = {};
      const nextFailed: string[] = [];
      results.forEach((res, idx) => {
        const target = activeTargets[idx];
        if (res.status === 'fulfilled' && res.value.points.length > 0) {
          nextMap[target] = res.value;
        } else {
          nextFailed.push(target);
        }
      });
      setSeriesMap(nextMap);
      setFailedSymbols(nextFailed);
    });

    return () => {
      cancelled = true;
    };
  }, [symbol, fetchRange, activeTargets]);

  const toggleBenchmark = (value: string) => {
    const nextBenchmarks = selectedBenchmarks.includes(value)
      ? selectedBenchmarks.filter((item) => item !== value)
      : [...selectedBenchmarks, value];
    setSelectedBenchmarks(nextBenchmarks);
    emitChange(nextBenchmarks, customTickers);
  };

  const addTargetTicker = (rawTicker: string) => {
    const next = rawTicker.trim().toUpperCase();
    if (!next || !TICKER_REGEX.test(next)) return;
    if (next === symbol.toUpperCase()) return;
    if (BENCHMARK_LABEL_MAP[next]) {
      const nextBenchmarks = selectedBenchmarks.includes(next)
        ? selectedBenchmarks
        : [...selectedBenchmarks, next];
      setSelectedBenchmarks(nextBenchmarks);
      emitChange(nextBenchmarks, customTickers);
    } else {
      const nextCustoms = customTickers.includes(next) ? customTickers : [...customTickers, next];
      setCustomTickers(nextCustoms);
      emitChange(selectedBenchmarks, nextCustoms);
    }
  };

  const addCustomTicker = () => {
    const next = customInput.trim().toUpperCase();
    if (!next || !TICKER_REGEX.test(next)) return;
    addTargetTicker(next);
    setCustomInput('');
  };

  const removeCustomTicker = (ticker: string) => {
    const nextCustoms = customTickers.filter((t) => t !== ticker);
    setCustomTickers(nextCustoms);
    emitChange(selectedBenchmarks, nextCustoms);
  };

  const quickSuggestions = useMemo(() => {
    const upperActive = symbol.trim().toUpperCase();
    const seen = new Set<string>([upperActive, ...customTickers, ...Object.keys(BENCHMARK_LABEL_MAP)]);
    const suggestions: Array<{ symbol: string; source: 'owned' | 'watchlist' }> = [];

    for (const sym of ownedSymbols ?? []) {
      const clean = sym.trim().toUpperCase();
      if (!clean || seen.has(clean) || !TICKER_REGEX.test(clean)) continue;
      seen.add(clean);
      suggestions.push({ symbol: clean, source: 'owned' });
      if (suggestions.length >= 6) return suggestions;
    }

    for (const sym of watchlist ?? []) {
      const clean = sym.trim().toUpperCase();
      if (!clean || seen.has(clean) || !TICKER_REGEX.test(clean)) continue;
      seen.add(clean);
      suggestions.push({ symbol: clean, source: 'watchlist' });
      if (suggestions.length >= 6) return suggestions;
    }

    return suggestions;
  }, [symbol, customTickers, ownedSymbols, watchlist]);

  const colorByTarget = useMemo(() => {
    const map: Record<string, string> = {};
    activeTargets.forEach((target, idx) => {
      map[target] = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
    });
    return map;
  }, [activeTargets]);

  const chartData = useMemo(() => {
    const loadedTargets = activeTargets.filter((t) => seriesMap[t]?.points?.length);
    if (loadedTargets.length === 0) return [];

    const hasCustom = Boolean(customFrom || customTo);
    const byDate = new Map<string, Record<string, string | number | null>>();
    for (const target of loadedTargets) {
      const resp = seriesMap[target];
      for (const pt of resp.points) {
        const day = pt.date.slice(0, 10);
        if (customFrom && day < customFrom) continue;
        if (customTo && day > customTo) continue;
        let row = byDate.get(pt.date);
        if (!row) {
          row = { date: pt.date, stockPct: pt.stockPct };
          byDate.set(pt.date, row);
        } else if (row.stockPct === null || row.stockPct === undefined) {
          row.stockPct = pt.stockPct;
        }
        row[target] = pt.benchPct;
      }
    }

    const sorted = Array.from(byDate.values()).sort((a, b) =>
      String(a.date).localeCompare(String(b.date)),
    );

    if (!hasCustom || sorted.length === 0) {
      return sorted;
    }

    const findFirstBase = (key: string): number | null => {
      for (const row of sorted) {
        const v = row[key];
        if (typeof v === 'number' && Number.isFinite(v)) return v;
      }
      return null;
    };

    const rebaseVal = (val: number | string | null | undefined, basePct: number | null) => {
      if (typeof val !== 'number' || !Number.isFinite(val) || basePct === null) return val ?? null;
      const denom = 1 + basePct / 100;
      if (Math.abs(denom) < 1e-6) return val;
      return Math.round((((1 + val / 100) / denom - 1) * 100 + Number.EPSILON) * 100) / 100;
    };

    const stockBase = findFirstBase('stockPct');
    const targetBases: Record<string, number | null> = {};
    for (const t of loadedTargets) {
      targetBases[t] = findFirstBase(t);
    }

    return sorted.map((row) => {
      const nextRow: Record<string, string | number | null> = {
        date: row.date,
        stockPct: rebaseVal(row.stockPct, stockBase),
      };
      for (const t of loadedTargets) {
        nextRow[t] = rebaseVal(row[t], targetBases[t]);
      }
      return nextRow;
    });
  }, [activeTargets, seriesMap, customFrom, customTo]);

  const latestValues = useMemo(() => {
    if (chartData.length === 0) return null;
    const last = chartData[chartData.length - 1];
    const findLatestNum = (key: string): number | null => {
      for (let i = chartData.length - 1; i >= 0; i -= 1) {
        const val = chartData[i][key];
        if (typeof val === 'number' && Number.isFinite(val)) return val;
      }
      return null;
    };
    return {
      stockPct: typeof last.stockPct === 'number' ? last.stockPct : findLatestNum('stockPct'),
      targets: activeTargets
        .filter((t) => seriesMap[t])
        .map((t) => ({
          symbol: t,
          label: getSeriesLabel(t),
          color: colorByTarget[t],
          pct: findLatestNum(t),
        })),
    };
  }, [chartData, activeTargets, seriesMap, colorByTarget]);

  const fmt = (v: number | null | undefined) =>
    v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

  const rangeBadge =
    customFrom || customTo ? `${customFrom || 'Start'} – ${customTo || 'Today'}` : range;

  return (
    <section className="card stocks-compare-card" aria-label="Benchmark and ticker comparison">
      <div className="card-header">
        <h2 className="card-title">vs Benchmarks &amp; Tickers ({rangeBadge})</h2>
      </div>

      <div className="stocks-compare-controls">
        {BENCHMARKS.map((b) => {
          const isOn = selectedBenchmarks.includes(b.value);
          const dotColor = isOn ? colorByTarget[b.value] : undefined;
          return (
            <button
              key={b.value}
              type="button"
              className={`stocks-tag${isOn ? ' is-on' : ''}`}
              aria-pressed={isOn}
              onClick={() => toggleBenchmark(b.value)}
            >
              {dotColor ? (
                <span className="stocks-tag-dot" style={{ backgroundColor: dotColor }} />
              ) : null}
              <span>{b.label}</span>
            </button>
          );
        })}

        {customTickers.map((ticker) => (
          <span key={ticker} className="stocks-tag is-on stocks-tag-removable">
            <span
              className="stocks-tag-dot"
              style={{ backgroundColor: colorByTarget[ticker] }}
            />
            <Link
              to={buildStocksHref({ symbol: ticker, range })}
              className="stocks-tag-link"
              title={`Open ${ticker} in Stocks`}
            >
              {ticker}
            </Link>
            <button
              type="button"
              className="stocks-tag-remove"
              aria-label={`Remove ${ticker}`}
              onClick={(e) => {
                e.stopPropagation();
                removeCustomTicker(ticker);
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}

        <div className="stocks-compare-add">
          <input
            className="input stocks-tag-input"
            placeholder="Add ticker"
            aria-label="Add comparison ticker"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addCustomTicker();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm stocks-compare-add-btn"
            aria-label="Add ticker to comparison"
            disabled={!customInput.trim() || !TICKER_REGEX.test(customInput.trim().toUpperCase())}
            onClick={addCustomTicker}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {quickSuggestions.length > 0 ? (
        <div className="stocks-compare-quick-row">
          <span className="stocks-plan-hint">Your stocks:</span>
          {quickSuggestions.map((item) => (
            <button
              key={item.symbol}
              type="button"
              className="stocks-tag stocks-tag--quick"
              onClick={() => addTargetTicker(item.symbol)}
              title={
                item.source === 'owned'
                  ? `Compare against holding ${item.symbol}`
                  : `Compare against watchlist ${item.symbol}`
              }
            >
              <Plus size={11} aria-hidden="true" />
              <span>{item.symbol}</span>
            </button>
          ))}
        </div>
      ) : null}

      {failedSymbols.length > 0 ? (
        <p className="stocks-plan-hint">
          Unavailable for comparison: {failedSymbols.map(getSeriesLabel).join(', ')}
        </p>
      ) : null}

      {activeTargets.length === 0 ? (
        <p className="stocks-plan-hint">
          Select one or more benchmarks or add tickers above to compare returns.
        </p>
      ) : chartData.length > 1 && latestValues ? (
        <>
          <div className="stocks-compare-summary">
            <span className="stocks-compare-summary-item">
              <span
                className="stocks-tag-dot"
                style={{ backgroundColor: 'var(--accent-primary, #4f8cff)' }}
              />
              {symbol}: <strong>{fmt(latestValues.stockPct)}</strong>
            </span>
            {latestValues.targets.map((item) => (
              <Link
                key={item.symbol}
                to={buildStocksHref({ symbol: item.symbol, range })}
                className="stocks-compare-summary-item stocks-compare-summary-link"
                title={`Open ${item.label} in Stocks`}
              >
                <span className="stocks-tag-dot" style={{ backgroundColor: item.color }} />
                <span>{item.label}:</span>
                <strong>{fmt(item.pct)}</strong>
              </Link>
            ))}
          </div>

          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <LineChart data={chartData}>
                <CartesianGrid
                  stroke="var(--chart-grid)"
                  vertical={true}
                  syncWithTicks={true}
                  strokeDasharray="3 4"
                />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} minTickGap={40} />
                <YAxis
                  tick={{ fontSize: 10, fill: 'var(--text-muted)' }}
                  tickFormatter={(v: number) => `${v}%`}
                  width={44}
                />
                <Tooltip
                  formatter={(v, name) => [
                    typeof v === 'number' ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` : String(v),
                    String(name),
                  ]}
                />
                <ReferenceLine y={0} stroke="currentColor" opacity={0.3} />
                <Line
                  type="monotone"
                  dataKey="stockPct"
                  name={symbol}
                  stroke="var(--accent-primary, #4f8cff)"
                  dot={false}
                  strokeWidth={2.2}
                  isAnimationActive={false}
                />
                {activeTargets
                  .filter((t) => seriesMap[t])
                  .map((target) => (
                    <Line
                      key={target}
                      type="monotone"
                      dataKey={target}
                      name={getSeriesLabel(target)}
                      stroke={colorByTarget[target]}
                      dot={false}
                      strokeWidth={1.9}
                      connectNulls
                      isAnimationActive={false}
                    />
                  ))}
                <Brush
                  dataKey="date"
                  height={20}
                  travellerWidth={8}
                  stroke="var(--accent-primary)"
                  fill="var(--bg-subtle)"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      ) : null}
    </section>
  );
}
