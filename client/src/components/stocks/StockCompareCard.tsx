import { useEffect, useMemo, useState } from 'react';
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

export function StockCompareCard({ symbol, range }: { symbol: string; range: StockChartRange }) {
  const [selectedBenchmarks, setSelectedBenchmarks] = useState<string[]>(['^GSPC']);
  const [customTickers, setCustomTickers] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState('');
  const [seriesMap, setSeriesMap] = useState<Record<string, StockCompareResponse>>({});
  const [failedSymbols, setFailedSymbols] = useState<string[]>([]);

  const activeTargets = useMemo(() => {
    const out: string[] = [];
    for (const b of selectedBenchmarks) {
      if (!out.includes(b)) out.push(b);
    }
    for (const t of customTickers) {
      if (!out.includes(t) && t !== symbol.toUpperCase()) out.push(t);
    }
    return out;
  }, [selectedBenchmarks, customTickers, symbol]);

  useEffect(() => {
    let cancelled = false;
    if (activeTargets.length === 0) {
      setSeriesMap({});
      setFailedSymbols([]);
      return;
    }

    setFailedSymbols([]);
    Promise.allSettled(activeTargets.map((target) => api.stocks.compare(symbol, target, range))).then(
      (results) => {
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
      },
    );

    return () => {
      cancelled = true;
    };
  }, [symbol, range, activeTargets]);

  const toggleBenchmark = (value: string) => {
    setSelectedBenchmarks((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value],
    );
  };

  const addCustomTicker = () => {
    const next = customInput.trim().toUpperCase();
    if (!next || !TICKER_REGEX.test(next)) return;
    if (next === symbol.toUpperCase()) {
      setCustomInput('');
      return;
    }
    if (BENCHMARK_LABEL_MAP[next]) {
      setSelectedBenchmarks((prev) => (prev.includes(next) ? prev : [...prev, next]));
    } else {
      setCustomTickers((prev) => (prev.includes(next) ? prev : [...prev, next]));
    }
    setCustomInput('');
  };

  const removeCustomTicker = (ticker: string) => {
    setCustomTickers((prev) => prev.filter((t) => t !== ticker));
  };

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

    const byDate = new Map<string, Record<string, string | number | null>>();
    for (const target of loadedTargets) {
      const resp = seriesMap[target];
      for (const pt of resp.points) {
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

    return Array.from(byDate.values()).sort((a, b) =>
      String(a.date).localeCompare(String(b.date)),
    );
  }, [activeTargets, seriesMap]);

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

  return (
    <section className="card stocks-compare-card" aria-label="Benchmark and ticker comparison">
      <div className="card-header">
        <h2 className="card-title">vs Benchmarks &amp; Tickers ({range})</h2>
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
            <span>{ticker}</span>
            <button
              type="button"
              className="stocks-tag-remove"
              aria-label={`Remove ${ticker}`}
              onClick={() => removeCustomTicker(ticker)}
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
              <span key={item.symbol} className="stocks-compare-summary-item">
                <span className="stocks-tag-dot" style={{ backgroundColor: item.color }} />
                {item.label}: <strong>{fmt(item.pct)}</strong>
              </span>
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
