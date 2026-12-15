import { useEffect, useState } from 'react';
import { Brush, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, type StockChartRange, type StockCompareResponse } from '../../api/client';

const BENCHMARKS = [
  { value: '^GSPC', label: 'S&P 500' },
  { value: '^GSPTSE', label: 'TSX' },
  { value: 'XEQT.TO', label: 'XEQT' },
];

export function StockCompareCard({ symbol, range }: { symbol: string; range: StockChartRange }) {
  const [benchmark, setBenchmark] = useState('^GSPC');
  const [custom, setCustom] = useState('');
  const [data, setData] = useState<StockCompareResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.stocks
      .compare(symbol, benchmark, range)
      .then((r) => !cancelled && setData(r))
      .catch(() => {
        if (!cancelled) {
          setData(null);
          setError('Comparison unavailable.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, benchmark, range]);

  const last = data?.points[data.points.length - 1];
  const fmt = (v: number | null | undefined) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);

  return (
    <section className="card stocks-compare-card" aria-label="Benchmark comparison">
      <div className="card-header">
        <h2 className="card-title">vs Benchmark ({range})</h2>
      </div>
      <div className="stocks-compare-controls">
        {BENCHMARKS.map((b) => (
          <button key={b.value} type="button" className={`stocks-tag${benchmark === b.value ? ' is-on' : ''}`} onClick={() => setBenchmark(b.value)}>
            {b.label}
          </button>
        ))}
        <input
          className="input stocks-tag-input"
          placeholder="Ticker"
          value={custom}
          onChange={(e) => setCustom(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && custom.trim()) setBenchmark(custom.trim());
          }}
        />
      </div>
      {error ? <p className="stocks-plan-hint">{error}</p> : null}
      {data && data.points.length > 1 ? (
        <>
          <p className="stocks-plan-hint">
            {symbol}: <strong>{fmt(last?.stockPct)}</strong> · {benchmark}: <strong>{fmt(last?.benchPct)}</strong>
          </p>
          <div style={{ width: '100%', height: 220 }}>
            <ResponsiveContainer>
              <LineChart data={data.points}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} minTickGap={40} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(v: number) => `${v}%`} width={44} />
                <Tooltip formatter={(v) => (typeof v === 'number' ? `${v.toFixed(2)}%` : String(v))} />
                <ReferenceLine y={0} stroke="currentColor" opacity={0.3} />
                <Line type="monotone" dataKey="stockPct" name={symbol} stroke="var(--accent, #4f8cff)" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="benchPct" name={benchmark} stroke="#f59e0b" dot={false} strokeWidth={2} connectNulls />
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
