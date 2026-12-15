import { useCallback, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import type { CanadianTaxSummaryResponse } from '@shared/types/api';
import { api } from '../api/client';
import { EmptyState, MoneyText, StatusBadge } from './ui';
import { formatDate } from '../utils/format';

export function CanadianTaxCard({ workspace }: { workspace: string }) {
  const [selectedYear, setSelectedYear] = useState<number>(() => new Date().getFullYear());
  const [summary, setSummary] = useState<CanadianTaxSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const loadSummary = useCallback(async (year: number) => {
    setLoading(true);
    try {
      const res = await api.investments.taxSummary(year);
      setSummary(res);
    } catch {
      // Non-blocking supplementary card
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary(selectedYear);
  }, [loadSummary, selectedYear, workspace]);

  return (
    <section className="card canadian-tax-card" aria-labelledby="canadian-tax-heading">
      <div className="card-header">
        <div>
          <h2 id="canadian-tax-heading" className="card-title">
            Canadian Tax Prep (T5008 &amp; T5)
          </h2>
          <p className="card-subtitle">
            Weighted-average ACB tracking, realized capital gains, and taxable dividends/interest across non-registered accounts.
          </p>
        </div>
        <div className="row-sm no-print">
          <select
            className="select select-sm"
            aria-label="Tax year"
            value={selectedYear}
            onChange={(e) => setSelectedYear(Number(e.target.value))}
          >
            {(summary?.availableYears ?? [selectedYear]).map((yr) => (
              <option key={yr} value={yr}>
                {yr} Tax Year
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => window.print()}
            title="Print or save as PDF"
          >
            <Printer size={14} />
            <span>Print / PDF</span>
          </button>
        </div>
      </div>

      <div className="card-body stack-md">
        {loading && !summary ? (
          <p className="field-hint">Calculating tax summary…</p>
        ) : summary ? (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: 10,
              }}
            >
              <div className="tax-kpi-box">
                <div className="micro-label">Net Capital Gain (T5008)</div>
                <div
                  className={`tabular-nums tax-kpi-val ${
                    summary.netCapitalGainCad > 0
                      ? 'text-positive'
                      : summary.netCapitalGainCad < 0
                        ? 'text-negative'
                        : ''
                  }`}
                >
                  <MoneyText amount={summary.netCapitalGainCad} signed />
                </div>
                <div className="field-hint tabular-nums">
                  Proceeds <MoneyText amount={summary.totalProceedsCad} /> · ACB{' '}
                  <MoneyText amount={summary.totalAdjustedCostBaseCad} />
                </div>
              </div>

              <div className="tax-kpi-box">
                <div className="micro-label">Taxable Gain (50% incl.)</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableCapitalGainCad} />
                </div>
                <div className="field-hint">
                  CRA inclusion rate: {Math.round(summary.inclusionRate * 100)}%
                </div>
              </div>

              <div className="tax-kpi-box">
                <div className="micro-label">Taxable Dividends (T5)</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableDividendsCad} />
                </div>
                <div className="field-hint tabular-nums">
                  Foreign (USD): <MoneyText amount={summary.foreignUsdDividendsCad} />
                </div>
              </div>

              <div className="tax-kpi-box">
                <div className="micro-label">Taxable Interest</div>
                <div className="tabular-nums tax-kpi-val">
                  <MoneyText amount={summary.taxableInterestCad} />
                </div>
                <div className="field-hint tabular-nums">
                  Sheltered excluded: <MoneyText amount={summary.registeredIncomeExcludedCad} />
                </div>
              </div>
            </div>

            {summary.nonRegisteredAccountCount === 0 ? (
              <EmptyState
                compact
                title="No non-registered accounts"
                description="Dividends and gains inside TFSA, RRSP, FHSA, and RESP accounts are tax-sheltered and excluded from T5/T5008 reporting."
              />
            ) : (
              <>
                {summary.realizedGains.length > 0 ? (
                  <div className="stack-xs">
                    <span className="micro-label">
                      Realized Dispositions ({summary.realizedGains.length})
                    </span>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Symbol</th>
                            <th>Account</th>
                            <th className="text-right">Qty</th>
                            <th className="text-right">Proceeds (CAD)</th>
                            <th className="text-right">ACB (CAD)</th>
                            <th className="text-right">Gain / Loss</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.realizedGains.map((g) => (
                            <tr key={g.id}>
                              <td>{formatDate(g.date, 'medium')}</td>
                              <td><strong>{g.symbol}</strong></td>
                              <td>{g.accountName}</td>
                              <td className="text-right tabular-nums">{g.quantity}</td>
                              <td className="text-right tabular-nums">
                                <MoneyText amount={g.proceedsCad} />
                              </td>
                              <td className="text-right tabular-nums">
                                <MoneyText amount={g.adjustedCostBaseCad} />
                              </td>
                              <td
                                className={`text-right tabular-nums ${
                                  g.gainOrLossCad > 0
                                    ? 'text-positive'
                                    : g.gainOrLossCad < 0
                                      ? 'text-negative'
                                      : ''
                                }`}
                              >
                                <MoneyText amount={g.gainOrLossCad} signed />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {summary.incomeEntries.length > 0 ? (
                  <div className="stack-xs">
                    <span className="micro-label">T5 Dividends &amp; Interest</span>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Symbol</th>
                            <th>Type</th>
                            <th className="text-right">Payouts</th>
                            <th className="text-right">Original</th>
                            <th className="text-right">Total (CAD)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.incomeEntries.map((entry) => (
                            <tr key={`${entry.incomeType}-${entry.symbol}-${entry.currency}`}>
                              <td>
                                <strong>{entry.symbol}</strong>{' '}
                                {entry.isForeignUsd ? (
                                  <StatusBadge tone="neutral" label="USD" />
                                ) : null}
                              </td>
                              <td style={{ textTransform: 'capitalize' }}>{entry.incomeType}</td>
                              <td className="text-right tabular-nums">{entry.count}</td>
                              <td className="text-right tabular-nums">
                                {entry.currency} {entry.totalOriginal.toFixed(2)}
                              </td>
                              <td className="text-right tabular-nums">
                                <MoneyText amount={entry.totalCad} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {summary.acbPositions.length > 0 ? (
                  <div className="stack-xs">
                    <span className="micro-label">Open Adjusted Cost Base (Non-Registered)</span>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Symbol</th>
                            <th className="text-right">Shares</th>
                            <th className="text-right">ACB / Share (CAD)</th>
                            <th className="text-right">Total ACB (CAD)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.acbPositions.map((pos) => (
                            <tr key={pos.symbol}>
                              <td><strong>{pos.symbol}</strong></td>
                              <td className="text-right tabular-nums">{pos.shares}</td>
                              <td className="text-right tabular-nums">
                                <MoneyText amount={pos.acbPerShareCad} />
                              </td>
                              <td className="text-right tabular-nums">
                                <MoneyText amount={pos.acbTotalCad} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </>
            )}

            <p className="field-hint" style={{ margin: 0 }}>
              Estimate only (USD converted at {summary.fxRate.toFixed(3)} CAD/USD). Verify against official T5008/T5 brokerage slips before filing with the CRA.
            </p>
          </>
        ) : null}
      </div>
    </section>
  );
}
